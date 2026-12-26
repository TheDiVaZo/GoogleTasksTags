import { orderedTags } from '../settings/tagOrder';
import type { GoogleTaskList, TagColumnGroup, TaskTreeNode } from '../shared/types';

interface ListColumnGroup {
  list: GoogleTaskList;
  nodes: TaskTreeNode[];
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
   * - One column per unique tag, following the sidebar order.
   * - Tasks with multiple tags appear in each matching column.
   * - A task never appears more than once in the same column.
   * - A board can opt into a separate last column for tasks without tags.
   * - Subtask tags are ignored (only parent task.tags are considered).
   */
  groupByTags(
    nodes: readonly TaskTreeNode[],
    includeEmptyFrom: readonly TaskTreeNode[] = [],
    includeUntagged = false,
    tagOrder: readonly string[] = [],
  ): TagColumnGroup[] {
    const columns = new Map<string | null, { group: TagColumnGroup; seenTaskKeys: Set<string> }>();
    const keys = (tags: readonly string[]) => includeUntagged && !tags.length ? [null] : tags;
    const columnFor = (tag: string | null, node: TaskTreeNode) => {
      let column = columns.get(tag);
      if (!column) {
        column = { group: { tag, nodes: [], hiddenBySidebar: node.hiddenBySidebar }, seenTaskKeys: new Set() };
        columns.set(tag, column);
      } else if (!node.hiddenBySidebar) {
        column.group.hiddenBySidebar = undefined;
      }
      return column;
    };
    // When empty columns are kept, a visible task outside the current search
    // still keeps its tag column on the board with hidden tasks turned off.
    for (const node of includeEmptyFrom) {
      if (node.task.parent) continue;
      for (const tag of keys(node.task.tags)) columnFor(tag, node);
    }

    for (const node of nodes) {
      const { task } = node;
      if (task.parent) continue;

      const taskKey = `${task.listId}:${task.id}`;
      for (const tag of keys(task.tags)) {
        const { group, seenTaskKeys } = columnFor(tag, node);
        if (!seenTaskKeys.has(taskKey)) {
          seenTaskKeys.add(taskKey);
          group.nodes.push(node);
        }
      }
    }

    const names = [...columns.keys()].filter(tag => tag !== null);
    const result = orderedTags(names, tagOrder).map(tag => columns.get(tag)!.group);
    const untagged = columns.get(null);
    if (untagged) result.push(untagged.group);
    return result;
  }
}
