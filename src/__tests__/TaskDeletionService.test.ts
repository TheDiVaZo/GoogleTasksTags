import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskDeleteQueue } from '../background/TaskDeleteQueue';
import { TaskDeletionService } from '../data/TaskDeletionService';
import { TaskMutationService } from '../data/TaskMutationService';
import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { t } from '../i18n/i18n';
import { TaskStore } from '../data/TaskStore';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';
import type { showTaskDeleteUndo } from '../ui/TaskDeleteUndo';

const list = { id: 'one', title: 'Home' };
const parent: TaskItem = {
  listId: list.id, listTitle: list.title, id: 'parent', etag: 'v1', title: 'Task',
  notes: ':tags:a', displayNotes: '', tags: ['a'], status: 'needsAction', position: '1', starred: false,
  webViewLink: 'https://tasks.google.com/task/nativeParent?foo=bar',
};
const child: TaskItem = { ...parent, id: 'child', parent: parent.id, webViewLink: undefined, tags: [] };
const other: TaskItem = { ...parent, id: 'other', webViewLink: undefined, tags: ['b'] };

function setup() {
  vi.useFakeTimers();
  const store = new TaskStore();
  store.replaceAll([list], [parent, child, other]);
  const repository = new TaskRepository(store, new DomBridge());
  const queue = new TaskDeleteQueue();
  const remove = vi.fn(async (_listId: string, _id: string, _etag?: string) => {});
  const schedule = vi.spyOn(repository, 'scheduleTaskDelete').mockImplementation(({ listId, taskId, etag }, token) =>
    queue.schedule(token, () => queue.run(listId, () => remove(listId, taskId, etag))));
  const cancel = vi.spyOn(repository, 'cancelTaskDelete').mockImplementation(async token => queue.cancel(token));
  const notify = vi.fn<typeof showTaskDeleteUndo>(() => vi.fn());
  const service = new TaskDeletionService(store, repository, new TaskMutationService(repository, store), notify);
  return { store, repository, schedule, cancel, notify, service, remove };
}

afterEach(() => vi.useRealTimers());

describe('quick delete', () => {
  it('keeps a family hidden across refreshes, then restores the latest rows on undo', async () => {
    const { service, store, notify, remove, schedule } = setup();
    const deletion = service.deleteTask(parent);
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce(), { interval: 0 });
    await vi.advanceTimersByTimeAsync(4999);
    expect(service.isDeleted('nativeParent', '~default')).toBe(true);
    expect(service.isDeleted(parent.id, 'other-list')).toBe(false);
    const updated = { ...parent, title: 'Edited elsewhere', etag: 'v2' };
    store.replaceAll([list], [other, updated, child]);
    expect(store.getTaskTree().map(node => node.task)).toEqual([other]);
    expect(store.getAllTagCounts()).toEqual(new Map([['b', 1]]));
    expect(store.getDisplaySnapshot().tasks).toBe(store.getDisplaySnapshot().tasks);
    expect(await notify.mock.calls[0]![1]()).toBe(true);
    expect(await deletion).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(20);
    expect(remove).not.toHaveBeenCalled();
    expect(store.getDisplaySnapshot().tasks).toEqual([other, updated, child]);
    expect(service.isDeleted('nativeParent', list.id)).toBe(false);
  });

  it('deduplicates repeated clicks and cancels only the selected deletion', async () => {
    const { service, store, notify, schedule, remove } = setup();
    const first = service.deleteTask(child);
    await service.deleteTask(child);
    const second = service.deleteTask(other);
    // The browser computes the digest before starting each undo window.
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledTimes(2), { interval: 0 });
    await vi.advanceTimersByTimeAsync(4999);
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    expect(store.getTaskTree()).toEqual([{ task: parent, subtasks: [] }]);
    expect(await notify.mock.calls.find(([row]) => row.id === other.id)![1]()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([first, second]);
    expect(remove).toHaveBeenCalledExactlyOnceWith(list.id, child.id, child.etag);
    expect(service.isDeleted(child.id, list.id)).toBe(true);
    expect(store.getSnapshot().tasks).toEqual([parent, other]);
  });

  it('honors a confirmed deletion in another tab even if the local attempt is cancelled', async () => {
    const { service, store, notify, schedule } = setup();
    const deletion = service.deleteTask(parent);
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce(), { interval: 0 });
    await vi.advanceTimersByTimeAsync(1);
    service.confirmExternal(list.id, parent.id);
    await notify.mock.calls[0]![1]();
    await deletion;
    expect(store.getDisplaySnapshot().tasks).toEqual([other]);
    expect(service.isDeleted('nativeParent', list.id)).toBe(true);
  });

  it('leaves scheduled deletion with the worker when the UI closes', async () => {
    const { service, store, notify, cancel, remove, schedule } = setup();
    const deletion = service.deleteTask(parent);
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce(), { interval: 0 });
    await vi.advanceTimersByTimeAsync(1);
    service.dispose();
    expect(notify.mock.results[0]!.value).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await deletion).toEqual({ ok: true });
    expect(remove).toHaveBeenCalledOnce();
    expect(store.getSnapshot().tasks).toEqual([other]);
  });

  it('restores only the remaining undo time on remount and permits a fresh deletion afterwards', async () => {
    const { service, store, notify, schedule } = setup();
    const deletion = service.deleteTask(child);
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce(), { interval: 0 });
    await vi.advanceTimersByTimeAsync(500);
    service.dispose();
    await vi.advanceTimersByTimeAsync(2000);
    service.start();
    expect(notify.mock.calls[1]![2]).toBe(2500);
    expect(service.isDeleted(child.id, list.id)).toBe(true);
    expect(schedule).toHaveBeenCalledOnce();
    await notify.mock.calls[1]![1]();
    await deletion;
    const again = service.deleteTask(child);
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledTimes(2), { interval: 0 });
    await vi.advanceTimersByTimeAsync(5000);
    await again;
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().tasks).toEqual([parent, other]);
  });

  it('rejects a stale or unverifiable target before scheduling', async () => {
    const { service, store, schedule, repository, notify } = setup();
    store.removeTask(list.id, other.id);
    expect((await service.deleteTask(other)).ok).toBe(false);
    const unversioned = { ...parent, etag: undefined };
    store.upsertTask(unversioned);
    vi.spyOn(repository, 'getTask').mockResolvedValue({ ...parent, title: 'Changed' });
    expect((await service.deleteTask(unversioned)).ok).toBe(false);
    expect(schedule).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not silently retarget a stale board click after a subtask edit', async () => {
    const { service, store, schedule } = setup();
    store.upsertTask({ ...child, notes: 'Changed elsewhere', etag: 'v2' });
    expect(await service.deleteTask(child)).toEqual({ ok: false, message: t('task.delete.subtaskConflict') });
    expect(schedule).not.toHaveBeenCalled();
  });

  it('does not silently delete a parent edited between the click and the lookup', async () => {
    const { service, store, schedule } = setup();
    store.upsertTask({ ...parent, title: 'Renamed', etag: 'v2' });
    expect(await service.deleteTask(parent)).toEqual({ ok: false, message: t('task.delete.conflict') });
    expect(schedule).not.toHaveBeenCalled();
  });

  it('uses the page language for a worker conflict and restores the subtask', async () => {
    const { service, store, schedule } = setup();
    schedule.mockRejectedValueOnce(new RepositoryError('Worker error in another language', 'CONFLICT'));
    expect(await service.deleteTask(child)).toEqual({ ok: false, message: t('task.delete.subtaskConflict') });
    expect(schedule.mock.calls[0]![0]).toEqual({
      listId: child.listId, taskId: child.id, etag: child.etag, subtask: true, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(store.getDisplaySnapshot().tasks).toContain(child);
    expect(service.isDeleted(child.id, list.id)).toBe(false);
  });
});
