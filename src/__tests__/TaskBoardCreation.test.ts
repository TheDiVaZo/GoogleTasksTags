import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import type { BoardGrouping, BoardId } from '../domain/BoardDefinitions';
import { defaultBoardSettings } from '../domain/BoardView';
import type { TaskCreationContext } from '../domain/TaskCreation';
import { TaskBoardView } from '../ui/TaskBoardView';

vi.mock('../ui/BoardToolbar', () => ({
  BoardToolbar: class {
    getElement() { return document.createElement('div'); }
    update() {}
    close() {}
    dispose() {}
  },
}));
vi.mock('../ui/TaskCard', () => ({
  TaskCard: class { render() { return document.createElement('article'); } },
}));
vi.mock('../ui/tagColors', () => ({ bindTagColor() {} }));

function clickCreateButtons(id: BoardId, grouping: BoardGrouping, hideEmpty = true, query = '') {
  const buttons: EventTarget[] = [];
  function createElement() {
    return Object.assign(new EventTarget(), {
      className: '',
      append(...nodes: { className?: string }[]) {
        for (const node of nodes) {
          if (node?.className === 'gtt-create-task' && node instanceof EventTarget) buttons.push(node);
        }
      },
      appendChild() {}, replaceChildren() {}, setAttribute() {},
    });
  }
  vi.stubGlobal('document', { createElement, createElementNS: createElement, createDocumentFragment: createElement });
  const store = new TaskStore();
  const lists = [{ id: 'one', title: 'Work' }, { id: 'two', title: 'Work' }];
  const task = {
    id: 'a', listId: 'two', listTitle: 'Work', title: 'Test', notes: '', displayNotes: '',
    tags: ['Project'], status: 'needsAction' as const, position: '1', starred: true,
  };
  store.replaceAll(lists, [task, { ...task, id: 'b', tags: [] }]);
  const contexts: TaskCreationContext[] = [];
  const view = new TaskBoardView({
    store, taskService: {} as TaskService, onNotify: vi.fn(), onRefresh: vi.fn(), onEdit: vi.fn(),
    onCreate: (context, trigger) => {
      expect(trigger).toBe(buttons[contexts.length]);
      contexts.push(context);
    },
    board: {
      id, getSettings: () => ({ ...defaultBoardSettings(), hideEmpty }),
      getQuery: () => query, getLists: () => lists, getTags: () => [],
      onApply: vi.fn(), onQueryChange: vi.fn(),
    },
  });
  view.setSettings({ grouping, showListBadge: true, showListBadgeIcon: true, showTags: true });
  view.update();
  buttons.forEach(button => button.dispatchEvent(new Event('click')));
  return contexts;
}

describe('task creation buttons', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['lists', 'starred'] as const)('uses list IDs on %s, including empty columns with duplicate titles', boardId => {
    expect(clickCreateButtons(boardId, 'lists', false)).toEqual([
      { boardId, listId: 'one' }, { boardId, listId: 'two' },
    ]);
  });

  it('passes the actual tag and leaves the untagged Starred column empty', () => {
    expect(clickCreateButtons('tags', 'tags')).toEqual([{ boardId: 'tags', tag: 'Project' }]);
    expect(clickCreateButtons('starred', 'tags')).toEqual([
      { boardId: 'starred', tag: 'Project' }, { boardId: 'starred' },
    ]);
  });

  it.each(['starred', 'search'] as const)('uses board defaults on single-column %s', boardId => {
    expect(clickCreateButtons(boardId, 'single')).toEqual([{ boardId }]);
  });

  it('retains one button without a tag when a search hides all columns', () => {
    expect(clickCreateButtons('tags', 'tags', true, 'no match')).toEqual([{ boardId: 'tags' }]);
  });
});
