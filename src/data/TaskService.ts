import { TagParser } from '../domain/TagParser';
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

  async addTag(task: TaskItem, rawTag: string): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: 'Теги поддерживаются только для родительских задач.' };
    }
    const tag = rawTag.trim();
    if (!TagParser.isValidTag(tag)) {
      return {
        ok: false,
        message: 'Тег может содержать только буквы, цифры, дефис (-) и подчёркивание (_).',
      };
    }
    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    const nextNotes = TagParser.addTag(latest.notes, tag);
    if (nextNotes === latest.notes) {
      return { ok: true };
    }
    const result = await this.updateTaskNotes(latest, nextNotes, 'Не удалось добавить тег.');
    if (result.ok && this.store.getHiddenTags().has(tag)) {
      return {
        ok: true,
        message: `Тег «${tag}» добавлен (сейчас скрыт фильтром в боковой панели).`,
      };
    }
    return result;
  }

  async removeTag(task: TaskItem, rawTag: string): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: 'Теги поддерживаются только для родительских задач.' };
    }
    const tag = rawTag.trim();
    if (!tag) {
      return { ok: true };
    }
    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    const nextNotes = TagParser.removeTag(latest.notes, tag);
    if (nextNotes === latest.notes) {
      return { ok: true };
    }
    return this.updateTaskNotes(latest, nextNotes, 'Не удалось удалить тег.');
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

  private async updateTaskNotes(
    task: TaskItem,
    nextNotes: string,
    fallbackError: string,
  ): Promise<TaskActionFeedback> {
    const previous: TaskItem = { ...task, tags: [...task.tags] };
    const parsed = TagParser.parse(nextNotes);

    this.store.patchTaskLocal(task.listId, task.id, {
      notes: nextNotes,
      displayNotes: parsed.displayNotes,
      tags: parsed.tags,
    });

    try {
      const updated = await this.repository.patchTask(task.listId, task.listTitle, task.id, {
        notes: nextNotes,
      });
      this.store.upsertTask(updated);
      return { ok: true };
    } catch (error) {
      this.store.upsertTask(previous);
      return {
        ok: false,
        message: error instanceof Error ? error.message : fallbackError,
      };
    }
  }
}
