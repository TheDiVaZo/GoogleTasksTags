import { describe, expect, it, vi } from 'vitest';
import { TaskMutationService } from '../data/TaskMutationService';
import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import { defaultBoardSettings } from '../domain/BoardView';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';
import { SubtaskFolds } from '../ui/SubtaskFolds';

const parent: TaskItem = {
  id: 'p', listId: 'l', listTitle: 'Home', title: 'Plan', status: 'needsAction', etag: 'v1',
  position: '1', tags: ['home', 'week'], notes: '', displayNotes: '', starred: false,
};

function setup() {
  const store = new TaskStore();
  const dom = new DomBridge();
  const repository = new TaskRepository(store, dom);
  const mutations = new TaskMutationService(repository, store);
  const service = new TaskService(repository, store, dom, undefined, undefined, mutations);
  const move = vi.spyOn(repository, 'moveSubtask');
  const children: TaskItem[] = ['a', 'b', 'c'].map((id, i) => ({
    ...parent, parent: parent.id, id, tags: [], title: 'Same title', position: String(2 * (i + 1)),
    status: id === 'b' ? 'completed' : 'needsAction',
  }));
  store.replaceAll([{ id: parent.listId, title: parent.listTitle }], [parent, ...children]);
  const node = () => store.getTaskTree(true)[0]!;
  const order = () => node().subtasks.map(row => row.id).join('');
  const reorder = (from: string, to: string) => service.reorderSubtask(node(), from, to);
  return { store, repository, mutations, service, move, children, node, order, reorder };
}

describe('moving subtasks on a board', () => {
  it.each([
    ['a', 'c', 'c', '7', 'bca'], ['c', 'a', undefined, '1', 'cab'],
    ['c', 'b', 'a', '3', 'acb'], ['b', 'c', 'c', '7', 'acb'],
  ] as const)('moves %s into the slot of %s using one request and the same parent', async (from, to, previous, position, expected) => {
    const { store, move, reorder, order, children } = setup();
    const source = children.find(child => child.id === from)!;
    move.mockResolvedValue({ ...source, position, etag: 'v2' });
    const result = reorder(from, to);
    expect(order()).toBe(expected);
    expect(store.getTaskById('l', from)).toBe(source);
    expect(await result).toEqual({ ok: true });
    expect(move).toHaveBeenCalledExactlyOnceWith(source, previous);
    expect(store.getTaskById('l', from)).toMatchObject({ status: source.status, etag: 'v2', position, parent: 'p' });
    expect(order()).toBe(expected);
  });

  it('uses the confirmed ETag for a rapid second move and retains the preview through a refresh', async () => {
    const { store, move, reorder, order, children } = setup();
    let finish!: (item: TaskItem) => void;
    const first = new Promise<TaskItem>(resolve => { finish = resolve; });
    const updated = { ...children[0]!, position: '5', etag: 'v2' };
    move.mockReturnValueOnce(first).mockResolvedValueOnce({ ...updated, position: '8', etag: 'v3' });
    const one = reorder('a', 'b');
    const two = reorder('a', 'c');
    await vi.waitFor(() => expect(move).toHaveBeenCalledOnce());
    store.replaceAll([], [parent, ...children]);
    expect(order()).toBe('bca');
    const observed: string[] = [];
    store.subscribe(() => observed.push(order()));
    finish(updated);
    expect(await Promise.all([one, two])).toEqual([{ ok: true }, { ok: true }]);
    expect(move).toHaveBeenNthCalledWith(2, updated, 'c');
    expect(new Set(observed)).toEqual(new Set(['bca']));
    expect(store.getTaskById('l', 'a')?.etag).toBe('v3');
  });

  it('restores the last confirmed order, discards dependent drops and allows retry', async () => {
    const { move, reorder, order, children } = setup();
    move.mockResolvedValueOnce({ ...children[0]!, position: '5', etag: 'v2' })
      .mockRejectedValueOnce(new RepositoryError('stale', 'CONFLICT'));
    const writes = [reorder('a', 'b'), reorder('a', 'c'), reorder('c', 'b')];
    expect(order()).toBe('cba');
    expect((await Promise.all(writes)).map(result => result.ok)).toEqual([true, false, false]);
    expect(move).toHaveBeenCalledTimes(2);
    expect(order()).toBe('bac');
    move.mockResolvedValueOnce({ ...children[2]!, position: '1', etag: 'v2' });
    expect((await reorder('c', 'b')).ok).toBe(true);
    expect(order()).toBe('cba');
  });

  it('rejects stale targets, mismatched parents or lists and pending deletions', async () => {
    const { store, service, move, children, node, reorder } = setup();
    const snapshot = node();
    for (const change of [{ parent: 'another' }, { listId: 'elsewhere' }]) {
      const bad = { ...snapshot, subtasks: [{ ...children[0]!, ...change }, children[1]!] };
      expect((await service.reorderSubtask(bad, 'a', 'b')).ok).toBe(false);
    }
    expect((await reorder('a', 'a')).ok).toBe(true);
    expect((await reorder('a', 'missing')).ok).toBe(false);
    store.setPendingDelete('l', 'c', true);
    expect((await reorder('a', 'b')).ok).toBe(false);
    store.removeTask('l', 'c');
    expect((await service.reorderSubtask(snapshot, 'c', 'b')).ok).toBe(false);
    expect(move).not.toHaveBeenCalled();
  });

  it('never restores a subtask removed in another tab during a move', async () => {
    const { store, move, reorder, order } = setup();
    move.mockImplementationOnce(async row => {
      store.removeTask(row.listId, row.id);
      return { ...row, position: '7' };
    });
    expect((await reorder('a', 'c')).ok).toBe(false);
    expect(order()).toBe('bc');
  });

  it('orders identical task IDs independently in different lists without blocking either list', async () => {
    const { store, service, move, children, reorder, order } = setup();
    const tree = [parent, ...children];
    store.replaceAll([], [...tree, ...tree.map(task => ({ ...task, listId: 'other' }))]);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    move.mockImplementation(async row => {
      if (row.listId === parent.listId) await pending;
      return { ...row, position: row.id === 'a' ? '7' : '1', etag: 'v2' };
    });
    const first = reorder('a', 'c');
    const other = () => store.getTaskTree(true)[1]!;
    expect(other().subtasks.map(row => row.id)).toEqual(['a', 'b', 'c']);
    expect(await service.reorderSubtask(other(), 'c', 'a')).toEqual({ ok: true });
    expect(order()).toBe('bca');
    finish();
    expect(await first).toEqual({ ok: true });
    expect(other().subtasks.map(row => row.id)).toEqual(['c', 'a', 'b']);
    expect(order()).toBe('bca');
  });

  it('fetches a missing ETag and rejects a drag based on a superseded order', async () => {
    const { store, service, repository, move, node, children, reorder, order } = setup();
    const stale = node();
    const first = children[0]!;
    store.upsertTask({ ...first, etag: undefined });
    const get = vi.spyOn(repository, 'getTask').mockResolvedValue(first);
    move.mockResolvedValue({ ...first, position: '7', etag: 'v2' });
    expect(await reorder('a', 'c')).toEqual({ ok: true });
    expect(get).toHaveBeenCalledOnce();
    expect(move).toHaveBeenCalledWith(first, 'c');
    expect((await service.reorderSubtask(stale, 'b', 'a')).ok).toBe(false);
    expect(move).toHaveBeenCalledOnce();
    expect(order()).toBe('bca');
  });

  it('waits for a move before completing the same child and uses its new version', async () => {
    const { service, repository, move, reorder, children, order, node } = setup();
    const moved = { ...children[0]!, position: '7', etag: 'v2' };
    move.mockResolvedValue(moved);
    const patch = vi.spyOn(repository, 'patchTask').mockResolvedValue({ ...moved, status: 'completed', etag: 'v3' });
    const moving = reorder('a', 'c');
    const checking = service.toggleComplete(children[0]!);
    expect(await moving).toEqual({ ok: true });
    expect(await checking).toEqual({ ok: true });
    expect(patch).toHaveBeenCalledWith('l', 'Home', 'a', expect.objectContaining({ status: 'completed' }), 'v2');
    expect(order()).toBe('bca');
    expect(node().subtasks[2]?.status).toBe('completed');
  });
});

describe('board subtask visibility', () => {
  it('shares a fold across tag columns and keeps boards, lists and parent IDs independent', () => {
    const folds = new SubtaskFolds();
    const first = vi.fn(), second = vi.fn(), other = vi.fn();
    const toggle = folds.bind(parent, false, first);
    folds.bind({ ...parent }, false, second);
    folds.bind({ ...parent, listId: 'other' }, false, other);
    folds.bind({ ...parent, id: 'other' }, false, other);
    toggle(false);
    expect(first).toHaveBeenLastCalledWith(false);
    expect(second).toHaveBeenLastCalledWith(false);
    expect(other.mock.calls).toEqual([[true], [true]]);
    folds.beginRender('', defaultBoardSettings().filters);
    folds.bind(parent, false, other);
    expect(other).toHaveBeenLastCalledWith(false);
    new SubtaskFolds().bind(parent, false, other);
    expect(other).toHaveBeenLastCalledWith(true);
  });

  it('temporarily reveals search matches and remembers manual overrides until the query changes', () => {
    const folds = new SubtaskFolds();
    const show = vi.fn();
    function render(query: string) {
      folds.beginRender(query, defaultBoardSettings().filters);
      return folds.bind(parent, !!query, show);
    }
    render('')(false);
    const hide = render('draft');
    expect(show).toHaveBeenLastCalledWith(true);
    hide(false);
    render('draft');
    expect(show).toHaveBeenLastCalledWith(false);
    render('updated');
    expect(show).toHaveBeenLastCalledWith(true);
    render('');
    expect(show).toHaveBeenLastCalledWith(false);
  });
});
