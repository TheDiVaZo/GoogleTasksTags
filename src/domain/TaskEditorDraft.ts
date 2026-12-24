import { extractYmdFromDue } from '../shared/dateUtils';
import type { TaskItem, TaskStatus } from '../shared/types';
import { subtaskPlacements } from './SubtaskOrder';
import { TagParser } from './TagParser';

export interface TaskDraft {
  original: TaskItem | null;
  isSubtask: boolean;
  title: string;
  description: string;
  tags: string[];
  status: TaskStatus;
  due: string;
  listId: string;
  starred: boolean;
  deleted: boolean;
}

export interface TaskEditorDraft {
  task: TaskDraft;
  subtasks: TaskDraft[];
}

export type TaskCreationDefaults = Partial<Pick<TaskDraft, 'listId' | 'tags' | 'status' | 'due' | 'starred'>>;

// Keep Markdown indentation, trailing spaces and blank lines. The shorter
// display text used on cards is deliberately unsuitable for an editor.
function splitNotes(notes: string): { description: string; tags: string[] } {
  const tags = new Set<string>();
  const lines: string[] = [];
  for (const line of notes.split(/\r?\n/)) {
    const index = line.indexOf(':tags:');
    if (index === -1) {
      lines.push(line);
      continue;
    }
    const directive = line.slice(index);
    const valid = TagParser.extractTags(directive);
    for (const tag of valid) tags.add(tag);
    // Never discard unrecognized text from a pasted or malformed directive.
    const invalid = directive.slice(6).split(',').filter(token => token.trim() && !TagParser.isValidTag(token));
    if (!valid.length) lines.push(line);
    else if (invalid.length) lines.push(line.slice(0, index) + ':tags:' + invalid.join(','));
    else if (line.slice(0, index).trim()) lines.push(line.slice(0, index));
  }
  return { description: lines.join('\n'), tags: [...tags] };
}

export function taskDraft(task: TaskItem): TaskDraft {
  const isSubtask = Boolean(task.parent);
  return {
    original: task, isSubtask, title: task.title,
    description: isSubtask ? task.notes.replace(/\r\n/g, '\n') : splitNotes(task.notes).description,
    tags: isSubtask ? [] : [...task.tags],
    status: task.status, due: extractYmdFromDue(task.due) ?? '', listId: task.listId,
    starred: task.starred, deleted: false,
  };
}

export function newTask(listId: string): TaskDraft {
  return {
    original: null, isSubtask: false, title: '', description: '', tags: [],
    status: 'needsAction', due: '', listId, starred: false, deleted: false,
  };
}

export function newSubtask(listId: string): TaskDraft {
  return { ...newTask(listId), isSubtask: true };
}

export function copyDraft(task: TaskDraft): TaskDraft {
  return { ...task, tags: [...task.tags] };
}

/** Reorder the visible slots of one group, keeping deleted rows in place for Undo. */
export function moveSubtask(items: TaskDraft[], from: TaskDraft, to: TaskDraft): boolean {
  if (from === to || from.deleted || to.deleted || from.status !== to.status) return false;
  const slots = items.flatMap((row, i) => row.status === from.status && !row.deleted ? [i] : []);
  const source = slots.findIndex(i => items[i] === from);
  const target = slots.findIndex(i => items[i] === to);
  if (source < 0 || target < 0) return false;
  const step = source < target ? 1 : -1;
  for (let i = source; i !== target; i += step) items[slots[i]!] = items[slots[i + step]!]!;
  items[slots[target]!] = from;
  return true;
}

export function importTagDirectives(draft: TaskDraft): boolean {
  if (draft.isSubtask || !draft.description.includes(':tags:')) return false;
  const parsed = splitNotes(draft.description);
  if (!parsed.tags.length) return false;
  draft.description = parsed.description;
  draft.tags = [...new Set([...draft.tags, ...parsed.tags])];
  return true;
}

export function taskNotes(draft: TaskDraft): string {
  const { original, description, tags } = draft;
  if (draft.isSubtask) {
    return original && description === original.notes.replace(/\r\n/g, '\n') ? original.notes : description;
  }
  if (original && description === splitNotes(original.notes).description &&
      tags.length === original.tags.length && tags.every((tag, i) => tag === original.tags[i])) {
    return original.notes;
  }
  if (!tags.length) return description;
  return (description ? description + '\n' : '') + ':tags:' + tags.join(',');
}

export function sameDraft(a: TaskDraft, b: TaskDraft): boolean {
  return a.title === b.title && a.description === b.description && a.status === b.status &&
    a.due === b.due && a.listId === b.listId && a.starred === b.starred && a.deleted === b.deleted &&
    a.tags.length === b.tags.length && a.tags.every((tag, i) => tag === b.tags[i]);
}

export function taskChanged(draft: TaskDraft): boolean {
  return draft.original ? !sameDraft(draft, taskDraft(draft.original)) : !draft.deleted;
}

export function editorChanged(draft: TaskEditorDraft, initial?: TaskDraft): boolean {
  const changed = initial && !draft.task.original ? !sameDraft(initial, draft.task) : taskChanged(draft.task);
  return changed || draft.subtasks.some(taskChanged) || subtaskPlacements(draft.subtasks).size > 0;
}

export function validateDraft(draft: TaskDraft): string | null {
  if (draft.deleted) return null;
  if (!draft.title.trim() && (!draft.original || draft.original.title !== draft.title)) return 'editor.titleRequired';
  if (draft.title.length > 1024) return 'editor.titleLimit';
  if (taskNotes(draft).length > 8192) return 'editor.notesLimit';
  return null;
}
