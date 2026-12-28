import { subtaskPlacements } from '../domain/SubtaskOrder';
import { taskChanged, taskDraft, taskNotes, type TaskDraft, type TaskEditorDraft } from '../domain/TaskEditorDraft';
import { compareByPosition } from '../domain/TaskTreeBuilder';
import { t } from '../i18n/i18n';
import type { DomBridge } from '../integration/DomBridge';
import { extractYmdFromDue } from '../shared/dateUtils';
import { startDeleteTrace } from '../shared/deleteDiagnostics';
import type { TaskInsert, TaskPatch } from '../shared/messages';
import type { GoogleTaskList, TaskItem } from '../shared/types';
import { TaskMutationService } from './TaskMutationService';
import { AttachmentService, type UploadProgress } from './AttachmentService';
import { deletionTarget, RepositoryError, type TaskRepository } from './TaskRepository';
import type { TaskStore } from './TaskStore';

export class EditorConflictError extends Error {
  constructor(message = t('editor.conflict')) {
    super(message);
    this.name = 'EditorConflictError';
  }
}

function subtaskDeletionFailed(error: unknown): never {
  if (error instanceof RepositoryError && error.code === 'CONFLICT') {
    throw new EditorConflictError(t('task.delete.subtaskConflict'));
  }
  throw error;
}

export interface PreparedEdit {
  draft: TaskEditorDraft;
  starAvailable: boolean;
  matches: (latest: TaskItem) => boolean;
}

function dueTimestamp(day: string): string | null {
  return day ? `${day}T00:00:00.000Z` : null;
}

function insertFields(draft: TaskDraft): TaskInsert {
  const fields: TaskInsert = { title: draft.title };
  const notes = taskNotes(draft);
  if (notes) fields.notes = notes;
  if (draft.due) fields.due = dueTimestamp(draft.due) ?? undefined;
  if (draft.deadline) fields.deadline = draft.deadline;
  return fields;
}

function changes(draft: TaskDraft, original: TaskItem): TaskPatch {
  const patch: TaskPatch = {};
  if (draft.title !== original.title) patch.title = draft.title;
  const notes = taskNotes(draft);
  if (notes !== original.notes) patch.notes = notes;
  if (draft.due !== (extractYmdFromDue(original.due) ?? '')) patch.due = dueTimestamp(draft.due);
  if (draft.deadline !== (original.deadline ?? '')) patch.deadline = draft.deadline || null;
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
    private readonly mutations = new TaskMutationService(repository, store),
    private readonly onCreated?: (task: TaskItem, starred: boolean) => void,
    private readonly attachments = new AttachmentService(),
  ) {}

  /** An editor needs the whole task tree, including siblings hidden by board filters. */
  async resolveParent(child: TaskItem): Promise<TaskItem> {
    if (child.parent && !this.store.isPendingDelete(child) && !this.store.getTaskById(child.listId, child.parent)) {
      await this.repository.refreshAll();
    }
    const parent = this.store.getParentTask(child);
    if (!parent) throw new Error(t('editor.parentUnavailable'));
    return parent;
  }

  /** Capture the displayed versions separately from the mutable draft. */
  prepareEdit(task: TaskItem, trigger: HTMLElement): PreparedEdit {
    const current = this.store.getTaskById(task.listId, task.id) ?? task;
    const draft = taskDraft(current);
    const star = draft.isSubtask ? undefined : this.domBridge.editorStar(current, trigger);
    if (star !== undefined && star !== current.starred) {
      draft.starred = star;
      draft.original = { ...current, starred: star };
    }

    // Board filters and search may omit some of the task's children.
    const children = () => current.parent ? [] : this.store.getDisplaySnapshot().tasks
      .filter(item => item.parent === current.id && item.listId === current.listId)
      .sort(compareByPosition);
    const originals = children();
    return {
      draft: { task: draft, subtasks: originals.map(taskDraft) },
      starAvailable: star !== undefined,
      matches: latest => {
        if (!this.mutations.matchesVersion(current, latest)) return false;
        const rows = children();
        return rows.length === originals.length &&
          rows.every((row, i) => this.mutations.matchesVersion(originals[i]!, row));
      },
    };
  }

  async create(draft: TaskEditorDraft, progress?: UploadProgress): Promise<TaskItem> {
    const { task, subtasks } = draft;
    if (task.isSubtask || task.deleted || (!task.original && subtasks.some(child => child.original))) {
      throw new EditorConflictError();
    }
    // If a later operation failed, resume against the confirmed parent ID.
    const fresh = !task.original;
    if (fresh) await this.insertParent(draft);
    await this.persist(draft, fresh ? 'inserted' : 'retryCreate');
    await this.attachFiles(draft, progress);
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
    const body: TaskInsert = { ...insertFields(task), status: task.status };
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
    // Keep a requested deadline pending if Google created the task without it.
    Object.assign(task, taskDraft(parent), { pendingFiles: task.pendingFiles, deadline: task.deadline || parent.deadline || '' });
    this.store.insertTaskFirst(parent);
    this.onCreated?.(parent, parent.starred);
  }

  async save(draft: TaskEditorDraft, progress?: UploadProgress): Promise<void> {
    await this.persist(draft, 'edit');
    await this.attachFiles(draft, progress);
  }

  /** Save the task tree first. Advance each file from local to linked to confirmed
   * separately so a retry never repeats a successful POST or file upload. */
  private async attachFiles(draft: TaskEditorDraft, progress: UploadProgress = () => {}): Promise<void> {
    for (const row of [draft.task, ...draft.subtasks]) {
      if (row.deleted || !row.pendingFiles.length) continue;
      if (!row.original) throw new EditorConflictError();
      while (row.pendingFiles.length) {
        const next = row.pendingFiles[0]!;
        try {
          const file = await this.attachments.upload(next, progress);
          if (!row.attachments.some(link => link.url === file.url)) row.attachments.push({ url: file.url });
          row.pendingFiles.shift();
          // A link longer than estimated is kept in the editable draft.
          if (taskNotes(row).length > 8192) throw new Error(t('attachment.error.limit'));
          await this.persist({ task: row, subtasks: [] }, 'edit');
        } catch (error) {
          if (error instanceof EditorConflictError) throw error;
          throw new Error(t('attachment.error.partial', {
            name: next.file.name, reason: error instanceof Error ? error.message : t('attachment.failed'),
          }), { cause: error });
        }
      }
    }
  }

  private async persist(draft: TaskEditorDraft, mode: 'edit' | 'inserted' | 'retryCreate'): Promise<void> {
    const { task, subtasks } = draft;
    const original = task.original;
    const children = subtasks.filter(taskChanged);
    const placements = subtaskPlacements(subtasks);
    if (!taskChanged(task) && !children.length && !placements.size) return;
    const touched = new Set(children);
    for (const [child, previous] of placements) {
      touched.add(child);
      if (previous) touched.add(previous);
    }
    if (
      !original || task.deleted ||
      (task.isSubtask && (touched.size || task.listId !== original.listId)) ||
      subtasks.some(child => child.original && (
        child.original.parent !== original.id || child.original.listId !== original.listId
      ))
    ) {
      throw new EditorConflictError();
    }
    const moving = task.listId !== original.listId;
    const destination = moving ? this.store.getSnapshot().lists.find(list => list.id === task.listId) : undefined;
    if (moving && !destination) throw new EditorConflictError();

    const traces = new Map(children.filter(row => row.deleted && row.original)
      .map(row => [row, startDeleteTrace('editor')] as const));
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

      // If-Match protects a single write without a separate GET. It can also
      // include tag clicks that are still waiting in the debounce window.
      if (mode === 'edit' && original.etag && !touched.size && !moving && task.starred === original.starred) {
        await this.patch(task);
        return;
      }

      // Check all touched resources before doing any writes. If-Match also covers
      // concurrent changes between this check and each individual write.
      if (moving || placements.size) {
        await this.mutations.flushTree(original);
        if (this.store.hasPendingDeleteInTree(original)) throw new Error(t('task.delete.movePending'));
      }
      const rows = mode === 'inserted' ? [] : [task, ...Array.from(touched).filter(child => child.original)];
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(rows.slice(i, i + 4).map(async row => {
          traces.get(row)?.event('preflight');
          row.original = row.deleted
            ? await this.mutations.verify(row.original!, 'delete').catch(subtaskDeletionFailed)
            : await this.mutations.verify(row.original!);
        }));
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

      for (const child of children) {
        if (child.original && !child.deleted) await this.patch(child);
      }

      // Resolve IDs only when the preceding sibling has been saved. A confirmed
      // move advances the draft position and ETag, just like a confirmed PATCH.
      for (const [child, previous] of placements) {
        const previousId = previous?.original?.id;
        if (child.original) {
          child.original = await this.mutations.moveSubtask(child.original, previousId);
          continue;
        }
        this.unconfirmedInsert.add(draft);
        const created = await this.repository.createSubtask(
          original.listId, original.listTitle, original.id, insertFields(child), previousId,
        );
        this.unconfirmedInsert.delete(draft);
        // A later completion PATCH can fail independently of the insert.
        child.original = created;
        child.listId = created.listId;
        this.store.upsertTask(created);
        await this.patch(child);
      }

      for (const child of children) {
        if (!child.deleted || !child.original) continue;
        const { listId, id } = child.original;
        const trace = traces.get(child);
        const target = await deletionTarget(child.original, [], trace);
        await this.repository.deleteTask(target).catch(subtaskDeletionFailed);
        trace?.event('applied');
        traces.delete(child);
        subtasks.splice(subtasks.indexOf(child), 1);
        this.store.removeTask(listId, id);
      }

      // Google can reassign IDs when moving a whole task tree.
      if (destination) await this.move(draft, destination);
    } catch (error) {
      for (const trace of traces.values()) {
        trace?.event(error instanceof EditorConflictError || (error instanceof RepositoryError && error.code === 'CONFLICT')
          ? 'conflict' : 'failed');
      }
      if (error instanceof RepositoryError && error.code === 'CONFLICT') throw new EditorConflictError();
      if (error instanceof RepositoryError && error.code === 'API_ERROR') {
        throw new Error(t('editor.saveFailed'), { cause: error });
      }
      throw error;
    }
  }

  private async patch(row: TaskDraft): Promise<void> {
    const task = row.original!;
    const patch = changes(row, task);
    if (!Object.keys(patch).length) return;
    const updated = await this.mutations.patch(task, patch);
    Object.assign(row, taskDraft(updated), { listId: row.listId, pendingFiles: row.pendingFiles });
    // Preserve the returned version for retry even if other fields were saved.
    if (patch.deadline !== undefined && updated.deadline !== (patch.deadline ?? undefined)) {
      row.deadline = patch.deadline ?? '';
      throw new Error(t('service.error.set_deadline'));
    }
  }

  private async move(draft: TaskEditorDraft, destination: GoogleTaskList): Promise<void> {
    const task = draft.task.original!;
    const moved = await this.repository.moveTask(task.listId, task.id, destination, task.etag);
    Object.assign(draft.task, taskDraft(moved), { pendingFiles: draft.task.pendingFiles });
    this.store.commitMovedTask(task.listId, task.id, moved);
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
