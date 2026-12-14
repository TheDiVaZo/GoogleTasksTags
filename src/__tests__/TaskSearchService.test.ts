import { describe, expect, it } from 'vitest';
import { TaskSearchService } from '../domain/TaskSearchService';
import type { TaskItem, TaskTreeNode } from '../shared/types';

function makeTask(overrides: Partial<TaskItem> & { id: string; title: string }): TaskItem {
  const notes = overrides.notes ?? '';
  return {
    listId: 'list-1',
    listTitle: 'Мои задачи',
    notes,
    displayNotes: overrides.displayNotes ?? notes,
    tags: overrides.tags ?? [],
    status: 'needsAction',
    position: '0001',
    starred: false,
    ...overrides,
  };
}

describe('TaskSearchService', () => {
  const service = new TaskSearchService();

  const sampleTree: TaskTreeNode[] = [
    {
      task: makeTask({
        id: 't1',
        title: 'Разработать расширение',
        displayNotes: 'Интеграция с Google Tasks',
        tags: ['priority-one', 'type-main_work'],
      }),
      subtasks: [
        makeTask({ id: 's1', parent: 't1', title: 'Создать проект', position: '0001' }),
        makeTask({
          id: 's2',
          parent: 't1',
          title: 'Реализовать авторизацию',
          notes: 'OAuth2 и :tags:subtask_marker',
          position: '0002',
        }),
        makeTask({
          id: 's3',
          parent: 't1',
          title: 'Написать тесты авторизации',
          position: '0003',
        }),
      ],
    },
    {
      task: makeTask({
        id: 't2',
        title: 'Купить продукты',
        displayNotes: 'Молоко и хлеб',
        tags: ['personal'],
      }),
      subtasks: [],
    },
  ];

  it('returns all tasks when query is empty or whitespace', () => {
    expect(service.search(sampleTree, '')).toHaveLength(2);
    expect(service.search(sampleTree, '   ')).toHaveLength(2);
  });

  it('matches case-insensitively in title, description, and tags', () => {
    expect(service.search(sampleTree, 'ПРОДУКТЫ').map((r) => r.node.task.id)).toEqual(['t2']);
    expect(service.search(sampleTree, 'молоко').map((r) => r.node.task.id)).toEqual(['t2']);
    expect(service.search(sampleTree, 'MAIN_WORK').map((r) => r.node.task.id)).toEqual(['t1']);
  });

  it('returns full parent with all subtasks once when multiple subtasks match', () => {
    const results = service.search(sampleTree, 'авторизац');
    expect(results).toHaveLength(1);
    expect(results[0]?.node.task.id).toBe('t1');
    expect(results[0]?.node.subtasks).toHaveLength(3);
    expect(results[0]?.matchedInSubtask).toBe(true);
  });

  it('searches :tags:... inside subtask description as plain text', () => {
    const results = service.search(sampleTree, ':tags:subtask_marker');
    expect(results).toHaveLength(1);
    expect(results[0]?.node.task.id).toBe('t1');
    expect(results[0]?.matchedInSubtask).toBe(true);
  });

  it('computes all non-overlapping highlight ranges case-insensitively', () => {
    const ranges = service.findMatchRanges('Тест тест ТЕСТ', 'тест');
    expect(ranges).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
      { start: 10, end: 14 },
    ]);
  });

  it('returns source text offsets when lowercase characters expand', () => {
    expect(service.findMatchRanges('İtest', 'TEST')).toEqual([{ start: 1, end: 5 }]);
    expect(service.findMatchRanges('İtest', 'İ')).toEqual([{ start: 0, end: 1 }]);
  });
});
