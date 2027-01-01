import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, B, accountWorker, frame } from './accountWorker';
import { acceptsEvent, accountSender, bindAccount, scopedKey, type BindRequest } from '../shared/account';
import { TAG_METADATA_KEY, TAG_NAMES_KEY } from '../settings/TagMetadata';
import { CACHE_KEY, type SettingsCache } from '../settings/SettingsRepository';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function tasksApi() {
  return vi.fn<typeof fetch>(async (url, init) => {
    const id = new Headers(init?.headers).get('authorization')?.slice(7);
    if (id !== A && id !== B) throw new Error('No approved account');
    const label = id === A ? 'alpha' : 'beta';
    const list = { id: 'list', title: label };
    const task = { id: 'task', title: label, status: 'needsAction', notes: ':tags:' + label };
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/lists')) return Response.json({ items: [list] });
    if (path.endsWith('/tasks')) return Response.json({ items: [task] });
    if (path.endsWith('/task')) return Response.json(task);
    return Response.json(list);
  });
}

describe('account routing through the installed service worker', () => {
  it('sends complete lists only to the requesting document and serves native clicks during pagination', async () => {
    const api = tasksApi();
    let finish!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { finish = resolve; });
    const worker = await accountWorker(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/lists')) return Response.json({ items: [
        { id: 'list', title: 'alpha' }, { id: 'slow', title: 'Archive' },
      ] });
      if (path.endsWith('/slow/tasks')) return waiting;
      return api(url, init);
    });
    const page = await worker.connect(1);
    await worker.connect(2, B);
    await worker.connect(3);
    const progressId = crypto.randomUUID();
    const full = page.send({ type: 'FETCH_ALL_TASKS', progressId });
    try {
      await vi.waitFor(() => expect(worker.broadcast).toHaveBeenCalledOnce(), { timeout: 2000 });
      expect(worker.broadcast).toHaveBeenCalledWith(1, {
        ...page.binding, type: 'TASK_LISTS_READY', progressId,
        lists: [{ id: 'list', title: 'alpha', isDefault: true }, { id: 'slow', title: 'Archive', isDefault: false }],
        tasksByList: { list: [expect.objectContaining({ title: 'alpha' })] },
      }, { documentId: 'document-1' });
      expect(await page.send({ type: 'FETCH_LIST_TASKS', listId: 'list' }))
        .toMatchObject({ ok: true, data: [{ title: 'alpha' }] });
    } finally {
      finish(Response.json({ items: [] }));
    }
    expect(await full).toMatchObject({ ok: true, data: { tasksByList: { list: [{ title: 'alpha' }], slow: [] } } });
  });

  it('isolates overlapping IDs, catalog, tag metadata and notifications, even after the worker sleeps', async () => {
    const worker = await accountWorker(tasksApi());
    const [a, b, same] = await Promise.all([worker.connect(1), worker.connect(2, B), worker.connect(3)]);
    const cache = (id: string) => (worker.local.values[scopedKey(CACHE_KEY, id)] as SettingsCache).values;
    const fetchAll = { type: 'FETCH_ALL_TASKS' } as const;
    const [one, two] = await Promise.all([a.send(fetchAll), b.send(fetchAll)]);
    expect(one).toMatchObject({ data: { tasksByList: { list: [{ title: 'alpha' }] } } });
    expect(two).toMatchObject({ data: { tasksByList: { list: [{ title: 'beta' }] } } });
    expect(worker.local.values[scopedKey(TAG_NAMES_KEY, A)]).toEqual(['alpha']);
    expect(worker.local.values[scopedKey(TAG_NAMES_KEY, B)]).toEqual(['beta']);
    expect(worker.local.values[TAG_NAMES_KEY]).toBeUndefined();
    expect(await a.send({ type: 'SET_TAG_COLOR', tag: 'alpha', color: '#112233' })).toMatchObject({ ok: true });
    expect(cache(A)[TAG_METADATA_KEY]).toEqual([['alpha', { color: '#112233' }]]);
    expect(cache(B)[TAG_METADATA_KEY] ?? []).toEqual([]);
    expect(JSON.stringify(worker.session.values)).not.toContain('@example.com');

    vi.resetModules();
    await import('../background/service-worker');
    const update = { type: 'PATCH_TASK', listId: 'list', taskId: 'task', patch: { title: 'alpha' } } as const;
    expect(await a.send(update)).toMatchObject({ ok: true });
    expect(worker.broadcast).toHaveBeenCalledExactlyOnceWith(3, expect.objectContaining({
      ...same.binding, type: 'TASKS_PATCHED',
    }), { documentId: 'document-3' });
    expect(await b.send({ type: 'GET_TAGS' })).toEqual({ ok: true, data: ['beta'] });
  });

  it('rejects a wrong Google identity, mismatched document, missing session and stale popup', async () => {
    const api = tasksApi();
    const worker = await accountWorker(api);
    const bind: BindRequest = {
      type: 'BIND_ACCOUNT', gaia: B, email: 'b@example.com', sessionId: crypto.randomUUID(), interactive: true,
    };
    worker.getAuthToken.mockResolvedValueOnce({ token: A });
    expect(await worker.route(frame(1), bind)).toMatchObject({ ok: false, code: 'ACCOUNT_MISMATCH' });
    expect(worker.session.values).toEqual({});
    const a = await worker.connect(1);
    const read = { type: 'FETCH_ALL_TASKS', ...a.binding } as const;
    const denied = { ok: false, code: 'ACCOUNT_CHANGED' };
    expect(await worker.route(frame(2), read)).toMatchObject(denied);
    expect(await worker.route({ ...frame(1), documentId: 'new-document' }, read)).toMatchObject(denied);
    expect(await worker.route(frame(1), { ...read, accountId: B })).toMatchObject(denied);
    expect(await worker.route(frame(1), { ...read, sessionId: '' })).toMatchObject(denied);
    const popup = { id: 'extension', url: worker.runtime.getURL('popup.html') };
    expect(await worker.route(popup, { ...a.binding, type: 'AUTH_CHECK' })).toMatchObject({ ok: true });
    await a.send({ type: 'UNBIND_ACCOUNT' });
    expect(await worker.route(popup, read)).toMatchObject(denied);
    expect(api).not.toHaveBeenCalled();
  });

  it('drops a delayed read after a switch and only invalidates the signed-out account', async () => {
    const api = tasksApi();
    const worker = await accountWorker(api);
    const old = await worker.connect(1);
    const other = await worker.connect(2);
    let finish!: (value: Response) => void;
    api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const read = { type: 'GET_TASK', listId: 'list', taskId: 'task' } as const;
    const late = old.send(read);
    await vi.waitFor(() => expect(api).toHaveBeenCalledOnce());
    await old.send({ type: 'UNBIND_ACCOUNT' });
    const current = await worker.connect(1, B);
    finish(Response.json({ title: 'alpha' }));
    expect(await late).toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' });
    worker.signIn({ id: A }, false);
    await vi.waitFor(() => expect(worker.broadcast).toHaveBeenCalledExactlyOnceWith(2, {
      type: 'ACCOUNT_INVALIDATED', ...other.binding,
    }, { documentId: 'document-2' }));
    expect(await other.send(read)).toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' });
    expect(await current.send(read)).toMatchObject({ data: { title: 'beta' } });
  });

  it('can reconnect by verified email when GAIA disappears without adopting the Chrome default', async () => {
    const worker = await accountWorker(tasksApi());
    const b = await worker.connect(1, B);
    await b.send({ type: 'SETTINGS_INIT' });
    await b.send({ type: 'UNBIND_ACCOUNT' });
    const result = await worker.route(frame(2), {
      type: 'BIND_ACCOUNT', sessionId: crypto.randomUUID(), interactive: false, email: 'b@example.com',
    });
    expect(result).toMatchObject({ ok: true, data: { accountId: B } });
    expect(worker.getAuthToken.mock.calls.every(([request]) => request.account?.id === B)).toBe(true);
  });
});

it('retires all senders and drops late replies on A → B → A, even with identical task IDs', async () => {
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const a = { accountId: A, sessionId: 'first' };
  const disconnect = bindAccount(a, () => true, vi.fn());
  let finish!: (value: unknown) => void;
  sendMessage.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const send = accountSender();
  const late = send({ type: 'FETCH_ALL_TASKS' });
  disconnect();
  const disconnectB = bindAccount({ accountId: B, sessionId: 'second' }, () => true, vi.fn());
  expect(acceptsEvent(a)).toBe(false);
  disconnectB();
  const close = bindAccount({ accountId: A, sessionId: 'third' }, () => true, vi.fn());
  finish({ ok: true, data: ['private'] });
  expect(await late).toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' });
  expect(await send({ type: 'DELETE_TASK', listId: 'list', taskId: 'task', etag: 'version' })).toMatchObject({
    ok: false, code: 'ACCOUNT_CHANGED',
  });
  expect(sendMessage).toHaveBeenCalledTimes(3);
  expect(acceptsEvent(a)).toBe(false);
  close();
});
