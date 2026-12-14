import type { GoogleTaskList, TagColumnGroup, TaskTreeNode } from '../shared/types';

interface ListColumnGroup {
  list: GoogleTaskList;
  nodes: TaskTreeNode[];
}

function compareTagNames(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const byBase = a.localeCompare(b, undefined, { sensitivity: 'base' });
  return byBase !== 0 ? byBase : a.localeCompare(b);
}

export class TaskGroupingService {
  /** Visible lists define column order and include lists with no tasks at all. */
  groupByLists(
    nodes: readonly TaskTreeNode[],
    visibleLists: readonly GoogleTaskList[],
    hideEmpty = true,
  ): ListColumnGroup[] {
    const columns = new Map<string, ListColumnGroup>();
    for (const list of visibleLists) columns.set(list.id, { list, nodes: [] });

    for (const node of nodes) {
      if (!node.task.parent) columns.get(node.task.listId)?.nodes.push(node);
    }
    return Array.from(columns.values()).filter(group => !hideEmpty || group.nodes.length > 0);
  }

  /**
   * Groups parent tasks by their unique tags.
   * - One unique tag = one column, ordered alphabetically.
   * - Tasks with multiple tags appear in each matching column.
   * - A task never appears more than once in the same column.
   * - A board can opt into a separate last column for tasks without tags.
   * - Subtask tags are ignored (only parent task.tags are considered).
   */
  groupByTags(
    nodes: readonly TaskTreeNode[],
    includeEmptyFrom: readonly TaskTreeNode[] = [],
    includeUntagged = false,
  ): TagColumnGroup[] {
    const columns = new Map<string | null, { nodes: TaskTreeNode[]; seenTaskKeys: Set<string> }>();
    const keys = (tags: readonly string[]) => includeUntagged && !tags.length ? [null] : tags;
    // Only the sidebar-visible tree may contribute empty columns. Counts reflect matches.
    for (const { task } of includeEmptyFrom) {
      if (task.parent) continue;
      for (const tag of keys(task.tags)) {
        if (!columns.has(tag)) columns.set(tag, { nodes: [], seenTaskKeys: new Set() });
      }
    }

    for (const node of nodes) {
      const { task } = node;
      if (task.parent) continue;

      const taskKey = `${task.listId}:${task.id}`;
      for (const tag of keys(task.tags)) {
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

    return Array.from(columns.entries())
      .sort(([a], [b]) => compareTagNames(a, b))
      .map(([tag, bucket]) => ({
        tag,
        nodes: bucket.nodes,
      }));
  }
}
