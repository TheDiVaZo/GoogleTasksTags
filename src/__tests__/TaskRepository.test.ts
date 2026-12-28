import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskEditorService } from '../data/TaskEditorService';
import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import { mapRawTask } from '../data/taskUpdates';
import { newSubtask, newTask, taskDraft } from '../domain/TaskEditorDraft';
import { DomBridge } from '../integration/DomBridge';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

const list = { id: 'list', title: 'Tasks' };
const task = { id: 'task', title: 'Original', status: 'needsAction' as const, etag: '"v1"' };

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
  const onListChange = vi.fn();
  const repository = new TaskRepository(store, dom, onListChange);
  const respond = (index: number, title = task.title) => {
    reads[index]!({ ok: true, data: { lists: [list], tasksByList: { list: [{ ...task, title }] } } });
  };
  return { store, repository, reads, writes, respond, requests, dom, onListChange };
}

describe('TaskRepository refresh ordering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('recovers a native completion missing from the list only from a confirmed individual read', async () => {
    const { store, repository, requests, writes } = setup();
    const parent = mapRawTask(task, list.id, list.title, false);
    const raw = { ...task, id: 'child', parent: task.id };
    const source = mapRawTask(raw, list.id, list.title, false);
    store.replaceAll([list], [parent]);
    const pending = repository.reconcileNativeCompletion(source);
    expect(requests[0]).toMatchObject({ type: 'GET_TASK', listId: list.id, taskId: raw.id });
    expect(store.getSnapshot().tasks).toEqual([parent]);
    const done = { ...raw, status: 'completed', etag: '"v2"' };
    writes[0]!({ ok: true, data: done });
    await pending;
    expect(store.getTaskById(list.id, raw.id)).toMatchObject(done);
    await repository.reconcileNativeCompletion(source);
    expect(requests).toHaveLength(1);
  });

  it.each([{ hidden: true }, { deleted: true }, { parent: 'other' }, { id: 'other' }])(
    'does not restore an inaccessible or mismatched subtask from a native shortcut (%o)', async change => {
      const { store, repository, writes } = setup();
      const parent = mapRawTask(task, list.id, list.title, false);
      const raw = { ...task, id: 'child', parent: task.id };
      store.replaceAll([list], [parent]);
      const pending = repository.reconcileNativeCompletion(mapRawTask(raw, list.id, list.title, false));
      writes[0]!({ ok: true, data: { ...raw, status: 'completed', ...change } });
      await pending;
      expect(store.getSnapshot().tasks).toEqual([parent]);
    },
  );

  it('does not replace a concurrent edit while checking a native completion', async () => {
    const { store, repository, writes } = setup();
    const parent = mapRawTask(task, list.id, list.title, false);
    const raw = { ...task, id: 'child', parent: task.id };
    const child = mapRawTask(raw, list.id, list.title, false);
    store.replaceAll([list], [parent, child]);
    const pending = repository.reconcileNativeCompletion(child);
    store.patchTaskLocal(list.id, child.id, { title: 'Newer' });
    writes[0]!({ ok: true, data: { ...raw, status: 'completed' } });
    await pending;
    expect(store.getTaskById(list.id, child.id)?.title).toBe('Newer');
  });

  it('only updates Google list labels and visibility after a confirmed change', async () => {
    const { store, repository, writes, onListChange } = setup();
    store.replaceAll([list], []);
    const failed = repository.renameList(list, 'Wrong');
    writes[0]!({ ok: false, error: 'conflict', code: 'CONFLICT' });
    await expect(failed).rejects.toThrow('conflict');
    expect(onListChange).not.toHaveBeenCalled();

    const updated = { ...list, title: 'Updated' };
    const rename = repository.renameList(list, updated.title);
    writes[1]!({ ok: true, data: updated });
    await rename;
    expect(onListChange).toHaveBeenCalledExactlyOnceWith(list, updated.title);
    const preview = repository.deleteList(list.id);
    writes[2]!({ ok: true, data: { kind: 'confirm', title: updated.title, count: 0, confirmation: 'ok' } });
    await preview;
    expect(onListChange).toHaveBeenCalledOnce();
    const removal = repository.deleteList(list.id, 'ok');
    writes[3]!({ ok: true, data: { kind: 'done' } });
    await removal;
    expect(onListChange).toHaveBeenLastCalledWith(updated, null);
  });

  it('does not resurrect deleted lists or task families during the initial load', async () => {
    const { store, repository, reads } = setup();
    const refresh = repository.refreshAll();
    repository.applyRemovalOrRename({ type: 'TASK_DELETED', listId: list.id, taskId: task.id });
    repository.applyRemovalOrRename({ type: 'LIST_RENAMED', list: { ...list, title: 'Revised' } });
    repository.applyRemovalOrRename({ type: 'LIST_DELETED', listId: 'other' });
    reads[0]!({ ok: true, data: {
      lists: [{ ...list, isDefault: true }, { ...list, id: 'other' }],
      tasksByList: {
        list: [task, { ...task, id: 'child', parent: task.id }, { ...task, id: 'surviving' }],
        other: [{ ...task, id: 'old' }],
      },
    } });
    await refresh;
    expect(store.getSnapshot().lists).toEqual([{ ...list, title: 'Revised', isDefault: true }]);
    expect(store.getSnapshot().tasks).toMatchObject([{ id: 'surviving', listTitle: 'Revised' }]);
  });

  it('uses the confirmed task across tabs and preserves local stars without a follow-up fetch', () => {
    const { store, repository, requests } = setup();
    const previous = {
      ...task, listId: list.id, listTitle: list.title, notes: 'Old\n:tags:home,work',
      displayNotes: 'Old', tags: ['home', 'work'], position: '1', starred: true, status: 'needsAction' as const,
    };
    const updated = {
      ...task, status: 'needsAction' as const, etag: '"v2"', updated: '2026-12-14T12:00:00Z',
      notes: 'New text\n:tags:home',
    };
    store.replaceAll([list], [previous]);
    const onChange = vi.fn();
    store.subscribe(onChange);
    const changed = [{ listId: list.id, taskId: task.id, task: updated }];
    expect(repository.applyRemoteChanges({
      type: 'TAGS_CHANGED', from: 'work', to: null, merged: false, complete: true,
      changed: [...changed, { listId: list.id, taskId: 'archived' }],
    })).toEqual([previous]);
    expect(store.getSnapshot().tasks).toHaveLength(1);
    expect(store.getTaskById(list.id, task.id)).toMatchObject({
      ...updated, displayNotes: 'New text', tags: ['home'], starred: true,
    });
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed });
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [{
      listId: list.id, taskId: task.id,
      task: { ...updated, notes: 'Late reply', etag: '"v1"', updated: '2026-12-14T11:59:00Z' },
    }] });
    expect(onChange).toHaveBeenCalledOnce();
    expect(store.getTaskById(list.id, task.id)?.etag).toBe('"v2"');
    expect(requests).toHaveLength(0);
  });

  it('merges changes from another tab into an earlier snapshot without restarting it', async () => {
    const { store, repository, requests, respond } = setup();
    const refresh = repository.refreshAll();
    const updated = { ...task, status: 'needsAction' as const, etag: '"v2"', notes: 'New\n:tags:new' };
    repository.applyRemoteChanges({
      type: 'TASKS_PATCHED', changed: [{ listId: list.id, taskId: task.id, task: updated }],
    });
    respond(0);
    await refresh;
    expect(store.getTaskById(list.id, task.id)).toMatchObject({ ...updated, tags: ['new'] });
    expect(requests).toHaveLength(1);
  });

  it('keeps pending local edits during a refresh and bypasses shared reads for explicit conflict checks', async () => {
    const { store, repository, requests, respond } = setup();
    repository.setPendingTransform(tasks => tasks.map(row => ({ ...row, title: 'Local edit' })));
    const stale = repository.refreshAll();
    const forced = repository.refreshAll(true);
    expect(requests[1]).toMatchObject({ type: 'FETCH_ALL_TASKS', force: true });
    respond(1);
    respond(0, 'Old title');
    await Promise.all([stale, forced]);
    expect(store.getTaskById(list.id, task.id)?.title).toBe('Local edit');
  });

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

  it.each(['parent', 'subtask'])('requires an applied refresh before repeating an unconfirmed %s insert', async kind => {
    const { store, repository, dom, reads, writes } = setup();
    const parent = mapRawTask(task, list.id, list.title, false);
    store.replaceAll([list], [parent]);
    const editor = new TaskEditorService(repository, store, dom);
    const child = kind === 'subtask';
    const draft = child
      ? { task: taskDraft(parent), subtasks: [{ ...newSubtask(list.id), title: 'New' }] }
      : { task: { ...newTask(list.id), title: 'New' }, subtasks: [] };
    const save = () => child ? editor.save(draft) : editor.create(draft);
    vi.spyOn(repository, 'getTask').mockResolvedValue(parent);
    const insert = vi.spyOn(repository, child ? 'createSubtask' : 'createTask')
      .mockRejectedValue(new RepositoryError('Lost response', 'API_ERROR'));
    await expect(save()).rejects.toThrow();

    const retry = save();
    const edit = repository.patchTask(list.id, list.title, 'other', { title: 'Edited' });
    writes[0]!({ ok: true, data: { ...task, id: 'other', title: 'Edited' } });
    await edit;
    const snapshot = () => ({ ok: true as const, data: {
      lists: [list], tasksByList: { list: [task, {
        ...task, id: 'created', title: 'New', parent: child ? task.id : undefined,
      }] },
    } });
    reads[0]!(snapshot());
    await expect(retry).rejects.toThrow();
    expect(insert).toHaveBeenCalledOnce();
    expect(store.getTaskById(list.id, 'created')).toBeUndefined();

    // The failed check must leave the guard on the draft for the next Save.
    const next = save();
    reads[1]!(snapshot());
    await expect(next).rejects.toThrow();
    expect(store.getTaskById(list.id, 'created')).toBeDefined();
    expect(insert).toHaveBeenCalledOnce();
  });

  it('distinguishes an overridden forced read from its ordinary callers and keeps the new read active', async () => {
    const { repository, store, respond } = setup();
    const checking = repository.refreshAll(true);
    const shared = repository.refreshAll();
    const latest = repository.refreshAll(true);
    respond(0, 'Stale');
    await expect(checking).rejects.toMatchObject({ code: 'API_ERROR' });
    await shared;
    expect(store.getSnapshot().tasks).toHaveLength(0);
    respond(1, 'Latest');
    await latest;
    expect(store.getTaskById(list.id, task.id)?.title).toBe('Latest');
  });

  it('keeps the previous sibling of a new subtask separate from the API body', async () => {
    const { repository, writes, requests } = setup();
    const adding = repository.createSubtask(list.id, list.title, task.id, { title: 'Child' }, 'first');
    expect(requests[0]).toMatchObject({
      type: 'CREATE_SUBTASK', listId: list.id, parentTaskId: task.id, previousTaskId: 'first', task: { title: 'Child' },
    });
    writes[0]!({ ok: true, data: { ...task, id: 'second', title: 'Child', parent: task.id } });
    expect(await adding).toMatchObject({ id: 'second', parent: task.id, listId: list.id });
  });

  it('moves a child using its parent and version and discards a late snapshot', async () => {
    const { repository, store, requests, writes, respond } = setup();
    const parent = mapRawTask(task, list.id, list.title, false);
    const raw = { ...task, id: 'child', parent: task.id, position: '7', notes: ':tags:note' };
    const child = mapRawTask(raw, list.id, list.title, true);
    store.replaceAll([list], [parent, child]);
    await expect(repository.moveSubtask(parent)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(repository.moveSubtask(child, task.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(repository.moveSubtask(child, child.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(requests).toHaveLength(0);

    const pending = repository.refreshAll();
    const moving = repository.moveSubtask(child, 'previous');
    expect(requests[1]).toEqual({
      type: 'MOVE_SUBTASK', listId: list.id, taskId: child.id, parentTaskId: task.id,
      previousTaskId: 'previous', etag: child.etag,
    });
    writes[0]!({ ok: true, data: { ...raw, position: '2', etag: '"moved"' } });
    store.upsertTask(await moving);
    respond(0);
    await pending;
    expect(store.getTaskById(list.id, child.id)).toEqual({ ...child, position: '2', etag: '"moved"' });
  });

  it('keeps remote subtask insertions and moves in order across a stale refresh and duplicate events', async () => {
    const { repository, store, reads } = setup();
    const first = { ...task, id: 'one', parent: task.id, position: '1' };
    const second = { ...first, id: 'two', position: '2' };
    const created = { listId: list.id, taskId: second.id, task: second, created: true };
    const moved = { listId: list.id, taskId: first.id, task: { ...first, position: '3' } };
    store.replaceAll([list], [task, first].map(item => mapRawTask(item, list.id, list.title, false)));
    const refresh = repository.refreshAll();
    const onChange = vi.fn();
    store.subscribe(onChange);
    const children = () => store.getTaskTree()[0]!.subtasks.map(row => row.id);
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [created] });
    expect(children()).toEqual(['one', 'two']);
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [moved] });
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [created, moved] });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(children()).toEqual(['two', 'one']);
    reads[0]!({ ok: true, data: { lists: [list], tasksByList: { list: [task, first] } } });
    await refresh;
    expect(children()).toEqual(['two', 'one']);
    repository.applyRemovalOrRename({ type: 'TASK_DELETED', listId: list.id, taskId: first.id });
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [moved] });
    expect(children()).toEqual(['two']);
  });

  it('only adds explicitly created, visible children of a loaded parent in the same list', () => {
    const { repository, store } = setup();
    const parent = mapRawTask(task, list.id, list.title, false);
    store.replaceAll([list], [parent]);
    const changed = vi.fn();
    store.subscribe(changed);
    const raw = { ...task, id: 'child', parent: task.id };
    const record = { listId: list.id, taskId: raw.id, task: raw, created: true };
    repository.applyRemoteChanges({ type: 'TASKS_PATCHED', changed: [
      { ...record, listId: 'other' },
      { ...record, task: { ...raw, parent: 'missing' } },
      { ...record, task: { ...raw, hidden: true } },
      { ...record, task: { ...raw, deleted: true } },
      { ...record, created: false },
    ] });
    expect(changed).not.toHaveBeenCalled();
    expect(store.getSnapshot().tasks).toEqual([parent]);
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

  it.each(['source', 'both', 'reassigned', 'rejected'])(
    'reconciles an optimistic move with a refresh that finishes first (%s)', async scenario => {
      const { store, repository, dom, writes, reads, requests } = setup();
      const service = new TaskService(repository, store, dom);
      const destination = { id: 'other', title: 'Work' };
      const unrelated = { id: 'third', title: 'Unrelated' };
      const lists = [list, destination, unrelated];
      const parent = mapRawTask(task, list.id, list.title, false);
      const child = { ...task, id: 'child', parent: task.id };
      const family = scenario === 'reassigned' ? [task, child] : [task];
      const moved = { ...task, id: scenario === 'reassigned' ? 'new-id' : task.id, etag: '"moved"' };
      store.replaceAll(lists, family.map(row => mapRawTask(row, list.id, list.title, false)));

      const moving = service.moveTaskToList(parent, destination);
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(requests[0]?.type).toBe('MOVE_TASK');
      expect(store.getTaskById(destination.id, task.id)).toBeDefined();
      const refresh = repository.refreshAll();
      reads[0]!({ ok: true, data: { lists, tasksByList: {
        list: family, other: scenario === 'both' ? [moved] : [], third: [task],
      } } });
      await refresh;
      if (scenario === 'rejected') {
        writes[0]!({ ok: false, code: 'API_ERROR', error: 'Offline' });
        expect((await moving).ok).toBe(false);
        expect(store.getTaskById(list.id, task.id)).toEqual(parent);
        expect(store.getTaskById(destination.id, task.id)).toBeUndefined();
      } else {
        writes[0]!({ ok: true, data: moved });
        expect((await moving).ok).toBe(true);
        expect(store.getSnapshot().tasks.filter(row => row.listId === list.id)).toEqual([]);
        const rows = store.getSnapshot().tasks.filter(row => row.listId === destination.id);
        expect(rows).toHaveLength(family.length);
        expect(rows[0]).toMatchObject({ id: moved.id, etag: moved.etag });
        if (scenario === 'reassigned') {
          expect(rows[1]).toMatchObject({ id: child.id, parent: moved.id });
          reads[1]!({ ok: false, code: 'API_ERROR', error: 'Offline' });
        }
      }
      expect(store.getTaskById(unrelated.id, task.id)?.etag).toBe(task.etag);
    },
  );

  it('preserves a different family using the old ID when a refresh misses the moving task', async () => {
    const { store, repository, dom, writes, reads } = setup();
    const service = new TaskService(repository, store, dom);
    const destination = { id: 'other', title: 'Work' };
    const lists = [list, destination];
    const parent = mapRawTask(task, list.id, list.title, false);
    const existing = { ...task, title: 'Unrelated' };
    const child = { ...task, id: 'child', parent: existing.id };
    const family = [existing, child].map(row => mapRawTask(row, destination.id, destination.title, false));
    store.replaceAll(lists, [parent, ...family]);

    const moving = service.moveTaskToList(parent, destination);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(store.getSnapshot().tasks).toEqual([parent, ...family]);
    const refresh = repository.refreshAll();
    reads[0]!({ ok: true, data: { lists, tasksByList: { list: [], other: [existing, child] } } });
    await refresh;
    writes[0]!({ ok: true, data: { ...task, id: 'moved' } });
    expect((await moving).ok).toBe(true);
    expect(store.getSnapshot().tasks).toEqual([...family, expect.objectContaining({
      listId: destination.id, id: 'moved', title: task.title,
    })]);
    reads[1]!({ ok: false, code: 'API_ERROR', error: 'Offline' });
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
    const deleting = repository.deleteTask({ listId: destination.id, taskId: moved.id, etag: moved.etag });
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
    const deleting = repository.deleteTask({ listId: list.id, taskId: task.id, etag: task.etag });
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
    const deleting = repository.deleteTask({ listId: list.id, taskId: task.id, etag: task.etag });
    writes[0]!({ ok: false, error: 'Conflict', code: 'CONFLICT' });
    await expect(deleting).rejects.toMatchObject({ code: 'CONFLICT' });
    const shared = repository.refreshAll();
    expect(reads).toHaveLength(1);
    respond(0, 'Server version');
    await Promise.all([pending, shared]);
    expect(store.getTaskById(list.id, task.id)?.title).toBe('Server version');
  });
});
