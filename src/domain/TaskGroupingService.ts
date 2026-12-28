import { orderedTags } from '../settings/tagOrder';
import type { GoogleTaskList, TagColumnGroup, TaskItem, TaskTreeNode } from '../shared/types';

interface ListColumnGroup {
  list: GoogleTaskList;
  nodes: TaskTreeNode[];
}

interface TagGroupingOptions {
  tagOrder?: readonly string[];
  includeUntagged?: boolean;
  emptyColumns?: {
    tasks: readonly TaskItem[];
    manualTags?: ReadonlySet<string>;
    hiddenTags: ReadonlySet<string>;
    showHiddenTasks: boolean;
  };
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
    { tagOrder = [], includeUntagged = false, emptyColumns }: TagGroupingOptions = {},
  ): TagColumnGroup[] {
    const columns = new Map<string | null, { group: TagColumnGroup; seenTaskKeys: Set<string> }>();
    const keys = (tags: readonly string[]) => includeUntagged && !tags.length ? [null] : tags;
    const columnFor = (tag: string | null, hiddenBySidebar?: boolean) => {
      let column = columns.get(tag);
      if (!column) {
        column = { group: { tag, nodes: [], hiddenBySidebar }, seenTaskKeys: new Set() };
        columns.set(tag, column);
      } else if (!hiddenBySidebar) {
        column.group.hiddenBySidebar = undefined;
      }
      return column;
    };
    // A hidden list removes cards, but only an unchecked tag hides its own column.
    if (emptyColumns) {
      const { tasks, manualTags, hiddenTags, showHiddenTasks } = emptyColumns;
      const addEmpty = (tag: string | null) => {
        const hidden = tag !== null && hiddenTags.has(tag);
        if (!hidden || showHiddenTasks) columnFor(tag, hidden || undefined);
      };
      manualTags?.forEach(addEmpty);
      for (const task of tasks) {
        if (task.parent) continue;
        for (const tag of keys(task.tags)) addEmpty(tag);
      }
    }

    for (const node of nodes) {
      const { task } = node;
      if (task.parent) continue;

      const taskKey = `${task.listId}:${task.id}`;
      for (const tag of keys(task.tags)) {
        const { group, seenTaskKeys } = columnFor(tag, node.hiddenBySidebar);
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
