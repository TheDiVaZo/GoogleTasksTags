import { extractYmdFromDue, localDay } from '../shared/dateUtils';
import type { TaskTreeNode } from '../shared/types';
import type { BoardSettings, SortField } from './BoardView';

type SortValue = string | number | readonly string[] | null;

export interface SortGroupValue {
  field: SortField;
  value: SortValue;
}

export interface SortGroup {
  key: string;
  values: SortGroupValue[];
  nodes: TaskTreeNode[];
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function compareTags(a: string, b: string): number {
  // Tags have exact identities and can have distinct colors even when the locale
  // considers them equivalent (e.g. "Work" and "work", or "T2" and "T02").
  if (a === b) return 0;
  return collator.compare(a, b) || (a < b ? -1 : 1);
}

function sortValue(
  { task, subtasks }: TaskTreeNode, field: SortField, grouped: boolean, columnTag?: string,
): SortValue {
  switch (field) {
    case 'title': return task.title.trim() || null;
    case 'status': return Number(task.status === 'completed');
    case 'list': return task.listTitle.trim() || null;
    case 'tags': {
      const tags = new Set(task.tags);
      if (columnTag !== undefined) tags.delete(columnTag);
      return tags.size ? [...tags].sort(compareTags) : null;
    }
    case 'due':
    case 'deadline': return extractYmdFromDue(task[field]);
    case 'updated':
    case 'completed': {
      if (grouped) return localDay(task[field]);
      const time = Date.parse(task[field] ?? '');
      return Number.isFinite(time) ? time : null;
    }
    case 'starred': return Number(task.starred);
    case 'subtaskCount': return subtasks.length;
    case 'tagCount': return task.tags.length;
  }
}

function compareValues(a: NonNullable<SortValue>, b: NonNullable<SortValue>): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.min(a.length, b.length);
    for (let i = 0; i < length; i++) {
      const diff = compareTags(a[i], b[i]);
      if (diff) return diff;
    }
    return a.length - b.length;
  }
  return collator.compare(String(a), String(b));
}

/** The same ordered values determine card order, group boundaries and header labels. */
export function compileBoardSort({ sorting, groupBySort }: BoardSettings, columnTag?: string) {
  // A shorter prefix would leave the remaining rules to sort within each group.
  const depth = groupBySort ? sorting.length : 0;
  const cache = new WeakMap<TaskTreeNode, SortValue[]>();
  function valuesFor(node: TaskTreeNode): SortValue[] {
    let values = cache.get(node);
    if (!values) {
      values = sorting.map(({ field }, i) => sortValue(node, field, i < depth, columnTag));
      cache.set(node, values);
    }
    return values;
  }

  function compare(a: TaskTreeNode, b: TaskTreeNode, count = sorting.length): number {
    const left = valuesFor(a);
    const right = valuesFor(b);
    for (let i = 0; i < count; i++) {
      const x = left[i]!;
      const y = right[i]!;
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const diff = compareValues(x, y);
      if (diff) return sorting[i]!.direction === 'asc' ? diff : -diff;
    }
    return 0;
  }

  function group(sorted: readonly TaskTreeNode[]): SortGroup[] | undefined {
    if (!depth) return;
    const groups: SortGroup[] = [];
    let current: SortGroup | undefined;
    for (const node of sorted) {
      if (!current || compare(current.nodes[0]!, node, depth) !== 0) {
        const values = valuesFor(node).slice(0, depth).map((value, i) => ({ field: sorting[i]!.field, value }));
        current = { key: JSON.stringify(values), values, nodes: [] };
        groups.push(current);
      }
      current.nodes.push(node);
    }
    return groups;
  }

  return { compare, group };
}

export function sortColumn(
  nodes: readonly TaskTreeNode[], settings: BoardSettings, columnTag?: string,
): { nodes: TaskTreeNode[]; groups?: SortGroup[] } {
  const sorted = [...nodes];
  if (!settings.sorting.length) return { nodes: sorted };
  const { compare, group } = compileBoardSort(settings, columnTag);
  sorted.sort(compare);
  return { nodes: sorted, groups: group(sorted) };
}
