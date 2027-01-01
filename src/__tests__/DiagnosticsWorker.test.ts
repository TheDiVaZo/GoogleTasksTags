import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, B, accountWorker, frame } from './accountWorker';
import { type AccountBinding, scopedKey } from '../shared/account';
import { LOG_ENTRIES_KEY, type DiagnosticsRequest, type LogState } from '../shared/LogTypes';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  const task = { id: 'secretTask', title: 'secret-title', notes: 'secret-notes', status: 'needsAction' };
  const list = { id: 'secretList', title: 'secret-list-title' };
  const worker = await accountWorker(async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith('/lists')) return Response.json({ items: [list] });
    if (pathname.endsWith('/tasks')) return Response.json(searchParams.has('pageToken')
      ? { items: [{ ...task, id: 'secret-child', parent: task.id }] }
      : { items: [task], nextPageToken: 'secret-token' });
    if (pathname.endsWith('/failure')) return Response.json({ error: { message: 'secret response details' } }, { status: 503 });
    return Response.json(list);
  });
  const a = await worker.connect(1);
  const b = await worker.connect(2, B);
  const popup = { ...frame(9), url: 'chrome-extension://extension/popup.html' };
  async function command(binding: AccountBinding, action: DiagnosticsRequest['action'], settings?: DiagnosticsRequest['settings']) {
    const result = await worker.route(popup, { ...binding, type: 'DIAGNOSTICS', action, settings });
    if (!result.ok) throw new Error(result.error);
    return result.data as LogState;
  }
  return { worker, a, b, command, list };
}

describe('diagnostics through real worker routing', () => {
  it('requires an authenticated popup and keeps one trace across page, worker, pagination and network', async () => {
    const { worker, a, b, command } = await setup();
    expect(await a.send({ type: 'DIAGNOSTICS', action: 'start' })).toMatchObject({ ok: false });
    expect(await command(a.binding, 'read')).toMatchObject({
      settings: { enabled: false }, entries: [], recording: [], recordingUntil: 0,
    });
    await command(a.binding, 'start');
    expect(worker.broadcast).toHaveBeenCalledWith(1, expect.objectContaining({
      ...a.binding, type: 'LOG_MODE_CHANGED', mode: expect.objectContaining({ recordingUntil: expect.any(Number) }),
    }), { documentId: 'document-1' });
    const id = crypto.randomUUID();
    const entry = { id, time: Date.now(), level: 'INFO' as const, operation: 'board.load' as const,
      stage: 'click' as const, title: 'secret-title', accountId: A };
    await a.send({ type: 'LOG_EVENTS', entries: [entry] });
    expect(await a.send({ type: 'FETCH_ALL_TASKS', traceId: id })).toMatchObject({ ok: true });
    const { recording, entries } = await command(a.binding, 'stop');
    expect(entries).toEqual([]);
    expect(recording).toContainEqual(expect.objectContaining({ id, stage: 'click' }));
    expect(recording).toContainEqual(expect.objectContaining({
      id, operation: 'board.load', stage: 'ready', lists: 1, tasks: 2, subtasks: 1, pages: 3, requests: 3,
    }));
    expect(recording).toContainEqual(expect.objectContaining({
      id, operation: 'list.load', stage: 'finish', pages: 2, requests: 2, tasks: 2, subtasks: 1, listIndex: 1,
    }));
    expect(recording).toContainEqual(expect.objectContaining({ id, operation: 'api.request', status: 200 }));
    for (const secret of ['secret', A, a.binding.sessionId, 'tasks.googleapis.com', 'Bearer']) {
      expect(JSON.stringify(recording)).not.toContain(secret);
    }
    expect(await command(b.binding, 'read')).toMatchObject({ entries: [], recording: [] });
    expect(worker.local.values[scopedKey(LOG_ENTRIES_KEY, A)]).toBeUndefined();
    expect((await command(a.binding, 'clearRecording')).recording).toEqual([]);
  });

  it('resumes an active recording without reading the full session journal for each worker restart', async () => {
    const { worker, a, command, list } = await setup();
    await command(a.binding, 'start');
    const id = crypto.randomUUID();
    await a.send({ type: 'FETCH_LIST_TASKS', listId: list.id, traceId: id });
    await command(a.binding, 'read');
    Object.assign(worker.session, { getKeys: async () => Object.keys(worker.session.values) });
    const get = vi.spyOn(worker.session, 'get');
    vi.resetModules();
    await import('../background/service-worker');
    expect(await a.send({ type: 'LOG_MODE' })).toMatchObject({ ok: true, data: { recordingUntil: expect.any(Number) } });
    expect(get).not.toHaveBeenCalledWith(null);
    expect(JSON.stringify(get.mock.calls)).not.toContain('gtt_log_recording_v1');
    const { recording, recordingUntil } = await command(a.binding, 'read');
    expect(recordingUntil).toBeGreaterThan(Date.now());
    expect(recording.filter(event => event.id === id && event.operation === 'list.load' &&
      event.stage === 'finish')).toHaveLength(1);
  });

  it('persists only the selected severity, catches API errors and keeps deleted logs empty', async () => {
    const { worker, a, b, command, list } = await setup();
    await command(a.binding, 'configure', { enabled: true, limit: 500, level: 'ERROR' });
    expect(await a.send({ type: 'GET_TASK', listId: list.id, taskId: 'failure' })).toMatchObject({ ok: false });
    const state = await command(a.binding, 'read');
    expect(state.entries.every(row => row.level === 'ERROR')).toBe(true);
    expect(state.entries).toContainEqual(expect.objectContaining({ operation: 'api.request', status: 503 }));
    expect(JSON.stringify(state)).not.toContain('secret');
    expect((await command(b.binding, 'read')).entries).toEqual([]);
    expect(worker.local.values[scopedKey(LOG_ENTRIES_KEY, A)]).toEqual(state.entries);
    await command(a.binding, 'clear');
    await command(a.binding, 'configure', { ...state.settings, enabled: false });
    await a.send({ type: 'GET_TASK', listId: list.id, taskId: 'failure' });
    expect((await command(a.binding, 'read')).entries).toEqual([]);
  });
});
