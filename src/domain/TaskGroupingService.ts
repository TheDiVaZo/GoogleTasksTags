import type { TagColumnGroup, TaskTreeNode } from '../shared/types';

export class TaskGroupingService {
  /**
   * Groups parent tasks by their unique tags.
   * - One unique tag = one column (preserving first-seen order).
   * - Tasks with multiple tags appear in each matching column.
   * - A task never appears more than once in the same column.
   * - Tasks without tags are omitted.
   * - Subtask tags are ignored (only parent task.tags are considered).
   */
  groupByTags(nodes: readonly TaskTreeNode[]): TagColumnGroup[] {
    const columns = new Map<string, { nodes: TaskTreeNode[]; seenTaskKeys: Set<string> }>();

    for (const node of nodes) {
      const { task } = node;
      if (task.parent || task.tags.length === 0) {
        continue;
      }

      const taskKey = `${task.listId}:${task.id}`;
      for (const tag of task.tags) {
        let column = columns.get(tag);
        if (!column) {
          column = { nodes: [], seenTaskKeys: new Set<string>() };
          columns.set(tag, column);
        }

        if (!column.seenTaskKeys.has(taskKey)) {
          column.seenTaskKeys.add(taskKey);
          column.nodes.push(node);
        }
      }
    }

    return Array.from(columns.entries()).map(([tag, bucket]) => ({
      tag,
      nodes: bucket.nodes,
    }));
  }
}
