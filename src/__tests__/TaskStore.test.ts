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

  it('filters tasks by sidebar list visibility including ~default title mapping and toggles live', () => {
    const store = new TaskStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.replaceAll(
      [
        { id: 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA6MDow', title: 'Остальное' },
        { id: 'GA9FzB9UahYRgZdx', title: 'Универ' },
        { id: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок' },
      ],
      [
        makeTask({
          id: 't-default',
          listId: 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA6MDow',
          listTitle: 'Остальное',
          title: 'Default task',
          tags: ['home'],
        }),
        makeTask({
          id: 't-uni',
          listId: 'GA9FzB9UahYRgZdx',
          listTitle: 'Универ',
          title: 'University task',
          tags: ['study'],
        }),
        makeTask({
          id: 't-hidden',
          listId: 'Tjv4JINZWeUAYZOh',
          listTitle: 'Привести себя в порядок',
          title: 'Hidden list task',
          tags: ['health'],
        }),
      ],
    );

    // Hide "Привести себя в порядок" and default list ("~default" -> "Остальное")
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);

    expect(store.getTaskTree().map((n) => n.task.id)).toEqual(['t-uni']);
    expect(listener).toHaveBeenCalledTimes(2);

    // Re-applying identical visibility must not trigger redundant re-renders
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(listener).toHaveBeenCalledTimes(2);

    // Re-enable "~default" list -> its tasks immediately reappear
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: true },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual(['t-default', 't-uni']);
    expect(listener).toHaveBeenCalledTimes(3);

    // Unchecking all lists hides all tasks
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: false },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(store.getTaskTree()).toEqual([]);
  });

  it('hides multi-tag tasks and their subtasks when any of their tags is disabled, combined with list visibility', () => {
    const store = new TaskStore();
    store.replaceAll(
      [
        { id: 'list-1', title: 'Work' },
        { id: 'list-2', title: 'Personal' },
      ],
      [
        makeTask({
          id: 't-multi',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Multi-tag task',
          tags: ['alpha', 'beta'],
        }),
        makeTask({
          id: 's-multi',
          listId: 'list-1',
          listTitle: 'Work',
          parent: 't-multi',
          title: 'Subtask of multi',
        }),
        makeTask({
          id: 't-alpha-only',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Alpha only',
          tags: ['alpha'],
        }),
        makeTask({
          id: 't-untagged',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Untagged task',
          tags: [],
        }),
        makeTask({
          id: 't-personal-alpha',
          listId: 'list-2',
          listTitle: 'Personal',
          title: 'Personal alpha',
          tags: ['alpha'],
        }),
        makeTask({
          id: 't-completed-gamma',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Done gamma',
          tags: ['gamma'],
          status: 'completed',
        }),
      ],
    );

    // Check active tag counts (completed-only tag 'gamma' appears with 0)
    const counts = store.getAllTagCounts();
    expect(counts.get('alpha')).toBe(3);
    expect(counts.get('beta')).toBe(1);
    expect(counts.get('gamma')).toBe(0);

    // Disable 'beta' -> t-multi (which has alpha + beta) and its subtask must be hidden
    expect(store.toggleTagVisibility('beta')).toBe(false);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual([
      't-alpha-only',
      't-untagged',
      't-personal-alpha',
      't-completed-gamma',
    ]);

    // Also hide list-2 -> t-personal-alpha is hidden by list even though 'alpha' is enabled
    store.setSidebarListVisibility([
      { domListId: 'list-1', title: 'Work', visible: true },
      { domListId: 'list-2', title: 'Personal', visible: false },
    ]);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual([
      't-alpha-only',
      't-untagged',
      't-completed-gamma',
    ]);

    // Re-enable 'beta' -> t-multi reappears with its subtask, while list-2 remains hidden
    expect(store.toggleTagVisibility('beta')).toBe(true);
    const tree = store.getTaskTree();
    expect(tree.map((n) => n.task.id)).toEqual([
      't-multi',
      't-alpha-only',
      't-untagged',
      't-completed-gamma',
    ]);
    expect(tree[0]?.subtasks.map((s) => s.id)).toEqual(['s-multi']);
  });
});
