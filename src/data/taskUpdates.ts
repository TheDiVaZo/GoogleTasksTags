import { parseAttachmentNotes } from '../domain/AttachmentNotes';
import { TagParser } from '../domain/TagParser';
import { deadlineDay } from '../shared/dateUtils';
import type { TaskChangeEvent, TaskUpdate } from '../shared/messages';
import type { GoogleTaskRaw, TaskItem } from '../shared/types';

export function mapRawTask(
  raw: GoogleTaskRaw,
  listId: string,
  listTitle: string,
  starred: boolean,
): TaskItem {
  const rawNotes = raw.notes ?? '';
  const isSubtask = Boolean(raw.parent);

  // Tags are supported ONLY on parent tasks. Subtask `:tags:...` text is left intact for search
  // and ignored for grouping.
  const parsed = isSubtask
    ? { tags: [] as string[], displayNotes: parseAttachmentNotes(rawNotes).description }
    : TagParser.parse(rawNotes);

  return {
    id: raw.id,
    etag: raw.etag,
    listId,
    listTitle,
    title: raw.title ?? '',
    notes: rawNotes,
    displayNotes: parsed.displayNotes,
    tags: parsed.tags,
    status: raw.status,
    due: raw.due,
    deadline: deadlineDay(raw.deadline),
    completed: raw.completed,
    parent: raw.parent,
    position: raw.position ?? '',
    updated: raw.updated,
    starred,
    webViewLink: raw.webViewLink,
  };
}

/** Patches only affect records already in this view. A confirmed subtask
 * creation may add a new row under a parent that is already present. */
export function mergeTaskUpdates(tasks: TaskItem[], event: TaskChangeEvent): {
  tasks: TaskItem[];
  previous: TaskItem[];
} {
  const previous: TaskItem[] = [];
  if (!event.changed.length) return { tasks, previous };
  const byList = new Map<string, Map<string, TaskUpdate>>();
  for (const change of event.changed) {
    const list = byList.get(change.listId) ?? new Map<string, TaskUpdate>();
    list.set(change.taskId, change);
    byList.set(change.listId, list);
  }
  const next = tasks.map(current => {
    const change = byList.get(current.listId)?.get(current.id);
    if (!change || change.created || (event.type === 'TAGS_CHANGED' && current.parent)) return current;
    const raw = change.task;
    if (raw) {
      const repositioned = current.parent && current.parent === raw.parent &&
        raw.position !== undefined && raw.position !== current.position;
      if (raw.id !== current.id || (raw.etag && raw.etag === current.etag && !repositioned) ||
          (raw.updated && current.updated && Date.parse(raw.updated) < Date.parse(current.updated))) {
        return current;
      }
      previous.push(current);
      return mapRawTask(raw, current.listId, current.listTitle, current.starred);
    }
    if (event.type !== 'TAGS_CHANGED' || !current.tags.includes(event.from)) return current;
    const notes = TagParser.replaceTag(current.notes, event.from, event.to);
    previous.push(current);
    return { ...current, notes, ...TagParser.parse(notes), etag: undefined, updated: undefined };
  });
  if (event.type === 'TASKS_PATCHED') {
    for (const { listId, taskId, task, created } of event.changed) {
      if (!created || !task?.parent || task.id !== taskId || task.hidden || task.deleted) continue;
      const parent = next.find(row => row.listId === listId && row.id === task.parent && !row.parent);
      if (parent && !next.some(row => row.listId === listId && row.id === taskId)) {
        next.push(mapRawTask(task, listId, parent.listTitle, false));
      }
    }
  }
  return { tasks: previous.length || next.length !== tasks.length ? next : tasks, previous };
}
