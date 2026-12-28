import { t } from '../i18n/i18n';
import { collectCandidateDomIds } from '../integration/DomBridge';
import { TASK_DELETE_UNDO_MS } from '../shared/messages';
import { sameTaskForDeletion } from '../shared/taskDeletion';
import { startDeleteTrace } from '../shared/deleteDiagnostics';
import type { TaskItem } from '../shared/types';
import { showTaskDeleteUndo } from '../ui/TaskDeleteUndo';
import type { TaskMutationService } from './TaskMutationService';
import { deletionTarget, RepositoryError, type TaskRepository } from './TaskRepository';
import type { TaskActionFeedback } from './TaskService';
import type { TaskStore } from './TaskStore';

interface PendingDelete {
  taskIds?: string[];
  listIds?: string[];
  resume?: () => void;
  dismiss?: () => void;
}

/** The worker owns the deadline, so closing the board cannot cancel a scheduled deletion. */
export class TaskDeletionService {
  private readonly pending = new Map<string, PendingDelete>();
  // Google can keep a deleted card mounted until its next native refresh.
  private readonly deletedListsByDomTask = new Map<string, Set<string>>();
  private disposed = false;

  constructor(
    private readonly store: TaskStore,
    private readonly repository: TaskRepository,
    private readonly mutations: TaskMutationService,
    private readonly notify = showTaskDeleteUndo,
  ) {}

  async deleteTask(task: TaskItem, trace = startDeleteTrace('board')): Promise<TaskActionFeedback> {
    const { listId, id } = task;
    const key = JSON.stringify([listId, id]);
    if (this.pending.has(key) || this.store.isPendingDelete(task)) {
      trace?.event('duplicate');
      return { ok: true };
    }
    const entry: PendingDelete = {};
    const conflict = () => {
      trace?.event('conflict');
      return { ok: false, message: t(task.parent ? 'task.delete.subtaskConflict' : 'task.delete.conflict') };
    };
    this.pending.set(key, entry);
    try {
      trace?.event('flush');
      const clicked = this.mutations.deletionSource(task);
      await this.mutations.flushTree(task);
      const source = this.store.getTaskById(listId, id);
      if (!source || !sameTaskForDeletion(this.mutations.deletionSource(clicked), source)) {
        return conflict();
      }
      if (!source.etag) trace?.event('preflight');
      const verified = source.etag ? source : await this.mutations.verify(source, 'delete');
      const target = await deletionTarget(verified, this.store.getSnapshot().tasks, trace);
      const current = this.store.getTaskById(listId, id);
      if (this.disposed || this.pending.get(key) !== entry || this.store.isPendingDelete(source) ||
          !current || !sameTaskForDeletion(verified, current)) {
        return conflict();
      }

      const token = crypto.randomUUID();
      entry.taskIds = collectCandidateDomIds(id, source.webViewLink);
      entry.listIds = collectCandidateDomIds(listId);
      this.store.setPendingDelete(listId, id, true);
      const deadline = Date.now() + TASK_DELETE_UNDO_MS;
      entry.resume = () => {
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          entry.dismiss = this.notify(source, () => this.repository.cancelTaskDelete(token), remaining);
        }
      };
      entry.resume();
      const deleted = await this.repository.scheduleTaskDelete(target, token);
      if (deleted) this.confirmExternal(listId, id);
      trace?.event(deleted ? 'applied' : 'cancelled');
      return { ok: true };
    } catch (error) {
      if (error instanceof RepositoryError && error.code === 'CONFLICT') return conflict();
      trace?.event('failed');
      return {
        ok: false,
        message: error instanceof Error && !(error instanceof RepositoryError && error.code === 'API_ERROR')
          ? error.message : t('service.error.delete_task'),
      };
    } finally {
      if (this.pending.get(key) === entry) {
        this.pending.delete(key);
        entry.dismiss?.();
        this.store.setPendingDelete(listId, id, false);
      }
    }
  }

  confirmExternal(listId: string, taskId: string): void {
    const task = this.store.getTaskById(listId, taskId);
    const listIds = collectCandidateDomIds(listId);
    for (const id of collectCandidateDomIds(taskId, task?.webViewLink)) {
      const lists = this.deletedListsByDomTask.get(id) ?? new Set<string>();
      for (const list of listIds) lists.add(list);
      this.deletedListsByDomTask.set(id, lists);
    }
    this.repository.applyRemovalOrRename({ type: 'TASK_DELETED', listId, taskId });
  }

  isDeleted(domTaskId: string, domListId?: string): boolean {
    const anyList = !domListId || domListId === '~default';
    const deleted = this.deletedListsByDomTask.get(domTaskId);
    if (deleted && (anyList || deleted.has(domListId))) return true;
    for (const entry of this.pending.values()) {
      if (entry.taskIds?.includes(domTaskId) && (anyList || entry.listIds?.includes(domListId))) return true;
    }
    return false;
  }

  start(): void {
    if (!this.disposed) return;
    this.disposed = false;
    for (const entry of this.pending.values()) entry.resume?.();
  }

  dispose(): void {
    this.disposed = true;
    for (const [key, entry] of this.pending) {
      // Abort only actions still waiting for a flush. Scheduled jobs remain in the worker.
      if (!entry.resume) this.pending.delete(key);
      entry.dismiss?.();
      entry.dismiss = undefined;
    }
  }
}
