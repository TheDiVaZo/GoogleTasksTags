import { describe, expect, it } from 'vitest';
import { compileBoardView, defaultBoardSettings } from '../domain/BoardView';
import { NativeBoardTasks, type NativeRow } from '../integration/NativeBoardTasks';
import type { TaskItem } from '../shared/types';

function row(id: string, fields: Partial<NativeRow> = {}): NativeRow {
  return {
    element: {} as HTMLElement, id, title: id, notes: '', tags: [], editing: false,
    hidden: false, completed: false, ...fields,
  };
}

const list = { id: btoa('list'), title: 'Work' };

function task(id: string, fields: Partial<TaskItem> = {}): TaskItem {
  return {
    id: btoa(id), listId: list.id, listTitle: list.title, position: '1',
    title: 'Stored', notes: '', displayNotes: '', tags: [],
    starred: false, status: 'needsAction', ...fields,
  };
}

describe('native board projection', () => {
  it('joins encoded list and task IDs while retaining live text and status', () => {
    const index = new NativeBoardTasks();
    const parent = task('parent', { due: '2026-01-01', starred: true });
    index.update({ tasks: [parent], lists: [list], lastSyncedAt: 1 });
    expect(index.list('list', 'Work')).toEqual(list);
    expect(index.list('~default', 'Work')).toEqual(list);
    const live = row('parent', {
      title: 'Edited', notes: 'Text\n:tags:Work', tags: ['Work'], starred: false, completed: true,
    });
    const [card] = index.cards([live], list);
    expect(card?.node.task).toMatchObject({
      id: parent.id, title: 'Edited', displayNotes: 'Text', due: parent.due,
      tags: ['Work'], starred: false, status: 'completed',
    });
    expect(parent.title).toBe('Stored');
    expect(parent.starred).toBe(true);
  });

  it('keeps child search matches and does not double-count mounted subtasks', () => {
    const index = new NativeBoardTasks();
    const parent = task('opaque', { webViewLink: 'https://tasks.google.com/task/dom-parent?hl=en' });
    const child = task('child', { parent: parent.id });
    const unmounted = task('other', { parent: parent.id, notes: 'Hidden note' });
    index.update({ tasks: [parent, child, unmounted], lists: [list], lastSyncedAt: 1 });
    const edit = row('child', { parentId: 'dom-parent', notes: 'Fresh note' });
    const cards = index.cards([row('dom-parent'), edit], list);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.children).toEqual([edit]);
    expect(card.node.subtasks.map(item => item.notes)).toEqual(['Fresh note', 'Hidden note']);
    for (const term of ['Hidden', 'fresh']) {
      expect(compileBoardView(defaultBoardSettings(), term).matches(card.node)).toBe(true);
    }
  });

  it('works before authentication and drops old snapshot data on teardown', () => {
    const index = new NativeBoardTasks();
    const live = [row('item'), row('sub', { parentId: 'item' })];
    const native = index.list('raw-list', 'Inbox');
    expect(index.cards(live, native)[0]?.node.subtasks).toHaveLength(1);
    index.update({ tasks: [task('item', { due: '2026-04-02' })], lists: [list], lastSyncedAt: 1 });
    expect(index.cards(live, list)[0]?.node.task.due).toBe('2026-04-02');
    index.update();
    expect(index.cards(live, native)[0]?.node.task.due).toBeUndefined();
  });
});
