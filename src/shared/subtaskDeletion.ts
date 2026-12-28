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

export function sameSubtaskForDeletion(before: TaskItem, current: TaskItem): boolean {
  return !!before.parent && deletionContents(before.listId, before) === deletionContents(current.listId, current);
}

/** Only this digest travels to the worker. Never queue a copy of the user's notes. */
export async function subtaskFingerprint(listId: string, task: TaskItem | GoogleTaskRaw): Promise<string> {
  const bytes = new TextEncoder().encode(deletionContents(listId, task));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
