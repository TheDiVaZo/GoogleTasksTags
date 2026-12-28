import { deadlineDay } from './dateUtils';
import type { GoogleTaskRaw, TaskItem } from './types';

// Sibling changes can invalidate position, updated and ETag. Compare the
// actual deletion target, including raw notes (tags and attachment links).
function deletionContents(listId: string, task: TaskItem | GoogleTaskRaw): string {
  const deadline = typeof task.deadline === 'string' ? task.deadline : deadlineDay(task.deadline);
  return JSON.stringify([
    listId, task.id, task.parent, task.title ?? '', task.notes ?? '',
    task.status, task.completed, task.due, deadline,
  ]);
}

export function sameTaskForDeletion(before: TaskItem, current: TaskItem): boolean {
  return deletionContents(before.listId, before) === deletionContents(current.listId, current);
}

/** A parent delete can also remove children. Compare those rows independently of order.
 * Only the digest travels to the worker, never a copy of the user's notes. */
export async function deletionFingerprint(
  listId: string, task: TaskItem | GoogleTaskRaw, rows: readonly (TaskItem | GoogleTaskRaw)[],
): Promise<string> {
  const children = task.parent ? [] : rows
    .filter(row => row.parent === task.id && (!('listId' in row) || row.listId === listId))
    .map(row => deletionContents(listId, row)).sort();
  const bytes = new TextEncoder().encode(JSON.stringify([deletionContents(listId, task), children]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
