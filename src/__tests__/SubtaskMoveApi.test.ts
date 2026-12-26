import { afterEach, expect, it, vi } from 'vitest';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

afterEach(() => vi.unstubAllGlobals());

it('positions siblings via Google Tasks and broadcasts only confirmed writes to other tabs', async () => {
  type Listener = (request: BackgroundRequest, sender: object, reply: (value: BackgroundResponse) => void) => boolean;
  let receive!: Listener;
  const notify = vi.fn(async () => {});
  vi.stubGlobal('chrome', {
    runtime: {
      getManifest: () => ({ oauth2: { client_id: 'test' } }),
      onMessage: { addListener: (listener: Listener) => { receive = listener; } },
    },
    identity: { getAuthToken: async () => ({ token: 'test' }) },
    tabs: { query: async () => [{ id: 8 }, { id: 9 }], sendMessage: notify },
  });
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await import('../background/service-worker');
  const send = (request: BackgroundRequest) => new Promise<BackgroundResponse>(resolve => {
    expect(receive(request, { tab: { id: 8 } }, resolve)).toBe(true);
  });

  const listId = 'l/s';
  const parentTaskId = 'parent+1';
  const taskId = 'child?1';
  const raw = { id: taskId, parent: parentTaskId, status: 'needsAction', position: '7' };
  const move = { type: 'MOVE_SUBTASK', listId, taskId, parentTaskId } as const;
  const url = 'https://tasks.googleapis.com/tasks/v1/lists/l%2Fs/tasks/child%3F1/move?parent=parent%2B1';
  fetch.mockResolvedValueOnce(Response.json(raw));
  expect(await send({ ...move, previousTaskId: 'sib&2', etag: '"v1"' })).toEqual({ ok: true, data: raw });
  expect(fetch.mock.calls[0]![0]).toBe(url + '&previous=sib%262');
  expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { 'If-Match': '"v1"' } });
  expect(fetch.mock.calls[0]![1].body).toBeUndefined();
  expect(notify).toHaveBeenCalledExactlyOnceWith(9, {
    type: 'TASKS_PATCHED', changed: [{ listId, taskId, task: raw }],
  });

  fetch.mockResolvedValueOnce(Response.json({ ...raw, position: '0' }));
  expect(await send(move)).toMatchObject({ ok: true, data: { position: '0' } });
  expect(fetch.mock.calls[1]![0]).toBe(url);

  const inserted = { ...raw, id: 'new' };
  fetch.mockResolvedValueOnce(Response.json(inserted));
  await send({ type: 'CREATE_SUBTASK', listId, parentTaskId, previousTaskId: taskId, task: { title: 'New' } });
  expect(notify).toHaveBeenLastCalledWith(9, {
    type: 'TASKS_PATCHED', changed: [{ listId, taskId: inserted.id, task: inserted, created: true }],
  });

  notify.mockClear();
  expect(await send({ ...move, parentTaskId: '' })).toMatchObject({ ok: false, code: 'CONFLICT' });
  expect(fetch).toHaveBeenCalledTimes(3);
  fetch.mockResolvedValueOnce(Response.json({}, { status: 412 }));
  expect(await send(move)).toMatchObject({ ok: false, code: 'CONFLICT' });
  fetch.mockResolvedValueOnce(Response.json({ ...raw, parent: 'other' }));
  expect(await send(move)).toMatchObject({ ok: false, code: 'CONFLICT' });
  expect(notify).not.toHaveBeenCalled();

  fetch.mockResolvedValueOnce(Response.json({ id: parentTaskId, status: 'needsAction' }));
  await send({ type: 'MOVE_TASK', sourceListId: listId, taskId: parentTaskId, destinationListId: 'other' });
  expect(fetch.mock.calls.at(-1)![0]).toBe(
    'https://tasks.googleapis.com/tasks/v1/lists/l%2Fs/tasks/parent%2B1/move?destinationTasklist=other',
  );
});
