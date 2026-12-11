import { describe, expect, it, vi } from 'vitest';
import { TaskStore } from '../data/TaskStore';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import type { TaskItem } from '../shared/types';

function makeTask(overrides: Partial<TaskItem> & { id: string; title: string }): TaskItem {
  return {
    listId: 'list-1',
    listTitle: 'Default',
    notes: '',
    displayNotes: '',
    tags: [],
    status: 'needsAction',
    position: '0001',
    starred: false,
    ...overrides,
  };
}

describe('TaskStore', () => {
  it('synchronizes task deletion across all tag columns and removes its subtasks', () => {
    const store = new TaskStore();
    const grouping = new TaskGroupingService();
    const listener = vi.fn();
    store.subscribe(listener);

    store.replaceAll(
      [{ id: 'list-1', title: 'Default' }],
      [
        makeTask({ id: 't1', title: 'Shared Task', tags: ['work', 'priority-one'] }),
        makeTask({ id: 's1', title: 'Child Subtask', parent: 't1', position: '0001' }),
        makeTask({ id: 't2', title: 'Other Work Task', tags: ['work'] }),
      ],
    );

    expect(grouping.groupByTags(store.getTaskTree())).toHaveLength(2);

    store.removeTask('list-1', 't1');

    const remainingGroups = grouping.groupByTags(store.getTaskTree());
    expect(remainingGroups.map((g) => g.tag)).toEqual(['work']);
    expect(remainingGroups[0]?.nodes.map((n) => n.task.id)).toEqual(['t2']);
    expect(store.getSnapshot().tasks.map((t) => t.id)).toEqual(['t2']);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('builds task tree with sorted subtasks and never promotes subtasks to top-level', () => {
    const store = new TaskStore();
    store.replaceAll(
      [{ id: 'list-1', title: 'Default' }],
      [
        makeTask({ id: 'p1', title: 'Parent', position: '0001' }),
        makeTask({ id: 's2', title: 'Second', parent: 'p1', position: '0002' }),
        makeTask({ id: 's1', title: 'First', parent: 'p1', position: '0001' }),
        makeTask({ id: 'orphan', title: 'Orphan Subtask', parent: 'missing', position: '0001' }),
      ],
    );

    const tree = store.getTaskTree();
    expect(tree).toHaveLength(1);
    expect(tree[0]?.task.id).toBe('p1');
    expect(tree[0]?.subtasks.map((s) => s.id)).toEqual(['s1', 's2']);
  });
});
