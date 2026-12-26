import { extractYmdFromDue, isCalendarDay } from '../shared/dateUtils';
import type { TaskItem, TaskStatus } from '../shared/types';
import { attachmentLine, parseAttachmentNotes, type Attachment } from './AttachmentNotes';
import { subtaskPlacements } from './SubtaskOrder';
import { TagParser } from './TagParser';

export interface PendingAttachment {
  id: string;
  file: File;
}

export interface TaskDraft {
  original: TaskItem | null;
  isSubtask: boolean;
  title: string;
  description: string;
  tags: string[];
  attachments: Attachment[];
  pendingFiles: PendingAttachment[];
  status: TaskStatus;
  due: string;
  deadline: string;
  listId: string;
  starred: boolean;
  deleted: boolean;
}

export interface TaskEditorDraft {
  task: TaskDraft;
  subtasks: TaskDraft[];
}

export type TaskCreationDefaults = Partial<Pick<TaskDraft, 'listId' | 'tags' | 'status' | 'due' | 'deadline' | 'starred'>>;

// Keep Markdown indentation, trailing spaces and blank lines. The shorter
// display text used on cards is deliberately unsuitable for an editor.
function splitTags(notes: string): { description: string; tags: string[] } {
  const tags = new Set<string>();
  const lines: string[] = [];
  for (const line of notes.split(/\r?\n/)) {
    const index = TagParser.directiveIndex(line);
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
  const { description, attachments } = parseAttachmentNotes(task.notes);
  return {
    original: task, isSubtask, title: task.title,
    description: isSubtask ? description.replace(/\r\n/g, '\n') : splitTags(description).description,
    attachments, pendingFiles: [],
    tags: isSubtask ? [] : [...task.tags],
    status: task.status, due: extractYmdFromDue(task.due) ?? '', deadline: task.deadline ?? '', listId: task.listId,
    starred: task.starred, deleted: false,
  };
}

export function newTask(listId: string): TaskDraft {
  return {
    original: null, isSubtask: false, title: '', description: '', tags: [],
    attachments: [], pendingFiles: [],
    status: 'needsAction', due: '', deadline: '', listId, starred: false, deleted: false,
  };
}

export function newSubtask(listId: string): TaskDraft {
  return { ...newTask(listId), isSubtask: true };
}

export function copyDraft(task: TaskDraft): TaskDraft {
  return {
    ...task, tags: [...task.tags],
    attachments: task.attachments.map(item => ({ ...item })),
    pendingFiles: task.pendingFiles.map(item => ({ ...item })),
  };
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
  const parsed = splitTags(draft.description);
  if (!parsed.tags.length) return false;
  draft.description = parsed.description;
  draft.tags = [...new Set([...draft.tags, ...parsed.tags])];
  return true;
}

export function importAttachmentDirectives(draft: TaskDraft): boolean {
  const { description, attachments } = parseAttachmentNotes(draft.description);
  if (!attachments.length) return false;
  const existing = new Set(draft.attachments.map(item => item.url));
  draft.attachments.push(...attachments.filter(item => !existing.has(item.url)));
  draft.description = description;
  return true;
}

function sameNotes(a: TaskDraft, b: TaskDraft): boolean {
  return a.description === b.description &&
    a.tags.length === b.tags.length && a.tags.every((tag, i) => tag === b.tags[i]) &&
    a.attachments.length === b.attachments.length && a.attachments.every((file, i) =>
      file.url === b.attachments[i]!.url && file.name === b.attachments[i]!.name);
}

export function taskNotes(draft: TaskDraft): string {
  const { original, description, tags, attachments } = draft;
  if (original && sameNotes(draft, taskDraft(original))) return original.notes;
  const lines = description ? [description] : [];
  if (tags.length && !draft.isSubtask) lines.push(':tags:' + tags.join(','));
  for (const attachment of attachments) lines.push(attachmentLine(attachment));
  return lines.join('\n');
}

function sameTask(a: TaskDraft, b: TaskDraft): boolean {
  return a.title === b.title && a.status === b.status && a.due === b.due && a.deadline === b.deadline &&
    a.listId === b.listId &&
    a.starred === b.starred && a.deleted === b.deleted && sameNotes(a, b);
}

export function sameDraft(a: TaskDraft, b: TaskDraft): boolean {
  return sameTask(a, b) && a.pendingFiles.length === b.pendingFiles.length &&
    a.pendingFiles.every((item, i) => item.id === b.pendingFiles[i]!.id && item.file === b.pendingFiles[i]!.file);
}

// Pending files make the editor dirty, but are not part of a Tasks PATCH until uploaded.
export function taskChanged(draft: TaskDraft): boolean {
  return draft.original ? !sameTask(draft, taskDraft(draft.original)) : !draft.deleted;
}

export function editorChanged(draft: TaskEditorDraft, initial?: TaskDraft): boolean {
  const dirty = (row: TaskDraft) => (!row.deleted && row.pendingFiles.length > 0) || taskChanged(row);
  const changed = initial && !draft.task.original ? !sameDraft(initial, draft.task) : dirty(draft.task);
  return changed || draft.subtasks.some(dirty) || subtaskPlacements(draft.subtasks).size > 0;
}

export function validateDraft(draft: TaskDraft): string | null {
  if (draft.deleted) return null;
  if (!draft.title.trim() && (!draft.original || draft.original.title !== draft.title)) return 'editor.titleRequired';
  if (draft.title.length > 1024) return 'editor.titleLimit';
  if (draft.deadline && !isCalendarDay(draft.deadline)) return 'editor.deadline.invalid';
  if (taskNotes(draft).length > 8192) return 'editor.notesLimit';
  return null;
}
