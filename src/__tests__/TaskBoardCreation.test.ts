import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import type { BoardGrouping, BoardId } from '../domain/BoardDefinitions';
import { defaultBoardSettings } from '../domain/BoardView';
import type { TaskCreationContext } from '../domain/TaskCreation';
import { logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';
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

function renderBoard(
  id: BoardId, grouping: BoardGrouping, hideEmpty = true, query = '', showColumnActions = true,
  tags = ['Project'], order: string[] = [],
) {
  const buttons: EventTarget[] = [];
  const actions: EventTarget[] = [];
  const movable: string[] = [];
  const grips: EventTarget[] = [];
  const headings: { textContent: string; className: string }[] = [];
  const counts: number[] = [];
  function createElement() {
    const element = Object.assign(new EventTarget(), {
      className: '', classList: { add(name: string) { element.className += ' ' + name; } }, querySelector: () => null,
      querySelectorAll: () => [],
      append(...nodes: { className?: string }[]) {
        for (const node of nodes) {
          if (this.className === 'gtt-column-actions' && node instanceof EventTarget) actions.push(node);
          if (node?.className === 'gtt-create-task' && node instanceof EventTarget) buttons.push(node);
        }
      },
      appendChild(node: { textContent: string; className: string }) {
        if (node.className?.split(' ').includes('gtt-column-title')) headings.push(node);
        if (node.className === 'gtt-column-count') counts.push(Number(node.textContent));
      },
      replaceChildren() {},
      setAttribute(name: string, value: string) {
        if (name === 'data-gtt-tag-column') movable.push(value);
        if (name === 'data-gtt-column-grip' && this instanceof EventTarget) grips.push(this);
      },
    });
    return element;
  }
  vi.stubGlobal('document', { createElement, createElementNS: createElement, createDocumentFragment: createElement });
  const store = new TaskStore();
  const lists = [{ id: 'one', title: 'Work', isDefault: true }, { id: 'two', title: 'Work', isDefault: false }];
  const task = {
    id: 'a', listId: 'two', listTitle: 'Work', title: 'Test', notes: '', displayNotes: '',
    tags, status: 'needsAction' as const, position: '1', starred: true,
  };
  store.replaceAll(lists, [task, { ...task, id: 'b', tags: [] }]);
  const settings = { ...defaultBoardSettings(id), hideEmpty };
  const contexts: TaskCreationContext[] = [];
  const onColumnChange = vi.fn();
  const view = new TaskBoardView({
    store, taskService: {} as TaskService, onNotify: vi.fn(), onRefresh: vi.fn(), onEdit: vi.fn(),
    onColumnChange, onTagMove: vi.fn(),
    onCreate: (context, trigger) => {
      expect(trigger).toBe(buttons[contexts.length]);
      contexts.push(context);
    },
    board: {
      id, getSettings: () => settings,
      getQuery: () => query, getLists: () => lists, getTags: () => order,
      onApply: vi.fn(), onQueryChange: vi.fn(),
    },
  });
  view.setSettings({
    grouping, showListBadge: true, showListBadgeIcon: true, showTags: true,
    showColumnActions, showQuickDelete: true,
  });
  view.update();
  return { buttons, contexts, actions, movable, grips, headings, counts, onColumnChange, view, store, settings };
}

function clickCreateButtons(id: BoardId, grouping: BoardGrouping, hideEmpty = true, query = '') {
  const { buttons, contexts } = renderBoard(id, grouping, hideEmpty, query);
  buttons.forEach(button => button.dispatchEvent(new Event('click')));
  return contexts;
}

describe('task creation buttons', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('times populated and empty renders, counting one card per column without recording query or labels', () => {
    const secret = 'private-tag';
    const { view, store } = renderBoard('tags', 'tags', true, 'Test', true, [secret, 'other']);
    const events: LogEntry[] = [];
    const disconnect = logger.connect(entry => events.push(entry), 'content');
    let ms = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ms);
    const read = store.getTaskTree.bind(store);
    vi.spyOn(store, 'getTaskTree').mockImplementationOnce(hidden => {
      ms = 301;
      return read(hidden);
    });
    try {
      view.update();
      store.replaceAll([], []);
      view.update();
      const renders = events.filter(entry => entry.operation === 'board.render' && entry.stage === 'finish');
      expect(renders).toMatchObject([
        { board: 'tags', source: 'board', tasks: 2, columns: 2, durationMs: 301, level: 'WARN', slow: true },
        { board: 'tags', tasks: 0, columns: 0, durationMs: 0, level: 'DEBUG' },
      ]);
      expect(JSON.stringify(events)).not.toMatch(/private-tag|Test|Work/);
    } finally {
      clock.mockRestore();
      disconnect();
    }
  });

  it.each(['lists', 'starred'] as const)('uses list IDs on %s, including empty columns with duplicate titles', boardId => {
    expect(clickCreateButtons(boardId, 'lists', false)).toEqual([
      { boardId, listId: 'one' }, { boardId, listId: 'two' },
    ]);
  });

  it.each(['lists', 'starred'] as const)('restores a hidden column and its creation target on %s', id => {
    const { buttons, contexts, view, store, settings } = renderBoard(id, 'lists', true, 'Project');
    store.setHiddenTags(new Set(['Project']));
    store.setSidebarListVisibility([{ domListId: 'two', title: 'Work', visible: false }]);
    for (const showHiddenTasks of [false, true, false]) {
      buttons.length = contexts.length = 0;
      settings.showHiddenTasks = showHiddenTasks;
      view.update();
      expect(buttons).toHaveLength(1);
      buttons[0]!.dispatchEvent(new Event('click'));
      expect(contexts).toEqual([showHiddenTasks ? { boardId: id, listId: 'two' } : { boardId: id }]);
    }
    expect(store.getVisibleLists().map(list => list.id)).toEqual(['one']);
  });

  it('distinguishes hidden lists, mixed lists and lists revealed by matching hidden tasks', () => {
    const { headings, view, settings, store } = renderBoard('lists', 'lists', true, 'Project');
    const muted = () => {
      headings.length = 0;
      view.update();
      return headings.map(heading => heading.className.includes('gtt-hidden-title'));
    };
    store.setHiddenTags(new Set(['Project']));
    expect(muted()).toEqual([]);
    settings.showHiddenTasks = true;
    expect(muted()).toEqual([true]);
    settings.hideEmpty = false;
    expect(muted()).toEqual([false, false]);
    store.setSidebarListVisibility([{ domListId: 'one', title: 'Work', visible: false }]);
    expect(muted()).toEqual([true, false]);
    store.setSidebarListVisibility(null);
    expect(muted()).toEqual([false, false]);
  });

  it('keeps checked tags from hidden lists as empty columns unless empty columns are hidden', () => {
    const order = ['Visible', 'Project', 'Unchecked'];
    const { headings, counts, view, settings, store } = renderBoard('tags', 'tags', true, '', true, ['Project'], order);
    const { lists, tasks } = store.getSnapshot();
    const project = tasks[0]!;
    store.replaceAll(lists, [
      project,
      { ...project, id: 'b', listId: 'one', tags: ['Visible'] },
      { ...project, id: 'c', listId: 'one', tags: ['Unchecked'] },
    ]);
    store.setSidebarListVisibility([{ domListId: 'two', title: 'Work', visible: false }]);
    store.setHiddenTags(new Set(['Unchecked']));

    const columns = (hideEmpty: boolean, showHiddenTasks: boolean) => {
      headings.length = counts.length = 0;
      settings.hideEmpty = hideEmpty;
      settings.showHiddenTasks = showHiddenTasks;
      view.update();
      return headings.map((heading, i) => ({
        tag: heading.textContent, count: counts[i], muted: heading.className.includes('gtt-hidden-title'),
      }));
    };
    const visible = { tag: 'Visible', count: 1, muted: false };
    const unchecked = { tag: 'Unchecked', count: 1, muted: true };
    expect(columns(true, false)).toEqual([visible]);
    expect(columns(false, false)).toEqual([visible, { tag: 'Project', count: 0, muted: false }]);
    expect(columns(false, true)).toEqual([visible, { tag: 'Project', count: 1, muted: false }, unchecked]);
    expect(columns(true, true)).toEqual([visible, { tag: 'Project', count: 1, muted: true }, unchecked]);
  });

  it('passes the actual tag and leaves the untagged Starred column empty', () => {
    expect(clickCreateButtons('tags', 'tags')).toEqual([{ boardId: 'tags', tag: 'Project' }]);
    expect(clickCreateButtons('starred', 'tags')).toEqual([
      { boardId: 'starred', tag: 'Project' }, { boardId: 'starred' },
    ]);
  });

  it.each(['tags', 'starred'] as const)('uses the sidebar order for create targets on %s', id => {
    const { buttons, contexts } = renderBoard(id, 'tags', true, '', true,
      ['a', 'b', 'c'], ['c', 'b', 'hidden', 'a']);
    buttons.forEach(button => button.dispatchEvent(new Event('click')));
    const tags = contexts.map(context => context.tag);
    expect(tags).toEqual(id === 'tags' ? ['c', 'b', 'a'] : ['c', 'b', 'a', undefined]);
  });

  it.each(['starred', 'search'] as const)('uses board defaults on single-column %s', boardId => {
    expect(clickCreateButtons(boardId, 'single')).toEqual([{ boardId }]);
  });

  it('retains one button without a tag when a search hides all columns', () => {
    expect(clickCreateButtons('tags', 'tags', true, 'no match')).toEqual([{ boardId: 'tags' }]);
  });
});

describe('board column actions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['lists', 'starred'] as const)('protects only the system list on %s', id => {
    const { actions, onColumnChange } = renderBoard(id, 'lists', false);
    expect(actions).toHaveLength(3);
    actions[2]!.dispatchEvent(new Event('click'));
    expect(onColumnChange).toHaveBeenCalledExactlyOnceWith(
      { kind: 'list', title: 'Work', id: 'two', isDefault: false }, null,
    );
  });

  it('offers tag actions on grouped Starred only on named tags', () => {
    const { actions, onColumnChange } = renderBoard('starred', 'tags');
    expect(actions).toHaveLength(2);
    actions[1]!.dispatchEvent(new Event('click'));
    expect(onColumnChange).toHaveBeenCalledExactlyOnceWith({ kind: 'tag', title: 'Project' }, null);
  });

  it.each(['tags', 'starred'] as const)('offers grips on visible tag columns only on %s, independently of edit actions', id => {
    const { movable, grips, actions } = renderBoard(id, 'tags', true, '', false,
      ['alpha', 'beta'], ['beta', 'hidden', 'alpha']);
    expect(movable).toEqual(['beta', 'alpha']);
    expect(grips).toHaveLength(2);
    expect(actions).toHaveLength(0);
  });

  it('keeps list columns, single columns and a lone tag next to Untagged fixed', () => {
    expect(renderBoard('lists', 'lists', false).grips).toEqual([]);
    expect(renderBoard('starred', 'lists', false).grips).toEqual([]);
    expect(renderBoard('starred', 'single').grips).toEqual([]);
    expect(renderBoard('tags', 'tags').grips).toEqual([]);
    expect(renderBoard('starred', 'tags').grips).toEqual([]);
  });

  it('omits disabled and synthetic column controls', () => {
    expect(renderBoard('tags', 'tags', true, '', false).actions).toEqual([]);
    expect(renderBoard('starred', 'single').actions).toEqual([]);
    expect(renderBoard('search', 'single').actions).toEqual([]);
  });
});
