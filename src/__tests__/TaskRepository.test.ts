import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskRepository } from '../data/TaskRepository';
import { TaskStore } from '../data/TaskStore';
import { DomBridge } from '../integration/DomBridge';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

const list = { id: 'list', title: 'Tasks' };
const task = { id: 'task', title: 'Original', status: 'needsAction', etag: '"v1"' };

function setup() {
  type Reply = (response: BackgroundResponse) => void;
  const reads: Reply[] = [];
  const writes: Reply[] = [];
  const requests: BackgroundRequest[] = [];
  const sendMessage = (request: BackgroundRequest, reply: Reply) => {
    requests.push(request);
    (request.type === 'FETCH_ALL_TASKS' ? reads : writes).push(reply);
  };
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const store = new TaskStore();
  const dom = new DomBridge();
  vi.spyOn(dom, 'collectStarredTaskIds').mockReturnValue(new Set());
  const repository = new TaskRepository(store, dom);
  const respond = (index: number, title = task.title) => {
    reads[index]!({ ok: true, data: { lists: [list], tasksByList: { list: [{ ...task, title }] } } });
  };
  return { store, repository, reads, writes, respond, requests, dom };
}

describe('TaskRepository refresh ordering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates an independent parent and keeps it when a pre-insert refresh finishes late', async () => {
    const { store, repository, writes, requests, respond } = setup();
    const pending = repository.refreshAll();
    const body = { title: 'New', notes: 'Description\n:tags:work,team' };
    const insertion = repository.createTask(list, body);
    expect(requests[1]).toEqual({ type: 'CREATE_TASK', listId: list.id, task: body });
    writes[0]!({ ok: true, data: { ...task, id: 'new', ...body } });
    store.insertTaskFirst(await insertion);
    respond(0);
    await pending;
    expect(store.getTaskById(list.id, 'new')).toMatchObject({
      ...body, listTitle: list.title, tags: ['work', 'team'], displayNotes: 'Description', parent: undefined,
    });
  });

  it('keeps the previous sibling of a new subtask separate from the API body', async () => {
    const { repository, writes, requests } = setup();
    const adding = repository.createSubtask(list.id, list.title, task.id, 'Child', '', undefined, 'first');
    expect(requests[0]).toMatchObject({
      type: 'CREATE_SUBTASK', listId: list.id, parentTaskId: task.id, previousTaskId: 'first', title: 'Child',
    });
    writes[0]!({ ok: true, data: { ...task, id: 'second', title: 'Child', parent: task.id } });
    expect(await adding).toMatchObject({ id: 'second', parent: task.id, listId: list.id });
  });

  it('keeps the star when a list badge has already moved the task locally', async () => {
    const { store, repository, writes } = setup();
    const destination = { id: 'other', title: 'Work' };
    store.replaceAll([list, destination], [{
      ...task, listId: list.id, listTitle: list.title, notes: '', tags: [], displayNotes: '',
      position: '0', starred: true, status: 'needsAction',
    }]);
    store.moveTaskLocal(list.id, task.id, destination);
    const moving = repository.moveTask(list.id, task.id, destination);
    writes[0]!({ ok: true, data: task });
    expect(await moving).toMatchObject({ id: task.id, listId: destination.id, starred: true });
  });

  it('transfers a pending star to the ID returned by a successful move and cancels it on deletion', async () => {
    const { repository, writes, dom } = setup();
    const cancel = vi.spyOn(dom, 'cancelPendingStar').mockReturnValue(true);
    const queue = vi.spyOn(dom, 'queueCreatedStar').mockImplementation(() => {});
    const destination = { id: 'other', title: 'Work' };
    const moved = { ...task, id: 'moved' };
    const moving = repository.moveTask(list.id, task.id, destination);
    expect(cancel).not.toHaveBeenCalled();
    writes[0]!({ ok: true, data: moved });
    expect(await moving).toMatchObject({ id: moved.id, starred: true });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(task.id);
    expect(queue).toHaveBeenCalledExactlyOnceWith(moved);
    const deleting = repository.deleteTask(destination.id, moved.id);
    writes[1]!({ ok: true, data: { deleted: true } });
    await deleting;
    expect(cancel).toHaveBeenLastCalledWith(moved.id);
    expect(queue).toHaveBeenCalledOnce();
  });

  it('keeps a confirmed patch when a previous board refresh finishes late', async () => {
    const { store, repository, reads, writes, respond } = setup();
    const pending = repository.refreshAll();
    const saving = repository.patchTask(list.id, list.title, task.id, { title: 'Edited' }, task.etag);
    writes[0]!({ ok: true, data: { ...task, title: 'Edited', etag: '"v2"' } });
    store.upsertTask(await saving);
    respond(0);
    await pending;
    expect(store.getTaskById(list.id, task.id)).toMatchObject({ title: 'Edited', etag: '"v2"' });
    expect(reads).toHaveLength(1);
  });

  it('starts a fresh read after deletion and keeps it shared when the stale request settles', async () => {
    const { store, repository, reads, writes, respond } = setup();
    const stale = repository.refreshAll();
    const deleting = repository.deleteTask(list.id, task.id, task.etag);
    writes[0]!({ ok: true, data: { deleted: true } });
    await deleting;
    const latest = repository.refreshAll();
    expect(reads).toHaveLength(2);
    respond(0);
    await stale;
    expect(store.getTaskById(list.id, task.id)).toBeUndefined();
    const shared = repository.refreshAll();
    expect(reads).toHaveLength(2);
    reads[1]!({ ok: true, data: { lists: [list], tasksByList: { list: [] } } });
    await Promise.all([latest, shared]);
    expect(store.getSnapshot()).toMatchObject({ lists: [list], tasks: [] });
  });

  it('keeps the current refresh if a write was rejected', async () => {
    const { store, repository, reads, writes, respond } = setup();
    const pending = repository.refreshAll();
    const deleting = repository.deleteTask(list.id, task.id, task.etag);
    writes[0]!({ ok: false, error: 'Conflict', code: 'CONFLICT' });
    await expect(deleting).rejects.toMatchObject({ code: 'CONFLICT' });
    const shared = repository.refreshAll();
    expect(reads).toHaveLength(1);
    respond(0, 'Server version');
    await Promise.all([pending, shared]);
    expect(store.getTaskById(list.id, task.id)?.title).toBe('Server version');
  });
});
