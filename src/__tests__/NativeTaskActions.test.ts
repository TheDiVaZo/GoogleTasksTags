import { describe, expect, it, vi } from 'vitest';
import { mapRawTask } from '../data/taskUpdates';
import { nativeDeleteTarget, NativeTaskActions } from '../integration/NativeTaskActions';

const a = { domListId: 'list', domTaskId: 'a' };
const b = { ...a, domTaskId: 'b' };

describe('native task clicks during a task refresh', () => {
  it('lets the editor read a small list while another list is still loading', async () => {
    let finish!: (ok: boolean) => void;
    const slow = new Promise<boolean>(resolve => { finish = resolve; });
    const load = vi.fn(async (id?: string) => id === 'archive' ? slow : true);
    const actions = new NativeTaskActions(load);
    const background = actions.refresh('archive');
    const current = actions.refresh('today');
    expect(actions.refresh('today')).toBe(current);
    await expect(current).resolves.toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    finish(true);
    await background;
  });

  it('keeps the click snapshot for content verification and rejects a different deletion target', () => {
    const source = mapRawTask({ id: 'a', status: 'needsAction', parent: 'p' }, 'list', 'Home', false);
    const latest = { ...source, notes: 'Edited during lookup', etag: 'new' };
    expect(nativeDeleteTarget(source, latest)).toBe(source);
    expect(nativeDeleteTarget(undefined, latest)).toBe(latest);
    expect(nativeDeleteTarget(source, { ...latest, listId: 'other' })).toBeUndefined();
    expect(nativeDeleteTarget(source, { ...latest, id: 'b' })).toBeUndefined();
    expect(nativeDeleteTarget(source, { ...latest, parent: undefined })).toBeUndefined();
    expect(nativeDeleteTarget(source, { ...latest, status: 'completed' })).toBeUndefined();
  });

  it('lets different trash buttons share a refresh, including during an editor lookup', async () => {
    let respond!: (ok: boolean) => void;
    const load = vi.fn(() => new Promise<boolean>(resolve => { respond = resolve; }));
    const actions = new NativeTaskActions(load);
    const editor = actions.begin({ ...a, domTaskId: 'c' }, 'parent')!;
    const read = actions.refresh();
    const first = actions.begin(a, 'delete')!;
    const second = actions.begin(b, 'delete')!;
    expect(actions.refresh()).toBe(read);
    expect(load).toHaveBeenCalledOnce();
    expect(actions.begin({ ...a }, 'delete')).toBeUndefined();
    expect(actions.begin({ ...a, domTaskId: 'd' }, 'task')).toBeUndefined();
    respond(true);
    await expect(read).resolves.toBe(true);
    editor.finish();
    expect(first.active()).toBe(true);
    first.finish();
    expect(second.active()).toBe(true);
    second.finish();
    expect(actions.begin(a, 'task')).toBeDefined();
  });

  it('distinguishes identical IDs in different lists and permits a retry after failure', async () => {
    const load = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const actions = new NativeTaskActions(load);
    const first = actions.begin(a, 'delete')!;
    const other = actions.begin({ ...a, domListId: 'other' }, 'delete')!;
    expect(await Promise.all([actions.refresh(), actions.refresh()])).toEqual([false, false]);
    first.finish();
    other.finish();
    expect(actions.begin(a, 'delete')).toBeDefined();
    await expect(actions.refresh()).resolves.toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('invalidates old clicks on navigation without releasing a new click on the same row', () => {
    const actions = new NativeTaskActions(vi.fn());
    const first = actions.begin(a, 'delete')!;
    const editor = actions.begin(b, 'task')!;
    actions.cancel();
    expect(first.active()).toBe(false);
    expect(editor.active()).toBe(false);
    const next = actions.begin(a, 'delete')!;
    const nextEditor = actions.begin(b, 'parent')!;
    first.finish();
    editor.finish();
    expect(next.active()).toBe(true);
    expect(nextEditor.active()).toBe(true);
    expect(actions.begin({ ...b, domTaskId: 'c' }, 'task')).toBeUndefined();
  });

  it('does not retarget a pending deletion when Google recycles, hides or removes the row', () => {
    const actions = new NativeTaskActions(vi.fn());
    const pending = actions.begin(a, 'delete')!;
    const column = { dataset: { taskListId: 'list' } };
    const card = { dataset: { taskId: 'a' }, closest: () => column };
    const trigger = { isConnected: true, checkVisibility: () => true, closest: () => card };
    const matches = () => pending.matches(trigger as unknown as HTMLButtonElement);
    expect(matches()).toBe(true);
    card.dataset.taskId = 'b';
    expect(matches()).toBe(false);
    card.dataset.taskId = 'a';
    column.dataset.taskListId = 'other';
    expect(matches()).toBe(false);
    column.dataset.taskListId = 'list';
    trigger.checkVisibility = () => false;
    expect(matches()).toBe(false);
    trigger.checkVisibility = () => true;
    trigger.isConnected = false;
    expect(matches()).toBe(false);
  });
});
