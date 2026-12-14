import { describe, expect, it } from 'vitest';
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

describe('TaskGroupingService', () => {
  const service = new TaskGroupingService();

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

  it('keeps requested empty columns and ranks by matching tasks only', () => {
    const tree = [
      makeNode('1', 'Only match', ['work', 'study']),
      makeNode('2', 'Other', ['alpha']),
      makeNode('3', 'Other', ['alpha']),
    ];
    const groups = service.groupByTags(tree.slice(0, 1), 'count_desc', tree);
    expect(groups.map(g => [g.tag, g.nodes.length])).toEqual([
      ['study', 1], ['work', 1], ['alpha', 0],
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

  it('supports descending alphabetical and task-count descending sorting', () => {
    const nodes: TaskTreeNode[] = [
      makeNode('1', 'T1', ['beta', 'alpha']),
      makeNode('2', 'T2', ['gamma', 'beta']),
      makeNode('3', 'T3', ['beta']),
    ];

    expect(service.groupByTags(nodes, 'desc').map((g) => g.tag)).toEqual([
      'gamma',
      'beta',
      'alpha',
    ]);
    expect(service.groupByTags(nodes, 'count_desc').map((g) => g.tag)).toEqual([
      'beta',
      'alpha',
      'gamma',
    ]);
  });
});
