import type { TaskItem, TaskTreeNode } from '../shared/types';

/** Google position tokens use lexicographic order, independent of the UI locale. */
export function compareByPosition(a: TaskItem, b: TaskItem): number {
  if (a.position === b.position) return a.title.localeCompare(b.title);
  return a.position < b.position ? -1 : 1;
}

/**
 * Assembles a flat list of Google Tasks into top-level parent nodes with their subtasks.
 * Subtasks are never promoted to standalone top-level tasks.
 */
export function buildTaskTree(tasks: readonly TaskItem[]): TaskTreeNode[] {
  const subtasksByParent = new Map<string, TaskItem[]>();
  const parents: TaskItem[] = [];

  for (const task of tasks) {
    if (task.parent) {
      const key = `${task.listId}:${task.parent}`;
      const bucket = subtasksByParent.get(key);
      if (bucket) {
        bucket.push(task);
      } else {
        subtasksByParent.set(key, [task]);
      }
    } else {
      parents.push(task);
    }
  }

  return parents.map((parentTask) => {
    const key = `${parentTask.listId}:${parentTask.id}`;
    const subtasks = subtasksByParent.get(key) ?? [];
    subtasks.sort(compareByPosition);
    return {
      task: parentTask,
      subtasks,
    };
  });
}
