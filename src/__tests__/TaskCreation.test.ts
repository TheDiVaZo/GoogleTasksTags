import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskStore } from '../data/TaskStore';
import { createTaskDraft } from '../domain/TaskCreation';
import { copyDraft, editorChanged, newSubtask, taskNotes } from '../domain/TaskEditorDraft';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';

const lists = [{ id: 'work', title: 'Work' }, { id: 'other', title: 'Work' }];
const visible = [lists[1]!];

describe('creation defaults', () => {
  it('combines the board star, column tag and configured list, including a hidden list', () => {
    const task = createTaskDraft({ boardId: 'starred', tag: 'Вуз' }, lists, visible, 'work')!;
    expect(task).toMatchObject({
      title: '', description: '', status: 'needsAction', due: '', original: null,
      listId: 'work', starred: true, tags: ['Вуз'], isSubtask: false,
    });
    expect(taskNotes(task)).toBe(':tags:Вуз');
    const initial = copyDraft(task);
    expect(editorChanged({ task, subtasks: [] }, initial)).toBe(false);
    expect(editorChanged({ task, subtasks: [newSubtask('work')] }, initial)).toBe(true);
    task.starred = false;
    task.tags.pop();
    expect(editorChanged({ task, subtasks: [] }, initial)).toBe(true);
    expect(createTaskDraft({ boardId: 'starred' }, lists, visible, 'work')).toMatchObject({ starred: true, tags: [] });
  });

  it.each(['lists', 'starred'] as const)('uses exact column IDs in %s, even with duplicate list titles', boardId => {
    const draft = createTaskDraft({ boardId, listId: 'other' }, lists, visible, 'work');
    expect(draft).toMatchObject({ listId: 'other', tags: [], starred: boardId === 'starred' });
  });

  it('uses the first visible list, falling back to any available list and never a stale ID', () => {
    expect(createTaskDraft({ boardId: 'tags', tag: 'Work' }, lists, visible, 'removed'))
      .toMatchObject({ listId: 'other', tags: ['Work'], starred: false });
    expect(createTaskDraft({ boardId: 'search' }, lists, visible, '')?.listId).toBe('other');
    expect(createTaskDraft({ boardId: 'search' }, lists, [], '')?.listId).toBe('work');
    expect(createTaskDraft({ boardId: 'search' }, [], [], 'stale')).toBeNull();
  });

  it('inserts first within the chosen list without duplicating a task that a refresh already loaded', () => {
    const store = new TaskStore();
    const other = { ...item, id: 'first', listId: 'other' };
    const older = { ...item, id: 'older' };
    store.replaceAll(lists, [other, older, item]);
    store.insertTaskFirst(item);
    expect(store.getSnapshot().tasks).toEqual([other, item, older]);
  });
});

const item: TaskItem = {
  id: btoa('queued-task').replace(/=+$/, ''), listId: 'work', listTitle: 'Work',
  title: 'Same title', notes: '', displayNotes: '', tags: [], position: '1', status: 'needsAction', starred: true,
  webViewLink: 'https://tasks.google.com/task/link-id?hl=en',
};

function nativeCard(taskId: string, starred = false) {
  const click = vi.fn();
  const button = {
    click, matches: () => false, closest: () => null,
    getAttribute: (key: string) => key === 'aria-label' ? 'Star' : key === 'aria-pressed' ? String(starred) : null,
  };
  const card = { dataset: { taskId }, querySelectorAll: () => [button] } as unknown as HTMLElement;
  return { click, card };
}

describe('deferred stars', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the optimistic star across refreshes, then clicks once when the exact button appears', () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const dom = new DomBridge();
    const { click, card } = nativeCard('queued-task');
    const unrelated = nativeCard('another-id');
    dom.queueCreatedStar(item);
    expect(dom.collectStarredTaskIds().has(item.id)).toBe(true);
    expect(dom.syncNativeStar(unrelated.card)).toBe(false);
    expect(unrelated.click).not.toHaveBeenCalled();
    const checkbox = {
      closest: () => null, click: vi.fn(),
      getAttribute: (key: string) => key === 'jsname' ? 'vR0ALe' : 'Complete Star project',
    };
    const loading = { dataset: card.dataset, querySelectorAll: () => [checkbox] } as unknown as HTMLElement;
    expect(dom.syncNativeStar(loading)).toBe(true);
    expect(checkbox.click).not.toHaveBeenCalled();
    expect(dom.editorStar(item)).toBe(true);
    expect(dom.syncNativeStar(card)).toBe(true);
    dom.syncNativeStar(card);
    expect(click).toHaveBeenCalledOnce();
    expect(dom.collectStarredTaskIds().size).toBe(0);
  });

  it('accepts a web link ID and leaves a star already set by Google untouched', () => {
    const dom = new DomBridge();
    dom.queueCreatedStar(item);
    const { card, click } = nativeCard('link-id', true);
    expect(dom.syncNativeStar(card)).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(dom.cancelPendingStar(item.id)).toBe(false);
  });

  it('cancels pending native actions before the next account can reuse a card or task title', async () => {
    const dom = new DomBridge();
    const { card, click } = nativeCard('queued-task');
    const ensureAllTasksVisible = vi.fn();
    vi.stubGlobal('window', { requestAnimationFrame: (fn: () => void) => queueMicrotask(fn) });
    const picker = dom.openNativeDateTimePicker(item.id, { fallbackTitle: item.title, ensureAllTasksVisible });
    dom.queueCreatedStar(item);
    dom.dispose();
    dom.queueCreatedStar(item);
    dom.syncNativeStar(card);
    expect(await picker).toMatchObject({ ok: false });
    expect(ensureAllTasksVisible).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('cancels on unstar or page exit without clicking a similarly named task', () => {
    const dom = new DomBridge();
    const { card, click } = nativeCard('queued-task');
    dom.queueCreatedStar(item);
    expect(dom.toggleStarInDom(item.id, item.title)).toEqual({ ok: true, nextValue: false });
    dom.syncNativeStar(card);
    dom.queueCreatedStar(item);
    expect(dom.setEditorStar(item, false)).toEqual({ ok: true, nextValue: false });
    dom.syncNativeStar(card);
    dom.queueCreatedStar(item);
    dom.clearPendingStars();
    dom.syncNativeStar(card);
    expect(click).not.toHaveBeenCalled();
  });
});
