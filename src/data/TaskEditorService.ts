import { taskChanged, taskDraft, taskNotes, type TaskDraft, type TaskEditorDraft } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import type { DomBridge } from '../integration/DomBridge';
import { extractYmdFromDue } from '../shared/dateUtils';
import type { TaskInsert, TaskPatch } from '../shared/messages';
import type { GoogleTaskList, TaskItem } from '../shared/types';
import { RepositoryError, type TaskRepository } from './TaskRepository';
import type { TaskStore } from './TaskStore';

export class EditorConflictError extends Error {
  constructor() {
    super(t('editor.conflict'));
    this.name = 'EditorConflictError';
  }
}

function dueTimestamp(day: string): string | null {
  return day ? `${day}T00:00:00.000Z` : null;
}

function changes(draft: TaskDraft, original: TaskItem): TaskPatch {
  const patch: TaskPatch = {};
  if (draft.title !== original.title) patch.title = draft.title;
  const notes = taskNotes(draft);
  if (notes !== original.notes) patch.notes = notes;
  if (draft.due !== (extractYmdFromDue(original.due) ?? '')) patch.due = dueTimestamp(draft.due);
  if (draft.status !== original.status) {
    patch.status = draft.status;
    patch.completed = draft.status === 'completed' ? new Date().toISOString() : null;
  }
  return patch;
}

/** Each successful operation advances its own baseline so retries only send pending changes. */
export class TaskEditorService {
  private readonly unconfirmedInsert = new WeakSet<TaskEditorDraft>();
  private readonly unconfirmedParent = new WeakMap<TaskEditorDraft, { listId: string; known: Set<string> }>();

  constructor(
    private readonly repository: TaskRepository,
    private readonly store: TaskStore,
    private readonly domBridge: DomBridge,
    private readonly onTagChange?: (previous: TaskItem) => void,
    private readonly onCreated?: (task: TaskItem, starred: boolean) => void,
  ) {}

  async create(draft: TaskEditorDraft): Promise<TaskItem> {
    const { task, subtasks } = draft;
    if (task.isSubtask || task.deleted || (!task.original && subtasks.some(child => child.original))) {
      throw new EditorConflictError();
    }
    // If a later operation failed, resume against the confirmed parent ID.
    const fresh = !task.original;
    if (fresh) await this.insertParent(draft);
    await this.persist(draft, fresh ? 'inserted' : 'retryCreate');
    return task.original!;
  }

  private async insertParent(draft: TaskEditorDraft): Promise<void> {
    const { task } = draft;
    const pending = this.unconfirmedParent.get(draft);
    if (pending) {
      // A lost POST response is ambiguous. Never adopt a task by title or
      // repeat the POST if a new parent appeared in the previous target list.
      await this.repository.refreshAll(true);
      const unknown = this.store.getSnapshot().tasks.some(item =>
        !item.parent && item.listId === pending.listId && !pending.known.has(item.id));
      if (unknown) throw new Error(t('editor.createUnconfirmed'));
      this.unconfirmedParent.delete(draft);
    }
    const snapshot = this.store.getSnapshot();
    const list = snapshot.lists.find(item => item.id === task.listId);
    if (!list) throw new Error(t('editor.createUnavailable'));
    const body: TaskInsert = { title: task.title, status: task.status };
    const notes = taskNotes(task);
    if (notes) body.notes = notes;
    if (task.due) body.due = dueTimestamp(task.due) ?? undefined;
    if (task.status === 'completed') body.completed = new Date().toISOString();

    let created: TaskItem;
    try {
      created = await this.repository.createTask(list, body);
    } catch (error) {
      if (error instanceof RepositoryError && error.code === 'CONFLICT') {
        throw new Error(t('editor.createUnavailable'), { cause: error });
      }
      if (error instanceof RepositoryError && error.code !== 'API_ERROR') throw error;
      const known = new Set(snapshot.tasks.filter(item => !item.parent && item.listId === list.id).map(item => item.id));
      this.unconfirmedParent.set(draft, { listId: list.id, known });
      throw new Error(t('editor.createUnconfirmed'), { cause: error });
    }
    const parent = { ...created, starred: task.starred };
    Object.assign(task, taskDraft(parent));
    this.store.insertTaskFirst(parent);
    this.onCreated?.(parent, parent.starred);
  }

  async save(draft: TaskEditorDraft): Promise<void> {
    return this.persist(draft, 'edit');
  }

  private async persist(draft: TaskEditorDraft, mode: 'edit' | 'inserted' | 'retryCreate'): Promise<void> {
    const { task, subtasks } = draft;
    const original = task.original;
    const children = subtasks.filter(taskChanged);
    if (!taskChanged(task) && !children.length) return;
    if (
      !original || task.deleted ||
      (task.isSubtask && (children.length || task.listId !== original.listId)) ||
      children.some(child => child.original && (
        child.original.parent !== original.id || child.original.listId !== original.listId
      ))
    ) {
      throw new EditorConflictError();
    }
    const moving = task.listId !== original.listId;
    const destination = moving ? this.store.getSnapshot().lists.find(list => list.id === task.listId) : undefined;
    if (moving && !destination) throw new EditorConflictError();

    try {
      // A lost POST response can mean the server already created a child.
      // Never infer identity from a title or blindly insert a second copy.
      if (this.unconfirmedInsert.has(draft)) {
        await this.repository.refreshAll(true);
        const known = new Set(subtasks.map(child => child.original?.id));
        const unexpected = this.store.getSnapshot().tasks.some(item =>
          item.listId === original.listId && item.parent === original.id && !known.has(item.id));
        if (unexpected) throw new EditorConflictError();
        this.unconfirmedInsert.delete(draft);
      }

      // Check all touched resources before doing any writes. If-Match also covers
      // concurrent changes between this check and each individual write.
      const rows = mode === 'inserted' ? [] : [task, ...children.filter(child => child.original)];
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(rows.slice(i, i + 4).map(row => this.verify(row)));
      }

      // Moving or completing the task may remove the only native star button.
      if (!task.isSubtask && task.starred !== original.starred) {
        if (mode === 'retryCreate') {
          // The user changed the requested star between two save attempts.
          if (task.starred) this.domBridge.queueCreatedStar(original);
          else this.domBridge.setEditorStar(original, false);
        } else {
          const result = this.domBridge.setEditorStar(original, task.starred);
          if (!result.ok) throw new Error(result.reason ?? t('dom.error.star_button_missing'));
        }
        task.original = { ...task.original!, starred: task.starred };
        this.store.patchTaskLocal(original.listId, original.id, { starred: task.starred });
      }
      await this.patch(task);

      // Google prepends each insert unless we supply the previous sibling.
      // On a creation retry, confirmed children still anchor the remaining rows.
      let previousTaskId: string | undefined;
      for (const child of mode === 'edit' ? children : subtasks) {
        if (child.deleted) continue;
        if (!child.original) {
          this.unconfirmedInsert.add(draft);
          const created = await this.repository.createSubtask(
            original.listId, original.listTitle, original.id, child.title, taskNotes(child),
            dueTimestamp(child.due) ?? undefined, previousTaskId,
          );
          this.unconfirmedInsert.delete(draft);
          // A later completion PATCH can fail independently of the insert.
          child.original = created;
          child.listId = created.listId;
          this.store.upsertTask(created);
        }
        if (mode !== 'edit') previousTaskId = child.original.id;
        await this.patch(child);
      }

      for (const child of children) {
        if (!child.deleted || !child.original) continue;
        const { listId, id, etag } = child.original;
        await this.repository.deleteTask(listId, id, etag);
        subtasks.splice(subtasks.indexOf(child), 1);
        this.store.removeTask(listId, id);
      }

      // Google can reassign IDs when moving a whole task tree.
      if (destination) await this.move(draft, destination);
    } catch (error) {
      if (error instanceof RepositoryError && error.code === 'CONFLICT') throw new EditorConflictError();
      if (error instanceof RepositoryError && error.code === 'API_ERROR') {
        throw new Error(t('editor.saveFailed'), { cause: error });
      }
      throw error;
    }
  }

  private async verify(draft: TaskDraft): Promise<void> {
    const previous = draft.original!;
    const latest = await this.repository.getTask(previous);
    if (
      previous.id !== latest.id || previous.parent !== latest.parent ||
      (previous.etag && latest.etag && previous.etag !== latest.etag) ||
      (previous.updated && latest.updated && previous.updated !== latest.updated) ||
      previous.title !== latest.title || previous.notes !== latest.notes ||
      previous.due !== latest.due || previous.status !== latest.status
    ) throw new EditorConflictError();
    // Earlier local edits may have left a snapshot without an ETag.
    if (!previous.etag && latest.etag) draft.original = { ...previous, etag: latest.etag };
  }

  private async patch(row: TaskDraft): Promise<void> {
    const task = row.original!;
    const patch = changes(row, task);
    if (!Object.keys(patch).length) return;
    const updated = await this.repository.patchTask(task.listId, task.listTitle, task.id, patch, task.etag);
    Object.assign(row, taskDraft(updated), { listId: row.listId });
    this.store.upsertTask(updated);
    if (!task.parent && task.tags.join(',') !== updated.tags.join(',')) this.onTagChange?.(task);
  }

  private async move(draft: TaskEditorDraft, destination: GoogleTaskList): Promise<void> {
    const task = draft.task.original!;
    const moved = await this.repository.moveTask(task.listId, task.id, destination, task.etag);
    Object.assign(draft.task, taskDraft(moved));
    this.store.moveTaskLocal(task.listId, task.id, destination);
    this.store.commitMovedTask(destination.id, task.id, moved);
    for (const child of draft.subtasks) {
      if (!child.original) continue;
      child.listId = moved.listId;
      child.original = { ...child.original, listId: moved.listId, listTitle: moved.listTitle, parent: moved.id };
    }
    if (draft.subtasks.length || moved.id !== task.id) {
      void this.repository.refreshAll().catch(() => {});
    }
  }
}
