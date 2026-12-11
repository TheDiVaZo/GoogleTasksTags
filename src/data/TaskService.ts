import type { DomActionResult, DomBridge } from '../integration/DomBridge';
import type { TaskItem, TaskStatus } from '../shared/types';
import type { TaskRepository } from './TaskRepository';
import type { TaskStore } from './TaskStore';

export interface TaskActionFeedback {
  ok: boolean;
  message?: string;
}

/**
 * Coordinates user actions on tasks across all views, applying optimistic updates
 * to the shared in-memory TaskStore so multi-column tasks stay synchronized.
 */
export class TaskService {
  constructor(
    private readonly repository: TaskRepository,
    private readonly store: TaskStore,
    private readonly domBridge: DomBridge,
    private readonly onBeforeNativeDomInteraction?: () => void,
  ) {}

  async toggleComplete(task: TaskItem): Promise<TaskActionFeedback> {
    const nextStatus: TaskStatus = task.status === 'completed' ? 'needsAction' : 'completed';
    const previous: TaskItem = { ...task };

    this.store.patchTaskLocal(task.listId, task.id, {
      status: nextStatus,
      completed: nextStatus === 'completed' ? new Date().toISOString() : undefined,
    });

    try {
      const updated = await this.repository.patchTask(task.listId, task.listTitle, task.id, {
        status: nextStatus,
        completed: nextStatus === 'completed' ? new Date().toISOString() : null,
      });
      this.store.upsertTask(updated);
      return { ok: true };
    } catch (error) {
      this.store.upsertTask(previous);
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Не удалось обновить статус задачи.',
      };
    }
  }

  async setDueDate(task: TaskItem, dateYmd: string | null): Promise<TaskActionFeedback> {
    const dueRfc3339 = dateYmd ? `${dateYmd}T00:00:00.000Z` : null;
    const previous: TaskItem = { ...task };

    this.store.patchTaskLocal(task.listId, task.id, {
      due: dueRfc3339 ?? undefined,
    });

    try {
      const updated = await this.repository.patchTask(task.listId, task.listTitle, task.id, {
        due: dueRfc3339,
      });
      this.store.upsertTask(updated);
      return { ok: true };
    } catch (error) {
      this.store.upsertTask(previous);
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Не удалось обновить срок задачи.',
      };
    }
  }

  openNativeDateTime(task: TaskItem): TaskActionFeedback {
    this.onBeforeNativeDomInteraction?.();
    const result: DomActionResult = this.domBridge.openNativeDateTimePicker(task.id, task.title);
    return {
      ok: result.ok,
      message: result.reason,
    };
  }

  toggleStar(task: TaskItem): TaskActionFeedback {
    const result = this.domBridge.toggleStarInDom(task.id, task.title);
    if (!result.ok) {
      return { ok: false, message: result.reason };
    }
    this.store.patchTaskLocal(task.listId, task.id, {
      starred: result.nextValue ?? !task.starred,
    });
    return { ok: true };
  }

  async addSubtask(parentTask: TaskItem, rawTitle: string): Promise<TaskActionFeedback> {
    const title = rawTitle.trim();
    if (!title) {
      return { ok: false, message: 'Введите название подзадачи.' };
    }

    try {
      const created = await this.repository.createSubtask(
        parentTask.listId,
        parentTask.listTitle,
        parentTask.id,
        title,
      );
      this.store.upsertTask(created);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Не удалось добавить подзадачу.',
      };
    }
  }

  async deleteTask(task: TaskItem): Promise<TaskActionFeedback> {
    const snapshotBefore = this.store.getSnapshot();
    this.store.removeTask(task.listId, task.id);

    try {
      await this.repository.deleteTask(task.listId, task.id);
      return { ok: true };
    } catch (error) {
      this.store.replaceAll(snapshotBefore.lists, snapshotBefore.tasks);
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Не удалось удалить задачу.',
      };
    }
  }
}
