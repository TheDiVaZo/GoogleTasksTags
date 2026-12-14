import { TagParser } from '../domain/TagParser';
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
    ? { tags: [] as string[], displayNotes: rawNotes }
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
    completed: raw.completed,
    parent: raw.parent,
    position: raw.position ?? '',
    updated: raw.updated,
    starred,
    webViewLink: raw.webViewLink,
  };
}

/** Merge only records already in this view. In particular, a tag operation
 * covering archived tasks must never insert them into an active board. */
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
    if (!change || (event.type === 'TAGS_CHANGED' && current.parent)) return current;
    const raw = change.task;
    if (raw) {
      if (raw.id !== current.id || (raw.etag && raw.etag === current.etag) ||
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
  return { tasks: previous.length ? next : tasks, previous };
}
