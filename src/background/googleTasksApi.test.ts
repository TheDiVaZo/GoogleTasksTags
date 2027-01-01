import { afterEach, describe, expect, it, vi } from 'vitest';
import { deletionTarget } from '../data/TaskRepository';
import { mapRawTask } from '../data/taskUpdates';
import type { GoogleTaskRaw } from '../shared/types';
import { AccountAuth } from './auth';
import { GoogleTasksApiClient } from './googleTasksApi';
import { Logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';

afterEach(() => vi.unstubAllGlobals());

function fixture(...responses: Response[]) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    const response = responses.shift();
    if (!response) throw new Error('Unexpected Google Tasks request');
    return response;
  });
  const auth = { getAuthToken: async () => 'test-token', invalidateAuthToken: vi.fn() };
  return { api: new GoogleTasksApiClient(auth), requests };
}

describe('conditional subtask deletion', () => {
  const raw: GoogleTaskRaw = {
    id: 'child/1', parent: 'parent', title: 'Review', etag: '"v1"', position: 'a',
    notes: 'Draft\n:attachment:https://example.com/first.pdf', status: 'needsAction',
    due: '2026-12-29T00:00:00.000Z', deadline: { date: { year: 2026, month: 12, day: 30 } },
  };
  const child = mapRawTask(raw, 'list/a', 'Home', false);
  const reindexed = { ...raw, position: 'b', updated: '2026-12-28T09:00:00Z', etag: '"v2"' };
  const status = (code: number) => new Response(null, { status: code });

  it('sends one conditional DELETE without a preflight when the version matches', async () => {
    const { api, requests } = fixture(status(204));
    const target = await deletionTarget(child);
    expect(target).toEqual({ listId: child.listId, taskId: child.id, etag: raw.etag, subtask: true, fingerprint: expect.any(String) });
    await api.deleteTask(target);
    expect(requests.map(r => [r.method, r.headers.get('If-Match')])).toEqual([['DELETE', raw.etag]]);
  });

  it.each([409, 412])('retries once after %i with the fresh ETag of the same reindexed subtask', async code => {
    const { api, requests } = fixture(status(code), Response.json(reindexed), status(204));
    await api.deleteTask(await deletionTarget(child));
    expect(requests.map(r => [r.method, r.headers.get('If-Match')])).toEqual([
      ['DELETE', raw.etag], ['GET', null], ['DELETE', reindexed.etag],
    ]);
    expect(requests[1]!.cache).toBe('no-store');
    for (const request of requests) {
      expect(new URL(request.url).pathname).toBe('/tasks/v1/lists/list%2Fa/tasks/child%2F1');
    }
  });

  it.each([
    { id: 'different' }, { parent: 'other' }, { parent: undefined }, { hidden: true }, { deleted: true },
    { title: 'Revised' }, { notes: 'Draft\n:attachment:https://example.com/second.pdf' },
    { status: 'completed' }, { completed: '2026-12-28T10:00:00Z' }, { due: undefined }, { deadline: undefined },
    { etag: raw.etag }, { etag: undefined }, { etag: '*' },
  ])('does not retry after an unsafe version or changed subtask (%o)', async change => {
    const { api, requests } = fixture(status(412), Response.json({ ...reindexed, ...change }));
    await expect(api.deleteTask(await deletionTarget(child))).rejects.toMatchObject({ status: 412 });
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'GET']);
  });

  it.each([404, 410, 403])('does not retry or read the task after HTTP %i', async code => {
    const { api, requests } = fixture(status(code));
    await expect(api.deleteTask(await deletionTarget(child))).rejects.toMatchObject({ status: code });
    expect(requests.map(r => r.method)).toEqual(['DELETE']);
  });

  it('stops if the subtask disappears while resolving a conflict', async () => {
    const { api, requests } = fixture(status(412), status(404));
    await expect(api.deleteTask(await deletionTarget(child))).rejects.toMatchObject({ status: 404 });
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'GET']);
  });

  it('propagates a second conflict without a third delete', async () => {
    const { api, requests } = fixture(status(409), Response.json(reindexed), status(412));
    await expect(api.deleteTask(await deletionTarget(child))).rejects.toMatchObject({ status: 412 });
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'GET', 'DELETE']);
  });

  it('does not retry without a snapshot or send a wildcard or empty version', async () => {
    const { api, requests } = fixture(status(412));
    const target = { listId: child.listId, taskId: child.id, etag: 'version' };
    await expect(api.deleteTask(target)).rejects.toMatchObject({ status: 412 });
    for (const etag of ['*', '', '  ']) {
      await expect(api.deleteTask({ ...target, etag })).rejects.toMatchObject({ status: 412 });
    }
    expect(requests.map(r => r.method)).toEqual(['DELETE']);
  });
});

describe('conditional top-level deletion', () => {
  const raw: GoogleTaskRaw = { id: 'a', title: 'Review', status: 'needsAction', etag: 'v1', notes: ':tags:a' };
  const current = { ...raw, position: 'z', etag: 'v2', updated: '2026-12-29T00:00:00Z' };
  const child = { ...raw, parent: raw.id, id: 'b' };
  const map = (task: GoogleTaskRaw) => mapRawTask(task, 'list', 'Home', false);
  const conflict = () => new Response(null, { status: 412 });

  it('only reads the list on conflict, includes every page and ignores reordering', async () => {
    const { api, requests } = fixture(conflict(),
      Response.json({ items: [current], nextPageToken: 'next' }),
      Response.json({ items: [{ ...child, position: 'z', etag: 'new' }] }),
      new Response(null, { status: 204 }));
    const trace = vi.fn();
    await api.deleteTask(await deletionTarget(map(raw), [map(child)]), trace);
    expect(requests.map(r => [r.method, r.headers.get('If-Match')])).toEqual([
      ['DELETE', 'v1'], ['GET', null], ['GET', null], ['DELETE', 'v2'],
    ]);
    expect(trace.mock.calls).toEqual([['delete'], ['http_error', 412], ['check_version'],
      ['version_retry'], ['delete'], ['deleted']]);
  });

  it('deletes a standalone task after a version-only change', async () => {
    const { api, requests } = fixture(conflict(), Response.json({ items: [current] }), new Response(null, { status: 204 }));
    await api.deleteTask(await deletionTarget(map(raw)));
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'GET', 'DELETE']);
  });

  it.each([
    [{ ...current, notes: ':tags:b' }, child], [{ ...current, title: 'edited' }, child],
    [{ ...current, due: '2026-12-31' }, child], [{ ...current, status: 'completed' }, child],
    [{ ...current, parent: 'new' }, child], [{ ...current, hidden: true }, child],
    [current, { ...child, title: 'edited' }], [current, child, { ...child, id: 'extra' }], [current],
    [{ ...current, etag: '*' }, child],
  ].map(items => ({ items })))('preserves a changed task or family %#', async ({ items }) => {
    const { api, requests } = fixture(conflict(), Response.json({ items }));
    await expect(api.deleteTask(await deletionTarget(map(raw), [map(child)]))).rejects.toMatchObject({ status: 412 });
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'GET']);
  });
});

describe('Google Tasks list requests', () => {
  it('includes body time, reports invalid JSON as an error and identifies lists by ordinal only', async () => {
    const events: LogEntry[] = [];
    const log = new Logger();
    log.connect(event => events.push(event), 'worker');
    let ms = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ms);
    const id = crypto.randomUUID();
    const auth = { getAuthToken: async () => 'secret-token', invalidateAuthToken: vi.fn() };
    const api = new GoogleTasksApiClient(auth, log);
    const response = Response.json({});
    vi.spyOn(response, 'text').mockImplementation(async () => { ms += 2001; return '{}'; });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response).mockResolvedValueOnce(new Response('secret-body')));
    try {
      await api.listTasks('secret-list', false, undefined, id, 4);
      await expect(api.listTasks('secret-list', false, undefined, id, 5)).rejects.toThrow();
      expect(events.filter(event => event.operation === 'api.request' && event.stage !== 'start')).toEqual([
        expect.objectContaining({ id, listIndex: 4, level: 'WARN', slow: true, durationMs: 2001, status: 200 }),
        expect.objectContaining({ id, listIndex: 5, level: 'ERROR', stage: 'failed', status: 200 }),
      ]);
      expect(events).toContainEqual(expect.objectContaining({ id, listIndex: 4, stage: 'page' }));
      expect(JSON.stringify(events)).not.toContain('secret');
    } finally { clock.mockRestore(); }
  });

  it('requests web completions on every page without adding archived or deleted rows to boards', async () => {
    const child = { id: 'child', parent: 'parent', status: 'completed' };
    const { api, requests } = fixture(
      Response.json({ items: [{ ...child, id: 'archived', hidden: true }], nextPageToken: 'more' }),
      Response.json({ items: [child, { ...child, id: 'removed', deleted: true }] }),
    );
    expect(await api.listTasks('list')).toEqual([child]);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      const { searchParams } = new URL(request.url);
      expect(searchParams.get('showCompleted')).toBe('true');
      expect(searchParams.get('showHidden')).toBe('true');
      expect(searchParams.get('fields')).toBe(
        'nextPageToken,items(id,etag,title,notes,status,due,deadline,completed,parent,position,updated,deleted,hidden,webViewLink)',
      );
    }
  });

  it('retries only the page with an unsupported field and remembers the fallback for visible requests', async () => {
    const { api, requests } = fixture(
      Response.json({ items: [{ id: 'one' }], nextPageToken: 'p+2/=' }),
      Response.json({ error: { message: 'Invalid field selection deadline' } }, { status: 400 }),
      Response.json({ items: [{ id: 'two' }], nextPageToken: 'p3' }),
      Response.json({ items: [{ id: 'three' }] }),
      Response.json({}),
      Response.json({}),
    );
    expect(await api.listTasks('list')).toEqual([{ id: 'one' }, { id: 'two' }, { id: 'three' }]);
    await api.listTasks('other');
    await api.listTasks('other', true);
    const params = requests.map(request => new URL(request.url).searchParams);
    expect(params.map(p => p.get('pageToken'))).toEqual([null, 'p+2/=', 'p+2/=', 'p3', null, null]);
    expect(params.map(p => p.has('fields'))).toEqual([true, true, false, false, false, true]);
    params[1]!.delete('fields');
    expect(params[2]!.toString()).toBe(params[1]!.toString());
    expect(params[5]!.get('showAssigned')).toBe('true');
  });

  it.each([
    [400, 'Invalid page token', false],
    [403, 'Invalid field selection', false],
    [400, 'Invalid field selection', true],
  ] as const)('does not retry unrelated errors or archived requests (%s, %s, %s)', async (status, message, archived) => {
    const { api, requests } = fixture(Response.json({ error: { message } }, { status }));
    await expect(api.listTasks('list', archived)).rejects.toMatchObject({ status });
    expect(requests).toHaveLength(1);
  });

  it('reports complete visible lists in completion order while preserving the original list order', async () => {
    const lists = [{ id: 'slow', title: 'Large' }, { id: 'fast', title: 'Empty' }];
    const parent = { id: 'one', status: 'needsAction' };
    const child = { id: 'two', parent: 'one', status: 'completed' };
    let finish!: (response: Response) => void;
    const lastPage = new Promise<Response>(resolve => { finish = resolve; });
    const { api } = fixture();
    vi.stubGlobal('fetch', async (uri: string) => {
      const { pathname, searchParams } = new URL(uri);
      if (pathname.endsWith('/@me/lists')) return Response.json({ items: lists });
      if (pathname.endsWith('/fast/tasks')) return Response.json({});
      if (searchParams.get('pageToken') === 'more') return lastPage;
      return Response.json({ items: [parent], nextPageToken: 'more' });
    });
    const progress = vi.fn();
    const pending = api.fetchAllTasks(false, progress);
    await vi.waitFor(() => expect(progress).toHaveBeenCalledExactlyOnceWith(lists[1], [], lists));
    finish(Response.json({ items: [child] }));
    expect(await pending).toEqual({ lists, tasksByList: { slow: [parent, child], fast: [] } });
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(lists[0], [parent, child], lists);
  });

  it('never sends partial or archived lists to the visible board', async () => {
    const list = { id: 'one', title: 'Work' };
    const lists = () => Response.json({ items: [list] });
    const firstPage = () => Response.json({ items: [{ id: 'parent' }], nextPageToken: 'more' });
    const { api } = fixture(lists(), firstPage(), new Response(null, { status: 503 }),
      lists(), firstPage(), Response.json({ items: [{ id: 'hidden', hidden: true }] }));
    const progress = vi.fn();
    await expect(api.fetchAllTasks(false, progress)).rejects.toMatchObject({ status: 503 });
    expect((await api.fetchAllTasks(true, progress)).tasksByList.one).toHaveLength(2);
    expect(progress).not.toHaveBeenCalled();
  });

  it('never sends a second write when the replacement token after a 401 belongs to another account', async () => {
    const id = '111111111111111111111';
    const getAuthToken = vi.fn().mockResolvedValueOnce({ token: 'old' }).mockResolvedValueOnce({ token: 'other' });
    const removeCachedAuthToken = vi.fn();
    vi.stubGlobal('chrome', {
      identity: { getAuthToken, removeCachedAuthToken },
      runtime: { getManifest: () => ({ oauth2: { client_id: 'configured' } }) },
    });
    const claims = { sub: id, email: 'a@example.test', email_verified: true };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(claims))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ ...claims, sub: '222222222222222222222' }));
    vi.stubGlobal('fetch', fetch);
    const api = new GoogleTasksApiClient(new AccountAuth(id));
    await expect(api.deleteTaskList('list', 'etag')).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(removeCachedAuthToken).toHaveBeenCalledExactlyOnceWith({ token: 'old' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).hostname, init.method ?? 'GET'])).toEqual([
      ['openidconnect.googleapis.com', 'GET'], ['tasks.googleapis.com', 'DELETE'], ['openidconnect.googleapis.com', 'GET'],
    ]);
    expect(getAuthToken.mock.calls.map(([params]) => params.account)).toEqual([{ id }, { id }]);
  });

  it('resolves @default with an uncached GET', async () => {
    const list = { id: 'system', title: 'My tasks' };
    const { api, requests } = fixture(Response.json(list));
    expect(await api.getTaskList('@default')).toEqual(list);
    const request = requests[0]!;
    expect(request.method).toBe('GET');
    expect(request.cache).toBe('no-store');
    expect(decodeURIComponent(new URL(request.url).pathname)).toBe('/tasks/v1/users/@me/lists/@default');
  });

  it('paginates only task IDs, including archived and completed items, even across an empty page', async () => {
    const { api, requests } = fixture(
      Response.json({ items: [{ id: 'parent' }, { id: 'child' }], nextPageToken: 'p+2/=' }),
      Response.json({ nextPageToken: 'p3' }),
      Response.json({ items: [{ id: 'archived' }] }),
    );
    expect(await api.listTaskIds('list/a')).toEqual(['parent', 'child', 'archived']);
    expect(requests).toHaveLength(3);
    requests.forEach((request, index) => {
      const url = new URL(request.url);
      expect(request.method).toBe('GET');
      expect(request.cache).toBe('no-store');
      expect(url.pathname).toBe('/tasks/v1/lists/list%2Fa/tasks');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        maxResults: '100', showCompleted: 'true', showHidden: 'true', showAssigned: 'true',
        showDeleted: 'false', fields: 'nextPageToken,items(id)',
        ...(index ? { pageToken: index === 1 ? 'p+2/=' : 'p3' } : {}),
      });
    });
  });

  it('rejects incomplete results when a subsequent page fails', async () => {
    const { api } = fixture(
      Response.json({ items: [{ id: 'a' }], nextPageToken: 'more' }),
      new Response(null, { status: 403 }),
    );
    await expect(api.listTaskIds('list')).rejects.toMatchObject({ status: 403 });
  });

  it('sends only the new title in PATCH and uses If-Match for both PATCH and DELETE', async () => {
    const list = { id: 'a/b', title: 'Work', etag: '"v2"' };
    const { api, requests } = fixture(Response.json(list), new Response(null, { status: 204 }));
    expect(await api.renameTaskList(list.id, list.title, '"v1"')).toEqual(list);
    await expect(api.deleteTaskList(list.id, list.etag)).resolves.toBeUndefined();
    const patch = requests[0]!;
    const remove = requests[1]!;
    expect(new URL(patch.url).pathname).toBe('/tasks/v1/users/@me/lists/a%2Fb');
    expect(patch.method).toBe('PATCH');
    expect(patch.headers.get('If-Match')).toBe('"v1"');
    expect(patch.headers.get('Content-Type')).toBe('application/json');
    expect(await patch.json()).toEqual({ title: list.title });
    expect(remove.url).toBe(patch.url);
    expect(remove.method).toBe('DELETE');
    expect(remove.headers.get('If-Match')).toBe('"v2"');
    expect(remove.body).toBeNull();
  });

  it('surfaces a failed precondition without retrying unconditionally', async () => {
    const { api, requests } = fixture(new Response(null, { status: 412 }));
    await expect(api.deleteTaskList('list', '"old"')).rejects.toMatchObject({ status: 412 });
    expect(requests).toHaveLength(1);
  });
});
