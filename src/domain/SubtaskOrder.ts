import type { TaskTreeNode } from '../shared/types';
import type { TaskDraft } from './TaskEditorDraft';

/** A board shows one sequence of siblings. Drop into the target's slot, then
 * send Google the preceding sibling in the resulting sequence (none at the top). */
export function planSubtaskMove(node: TaskTreeNode, from: string, to: string) {
  const { task, subtasks } = node;
  if (task.parent || from === to || subtasks.some(child =>
    child.parent !== task.id || child.listId !== task.listId)) return;
  const before = subtasks.map(child => child.id);
  const source = before.indexOf(from);
  const target = before.indexOf(to);
  if (source < 0 || target < 0) return;
  const order = [...before];
  order.splice(source, 1);
  order.splice(target, 0, from);
  return { before, order, previousId: order[target - 1] };
}

/** Leave a longest already-ordered subsequence in place, moving only the other siblings. */
function retainedRows(group: readonly TaskDraft[]): Set<TaskDraft> {
  const tails: TaskDraft[] = [];
  const predecessors = new Map<TaskDraft, TaskDraft | undefined>();
  for (const row of group) {
    if (!row.original) continue; // An insert can go straight to its final position.
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (tails[mid]!.original!.position <= row.original.position) low = mid + 1;
      else high = mid;
    }
    predecessors.set(row, tails[low - 1]);
    tails[low] = row;
  }
  const kept = new Set<TaskDraft>();
  for (let row = tails.at(-1); row; row = predecessors.get(row)) kept.add(row);
  return kept;
}

/**
 * Each insert or move refers to its preceding sibling, which may itself be
 * created earlier in this save. The two visible groups can interleave in Google.
 */
export function subtaskPlacements(items: readonly TaskDraft[]): Map<TaskDraft, TaskDraft | undefined> {
  const active = items.filter(item => !item.deleted && item.status === 'needsAction');
  const completed = items.filter(item => !item.deleted && item.status === 'completed');
  const keepActive = retainedRows(active);
  const keepCompleted = retainedRows(completed);
  const placements = new Map<TaskDraft, TaskDraft | undefined>();
  function plan(group: TaskDraft[], keep: Set<TaskDraft>, previous?: TaskDraft): void {
    for (const row of group) {
      if (!keep.has(row)) placements.set(row, previous);
      previous = row;
    }
  }
  plan(active, keepActive);
  // Place leading completed rows before the first retained completed sibling.
  // When creating a task, this simply continues after the last active row.
  const first = completed.find(row => keepCompleted.has(row));
  const after = first ? active.findIndex(row =>
    keepActive.has(row) && row.original!.position > first.original!.position) : -1;
  plan(completed, keepCompleted, after < 0 ? active.at(-1) : active[after - 1]);
  return placements;
}
