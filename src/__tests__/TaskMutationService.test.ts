import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskEditorService } from '../data/TaskEditorService';
import { TaskMutationService } from '../data/TaskMutationService';
import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import { taskDraft } from '../domain/TaskEditorDraft';
import { TagParser } from '../domain/TagParser';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';

const list = { id: 'one', title: 'Home' };
const parent: TaskItem = {
  id: 'task', listId: list.id, listTitle: list.title, title: 'Test', etag: 'v1',
  notes: 'Text\n:tags:a,b,c', displayNotes: 'Text', tags: ['a', 'b', 'c'],
  status: 'needsAction', starred: false, position: '1',
};

function setup(initial = parent) {
  vi.useFakeTimers();
  const store = new TaskStore();
  const dom = new DomBridge();
  const repository = new TaskRepository(store, dom);
  const changed = vi.fn();
  const mutations = new TaskMutationService(repository, store, changed);
  const service = new TaskService(repository, store, dom, undefined, undefined, mutations);
  const editor = new TaskEditorService(repository, store, dom, mutations);
  const getTask = vi.spyOn(repository, 'getTask').mockResolvedValue(parent);
  const patch = vi.spyOn(repository, 'patchTask').mockImplementation(async (listId, title, id, updates, etag) => {
    const notes = updates.notes ?? parent.notes;
    return {
      ...parent, listId, listTitle: title, id, notes, ...TagParser.parse(notes),
      title: updates.title ?? parent.title, etag: etag === 'v1' ? 'v2' : 'v3',
    };
  });
  store.replaceAll([list], [initial]);
  const current = () => store.getTaskById(list.id, parent.id)!;
  return { store, repository, mutations, service, editor, changed, patch, getTask, current };
}

afterEach(() => vi.useRealTimers());

describe('native tag changes', () => {
  const card = { domTaskId: parent.id, domListId: list.id, title: parent.title, rawNotes: parent.notes };

  it.each(['add', 'remove'] as const)('refuses to %s a tag on a namesake after a refresh', async mode => {
    const { store, service, patch } = setup();
    store.upsertTask({ ...parent, id: 'namesake' });
    const refresh = vi.fn(async () => true);
    const result = service.changeNativeTag(
      { ...card, domTaskId: 'missing' }, mode, mode === 'add' ? 'new' : 'a', false, refresh,
    );
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ ok: false, message: expect.any(String) });
    expect(refresh).toHaveBeenCalledOnce();
    expect(patch).not.toHaveBeenCalled();
  });

  it('refuses an ambiguous task ID and honors the list ID when supplied', async () => {
    const { store, service, patch } = setup();
    store.upsertTask({ ...parent, listId: 'two', listTitle: 'Work' });
    const refresh = vi.fn(async () => true);
    const ambiguous = service.changeNativeTag({ ...card, domListId: undefined }, 'remove', 'a', false, refresh);
    await vi.runAllTimersAsync();
    expect((await ambiguous).ok).toBe(false);
    expect(patch).not.toHaveBeenCalled();
    const exact = service.changeNativeTag({ ...card, domListId: 'two' }, 'remove', 'a', false, refresh);
    await vi.runAllTimersAsync();
    expect((await exact).ok).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledExactlyOnceWith('two', 'Work', parent.id, { notes: 'Text\n:tags:b,c' }, 'v1');
  });

  it('refreshes once and updates only the newly resolved ID using its current ETag', async () => {
    const { store, service, patch } = setup();
    const target = { ...parent, id: btoa('target'), etag: 'fresh' };
    const refresh = vi.fn(async () => {
      store.upsertTask(target);
      return true;
    });
    const add = service.changeNativeTag({ ...card, domTaskId: 'target' }, 'add', 'new', false, refresh);
    await vi.runAllTimersAsync();
    expect((await add).ok).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledExactlyOnceWith(
      list.id, list.title, target.id, { notes: 'Text\n:tags:a,b,c,new' }, 'fresh',
    );
  });

  it('keeps rapid clicks on an exact versioned card in one batch despite DOM changes', async () => {
    const { service, patch, mutations } = setup();
    const refresh = vi.fn(async () => false);
    const remove = service.changeNativeTag(card, 'remove', 'a', true, refresh);
    const add = service.changeNativeTag(card, 'add', 'new', true, refresh);
    mutations.flushAll();
    expect(await Promise.all([remove, add])).toEqual([{ ok: true }, { ok: true }]);
    expect(refresh).not.toHaveBeenCalled();
    expect(patch).toHaveBeenCalledExactlyOnceWith(
      list.id, list.title, parent.id, { notes: 'Text\n:tags:b,c,new' }, 'v1',
    );
  });
});

describe('per-task mutations', () => {
  it('shows rapid changes immediately, then sends only the final notes with If-Match', async () => {
    const { service, patch, current, changed, getTask } = setup();
    const a = service.removeTag(parent, 'a');
    await vi.advanceTimersByTimeAsync(200);
    const b = service.removeTag(parent, 'b');
    const add = service.addTag(parent, 'new');
    expect(current().tags).toEqual(['c', 'new']);
    await vi.advanceTimersByTimeAsync(300);
    expect(patch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60);
    await Promise.all([a, b, add]);
    expect(getTask).not.toHaveBeenCalled();
    expect(patch).toHaveBeenCalledExactlyOnceWith('one', 'Home', 'task', { notes: 'Text\n:tags:c,new' }, 'v1');
    expect(current().etag).toBe('v2');
    expect(changed).toHaveBeenCalledExactlyOnceWith(parent);
  });

  it('removes a cancelled edit without writing to the API', async () => {
    const { service, patch, mutations, current } = setup();
    const add = service.addTag(parent, 'temporary');
    const remove = service.removeTag(parent, 'temporary');
    mutations.flushAll();
    await Promise.all([add, remove]);
    expect(current()).toEqual(parent);
    expect(patch).not.toHaveBeenCalled();
  });

  it('serializes slow writes and never reverts the newer local tags between acknowledgements', async () => {
    const { service, patch, mutations, current } = setup();
    let finish!: (task: TaskItem) => void;
    patch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = service.removeTag(parent, 'a');
    mutations.flushAll();
    const second = service.removeTag(parent, 'b');
    await vi.advanceTimersByTimeAsync(500);
    expect(patch).toHaveBeenCalledOnce();
    const middle = { ...parent, notes: 'Text\n:tags:b,c', tags: ['b', 'c'], etag: 'v2' };
    let last!: (task: TaskItem) => void;
    patch.mockImplementationOnce(() => new Promise(resolve => { last = resolve; }));
    finish(middle);
    expect((await first).ok).toBe(true);
    expect(current()).toMatchObject({ tags: ['c'], etag: 'v2' });
    expect(mutations.overlay([middle])[0]).toMatchObject({ tags: ['c'], etag: 'v2' });
    expect(patch).toHaveBeenLastCalledWith('one', 'Home', 'task', { notes: 'Text\n:tags:c' }, 'v2');
    last({ ...current(), etag: 'v3' });
    expect((await second).ok).toBe(true);
    expect(current()).toMatchObject({ tags: ['c'], etag: 'v3' });
  });

  it('allows independent writes even when two lists have the same task ID', async () => {
    const { service, store, mutations, patch } = setup();
    const other = { ...parent, listId: 'two' };
    store.upsertTask(other);
    const writes = [service.removeTag(parent, 'a'), service.removeTag(other, 'b')];
    mutations.flushAll();
    expect(patch).toHaveBeenCalledTimes(2);
    await Promise.all(writes);
    expect(store.getTaskById('two', parent.id)?.tags).toEqual(['a', 'c']);
  });

  it('combines an explicit editor save and pending tags, preserving Markdown', async () => {
    const { service, editor, current, patch, getTask } = setup();
    const quick = service.removeTag(parent, 'a');
    const draft = taskDraft(current());
    draft.description = 'Changed  \n    code';
    await editor.save({ task: draft, subtasks: [] });
    expect((await quick).ok).toBe(true);
    expect(getTask).not.toHaveBeenCalled();
    expect(patch).toHaveBeenCalledExactlyOnceWith(
      'one', 'Home', 'task', { notes: 'Changed  \n    code\n:tags:b,c' }, 'v1',
    );
    expect(current().etag).toBe('v2');
  });

  it('uses the new ETag when a draft was opened before a card change finished', async () => {
    const { service, editor, current, patch, mutations } = setup();
    const quick = service.removeTag(parent, 'a');
    const draft = taskDraft(current());
    mutations.flushAll();
    await quick;
    expect(mutations.matchesVersion(draft.original!, current())).toBe(true);
    expect(mutations.matchesVersion(draft.original!, { ...current(), notes: 'External edit' })).toBe(false);
    draft.description = 'New';
    await editor.save({ task: draft, subtasks: [] });
    expect(patch).toHaveBeenLastCalledWith('one', 'Home', 'task', { notes: 'New\n:tags:b,c' }, 'v2');
    expect(current()).toMatchObject({ etag: 'v3', tags: ['b', 'c'] });
  });

  it('rejects dependent changes on conflict without discarding unrelated local stars', async () => {
    const { service, store, current, patch, mutations } = setup();
    patch.mockRejectedValueOnce(new RepositoryError('Conflict', 'CONFLICT'));
    const first = service.removeTag(parent, 'a');
    mutations.flushAll();
    const second = service.removeTag(parent, 'b');
    store.patchTaskLocal(list.id, parent.id, { starred: true });
    expect((await first).ok).toBe(false);
    expect((await second).ok).toBe(false);
    expect(current()).toEqual({ ...parent, starred: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(patch).toHaveBeenCalledOnce();
  });

  it('reads only the conflicted task and keeps its new description on the next user action', async () => {
    const { service, current, mutations, getTask, patch, repository } = setup();
    const refresh = vi.spyOn(repository, 'refreshAll');
    patch.mockRejectedValueOnce(new RepositoryError('Conflict', 'CONFLICT'));
    getTask.mockResolvedValueOnce({
      ...parent, etag: 'v2', notes: 'Edited elsewhere\n:tags:a,b', displayNotes: 'Edited elsewhere', tags: ['a', 'b'],
    });
    const failed = service.removeTag(parent, 'a');
    mutations.flushAll();
    expect((await failed).ok).toBe(false);
    expect(getTask).toHaveBeenCalledExactlyOnceWith(parent);
    expect(current()).toMatchObject({ etag: 'v2', tags: ['a', 'b'] });
    expect(patch).toHaveBeenCalledOnce();
    const retry = service.removeTag(current(), 'a');
    mutations.flushAll();
    expect((await retry).ok).toBe(true);
    expect(patch).toHaveBeenLastCalledWith('one', 'Home', 'task', { notes: 'Edited elsewhere\n:tags:b' }, 'v2');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('preserves pending edits on an old refresh and protects newer data from another tab', async () => {
    const { service, store, current, mutations, patch } = setup();
    const pending = service.removeTag(parent, 'a');
    store.replaceAll([list], mutations.overlay([parent]));
    expect(current().tags).toEqual(['b', 'c']);
    const remote = { ...parent, title: 'Newer', etag: 'remote' };
    store.replaceAll([list], mutations.overlay([remote]));
    mutations.flushAll();
    expect((await pending).ok).toBe(false);
    expect(current()).toEqual(remote);
    expect(patch).not.toHaveBeenCalled();
  });

  it.each(['removed', 'edited'])('ignores a delayed response after a remote task was %s', async state => {
    const { service, store, current, mutations } = setup();
    const pending = service.removeTag(parent, 'a');
    mutations.flushAll();
    const remote = { ...parent, title: 'Newer', etag: 'remote' };
    if (state === 'removed') store.removeTask(list.id, parent.id);
    else store.upsertTask(remote);
    expect((await pending).ok).toBe(false);
    expect(current()).toEqual(state === 'removed' ? undefined : remote);
  });

  it('acquires an ETag only after comparing the current content when a snapshot has none', async () => {
    const { service, current, mutations, getTask, patch } = setup({ ...parent, etag: undefined });
    getTask.mockResolvedValueOnce({ ...parent, notes: 'different' });
    const stale = service.removeTag(current(), 'a');
    mutations.flushAll();
    expect((await stale).ok).toBe(false);
    expect(patch).not.toHaveBeenCalled();
    const pending = service.removeTag(current(), 'b');
    mutations.flushAll();
    expect((await pending).ok).toBe(true);
    expect(patch).toHaveBeenCalledExactlyOnceWith('one', 'Home', 'task', { notes: 'Text\n:tags:a,c' }, 'v1');
  });

  it('flushes edits before DELETE and restores only that family if deletion fails', async () => {
    const { service, repository, mutations, current, store } = setup();
    const child = { ...parent, id: 'child', parent: parent.id };
    const other = { ...parent, id: 'other' };
    store.upsertTask(child);
    store.upsertTask(other);
    let reject!: (error: Error) => void;
    const remove = vi.spyOn(repository, 'scheduleTaskDelete').mockImplementation(() =>
      new Promise((_, onError) => { reject = onError; }));
    const edit = service.removeTag(parent, 'a');
    const deletion = service.deleteTask(parent);
    await vi.waitFor(() => expect(remove).toHaveBeenCalledOnce(), { interval: 0 });
    expect((await edit).ok).toBe(true);
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      listId: parent.listId, taskId: parent.id, etag: 'v2', subtask: false, fingerprint: expect.any(String),
    }, expect.any(String));
    expect(store.getDisplaySnapshot().tasks).toEqual([other]);
    const unrelated = service.removeTag(other, 'b');
    mutations.flushAll();
    await unrelated;
    reject(new Error('Offline'));
    expect((await deletion).ok).toBe(false);
    expect(current().tags).toEqual(['b', 'c']);
    expect(store.getTaskById(list.id, child.id)).toEqual(child);
    expect(store.getTaskById(list.id, other.id)?.tags).toEqual(['a', 'c']);
  });

  it('moves a task only after all pending changes in its family have been saved', async () => {
    const { service, repository, current, store } = setup();
    const target = { id: 'two', title: 'Travel' };
    const move = vi.spyOn(repository, 'moveTask').mockRejectedValueOnce(new Error('Offline'));
    const tag = service.removeTag(parent, 'b');
    const result = await service.moveTaskToList(parent, target);
    expect((await tag).ok).toBe(true);
    expect(move).toHaveBeenCalledExactlyOnceWith(parent.listId, parent.id, target, 'v2');
    expect(result.ok).toBe(false);
    expect(current().tags).toEqual(['a', 'c']);
    expect(store.getTaskById(target.id, parent.id)).toBeUndefined();
  });

  it('does not reassign a child ID during the undo window from either the badge or the editor', async () => {
    const { service, repository, editor, store } = setup();
    const child = { ...parent, id: 'child', parent: parent.id };
    const target = { id: 'two', title: 'Travel' };
    store.addList(target);
    store.upsertTask(child);
    store.setPendingDelete(list.id, child.id, true);
    const move = vi.spyOn(repository, 'moveTask');
    const create = vi.spyOn(repository, 'createTaskList');
    const feedback = await service.moveTaskToList(parent, target);
    expect(feedback.ok).toBe(false);
    expect((await service.moveTaskToNewList(parent, 'Work')).ok).toBe(false);
    await expect(editor.save({
      task: { ...taskDraft(parent), listId: target.id }, subtasks: [],
    })).rejects.toThrow(feedback.message);
    expect(move).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
