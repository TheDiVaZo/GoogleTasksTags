import { BOARDS } from '../domain/BoardDefinitions';
import { describe, expect, it } from 'vitest';
import { TaskStore } from '../data/TaskStore';
import { applyBoardView, defaultBoardSettings } from '../domain/BoardView';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import type { TaskItem, TaskTreeNode } from '../shared/types';

function makeNode(
  id: string,
  title: string,
  tags: string[],
  subtasks: TaskItem[] = [],
): TaskTreeNode {
  return {
    task: {
      id,
      listId: 'list-1',
      listTitle: 'Tasks',
      title,
      notes: '',
      displayNotes: '',
      tags,
      status: 'needsAction',
      position: '0001',
      starred: false,
    },
    subtasks,
  };
}

function emptyColumns(tree: TaskTreeNode[], hiddenTags: string[] = [], showHiddenTasks = false) {
  return { tasks: tree.map(node => node.task), hiddenTags: new Set(hiddenTags), showHiddenTasks };
}

describe('TaskGroupingService', () => {
  const service = new TaskGroupingService();

  it('includes manual tags only when empty columns and sidebar visibility allow them', () => {
    const used = makeNode('1', 'Task', ['used']);
    const tagOrder = ['unused', 'used', 'stale'];
    const manualTags = new Set(['unused', 'hidden', 'used']);
    const group = (showHiddenTasks: boolean) => service.groupByTags([used], {
      tagOrder, emptyColumns: { ...emptyColumns([used], ['hidden'], showHiddenTasks), manualTags },
    });
    expect(group(false)).toEqual([{ tag: 'unused', nodes: [] }, { tag: 'used', nodes: [used] }]);
    expect(group(true).at(-1)).toEqual({ tag: 'hidden', nodes: [], hiddenBySidebar: true });
    expect(service.groupByTags([used], { tagOrder })).toEqual([{ tag: 'used', nodes: [used] }]);
  });

  it('marks a column only when showing hidden tasks reveals the column itself', () => {
    const hidden = { ...makeNode('1', 'Hidden', ['private', 'shared']), hiddenBySidebar: true };
    const visible = makeNode('2', 'Visible', ['shared']);
    const untagged = { ...makeNode('3', 'Hidden list', []), hiddenBySidebar: true };
    const tree = [hidden, visible, untagged];
    const revealed = (matches: TaskTreeNode[], keepEmpty = false) =>
      service.groupByTags(matches, {
        includeUntagged: true,
        emptyColumns: keepEmpty ? emptyColumns(tree, ['private'], true) : undefined,
      })
        .filter(group => group.hiddenBySidebar).map(group => group.tag);
    expect(revealed(tree)).toEqual(['private', null]);
    expect(revealed([visible, hidden])).toEqual(['private']);
    expect(revealed([hidden])).toEqual(['private', 'shared']);
    expect(revealed([hidden], true)).toEqual(['private']);
    expect(revealed([], true)).toEqual(['private']);
  });

  it('keeps checked tags on a hidden multi-tag task without adding its cards or subtask tags', () => {
    const mixed = makeNode('1', 'Hidden', ['private', 'shared']);
    const child = makeNode('2', 'Subtask', ['child']);
    child.task.parent = mixed.task.id;
    const groups = service.groupByTags([], { emptyColumns: emptyColumns([mixed, child], ['private']) });
    expect(groups).toEqual([{ tag: 'shared', nodes: [] }]);
  });

  it('projects the sidebar order onto visible and empty columns without sorting the tasks inside', () => {
    const first = makeNode('1', 'Zeta', ['work', 'home']);
    const second = makeNode('2', 'Alpha', ['work']);
    const empty = makeNode('3', 'Filtered out', ['study']);
    const original = [first, second, empty];
    const order = ['work', 'hidden', 'study', 'home'];
    const groups = service.groupByTags([first, second], { emptyColumns: emptyColumns(original), tagOrder: order });
    expect(groups).toEqual([
      { tag: 'work', nodes: [first, second] },
      { tag: 'study', nodes: [] },
      { tag: 'home', nodes: [first] },
    ]);
    expect(first.task.tags).toEqual(['work', 'home']);
    expect(service.groupByTags([first], { tagOrder: order }).map(group => group.tag)).toEqual(['work', 'home']);
  });

  it('keeps untagged cards in a separate Starred column, even with a tag of the same name', () => {
    const untagged = makeNode('1', 'No tags', []);
    const tagged = makeNode('2', 'Two tags', ['Untagged', 'Work']);
    const other = makeNode('3', 'Also untagged', []);
    const nodes = [untagged, tagged, other, untagged];
    const groups = service.groupByTags(nodes, { includeUntagged: true });
    expect(groups).toEqual([
      { tag: 'Untagged', nodes: [tagged] },
      { tag: 'Work', nodes: [tagged] },
      { tag: null, nodes: [untagged, other] },
    ]);
    expect(service.groupByTags([tagged], { emptyColumns: emptyColumns(nodes), includeUntagged: true }).at(-1))
      .toEqual({ tag: null, nodes: [] });
    expect(service.groupByTags(nodes)).toHaveLength(2);
  });

  it('groups once by list ID in sidebar order, preserving untagged tasks and subtasks', () => {
    const lists = [{ id: 'list-2', title: 'Tasks' }, { id: 'list-1', title: 'Tasks' }];
    const subtask = makeNode('child', 'One step', []);
    subtask.task.parent = '1';
    const untagged = makeNode('1', 'Parent', [], [subtask.task]);
    const tagged = makeNode('2', 'Two tags', ['work', 'home']);
    tagged.task.listId = 'list-2';
    const groups = service.groupByLists([untagged, subtask, tagged], lists);
    expect(groups).toEqual([
      { list: lists[0], nodes: [tagged] },
      { list: lists[1], nodes: [untagged] },
    ]);
  });

  it('includes empty and filtered lists on request, excluding unchecked lists', () => {
    const lists = [{ id: 'empty', title: 'Empty' }, { id: 'list-1', title: 'Tasks' }];
    const hidden = makeNode('h', 'Hidden', []);
    hidden.task.listId = 'hidden';
    expect(service.groupByLists([hidden], lists, true)).toEqual([]);
    expect(service.groupByLists([hidden], lists, false)).toEqual([
      { list: lists[0], nodes: [] },
      { list: lists[1], nodes: [] },
    ]);
  });

  it('keeps search, visibility and sort rules after a task moves between lists', () => {
    const store = new TaskStore();
    const destination = { id: 'list-2', title: 'Other' };
    const completed = makeNode('x', 'Zeta', []);
    completed.task.status = 'completed';
    const tasks = [
      makeNode('a', 'Alpha', []),
      makeNode('b', 'Beta', ['work']),
      makeNode('g', 'Gamma', ['hidden']),
      makeNode('d', 'Delta', ['later']),
      makeNode('e', 'Echo', []),
      completed,
    ].map(node => node.task);
    store.replaceAll([{ id: 'list-1', title: 'Tasks' }, destination], tasks);
    store.setHiddenTags(new Set(['hidden']));
    const settings = defaultBoardSettings();
    settings.filters.children.push({ field: 'tags', operator: 'any', value: ['later'], negated: true });
    settings.sorting.push({ field: 'title', direction: 'desc' });
    const columns = () => {
      const matches = applyBoardView(store.getTaskTree(), settings, BOARDS.lists.systemFilters('a'));
      return service.groupByLists(matches.map(m => m.node), store.getVisibleLists())
        .map(group => [group.list.id, group.nodes.map(n => n.task.id)]);
    };
    expect(columns()).toEqual([['list-1', ['x', 'b', 'a']]]);
    store.moveTaskLocal('list-1', 'b', destination);
    expect(columns()).toEqual([['list-1', ['x', 'a']], ['list-2', ['b']]]);
  });

  it('groups tasks and sorts tag columns lexicographically regardless of input order', () => {
    const nodes: TaskTreeNode[] = [
      makeNode('1', 'Реализовать авторизацию', ['priority-one', 'work']),
      makeNode('2', 'Изучить Kotlin Coroutines', ['education']),
      makeNode('3', 'Исправить ошибку сервера', ['priority-one', 'work']),
      makeNode('4', 'Прочитать книгу', ['education', 'personal']),
      makeNode('5', 'Купить продукты', ['personal']),
      makeNode('6', 'Задача без тегов', []),
    ];

    const groups = service.groupByTags(nodes);

    expect(groups.map((g) => g.tag)).toEqual(['education', 'personal', 'priority-one', 'work']);
    expect(groups[0]?.nodes.map((n) => n.task.title)).toEqual([
      'Изучить Kotlin Coroutines',
      'Прочитать книгу',
    ]);
    expect(groups[1]?.nodes.map((n) => n.task.title)).toEqual([
      'Прочитать книгу',
      'Купить продукты',
    ]);
    expect(groups[2]?.nodes.map((n) => n.task.title)).toEqual([
      'Реализовать авторизацию',
      'Исправить ошибку сервера',
    ]);
    expect(groups[3]?.nodes.map((n) => n.task.title)).toEqual([
      'Реализовать авторизацию',
      'Исправить ошибку сервера',
    ]);

    // Reversed input order must yield identical column ordering
    const reversedGroups = service.groupByTags([...nodes].reverse());
    expect(reversedGroups.map((g) => g.tag)).toEqual([
      'education',
      'personal',
      'priority-one',
      'work',
    ]);
  });

  it('ignores duplicate tags on the same task and never duplicates a task within a column', () => {
    const nodes: TaskTreeNode[] = [makeNode('1', 'Task', ['work', 'work'])];
    const groups = service.groupByTags(nodes);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.nodes).toHaveLength(1);
  });

  it('keeps empty tag columns in alphabetical order and counts only matches', () => {
    const tree = [
      makeNode('1', 'Only match', ['work', 'study']),
      makeNode('2', 'Other', ['alpha']),
      makeNode('3', 'Other', ['alpha']),
    ];
    const groups = service.groupByTags(tree.slice(0, 1), { emptyColumns: emptyColumns(tree) });
    expect(groups.map(g => [g.tag, g.nodes.length])).toEqual([
      ['alpha', 0], ['study', 1], ['work', 1],
    ]);
  });

  it('ignores tags present only on subtasks', () => {
    const subtaskWithTag: TaskItem = {
      id: 'sub-1',
      listId: 'list-1',
      listTitle: 'Tasks',
      title: 'Subtask',
      notes: ':tags:should_be_ignored',
      displayNotes: ':tags:should_be_ignored',
      tags: [],
      status: 'needsAction',
      parent: 'parent-1',
      position: '0001',
      starred: false,
    };
    const nodes: TaskTreeNode[] = [makeNode('parent-1', 'Parent without tags', [], [subtaskWithTag])];

    expect(service.groupByTags(nodes)).toEqual([]);
  });
});
