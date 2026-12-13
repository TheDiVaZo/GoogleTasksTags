import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { DomActionResult, DomBridge } from '../integration/DomBridge';
import type { GoogleTaskList, TaskItem, TaskStatus } from '../shared/types';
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
    private readonly ensureNativeAllTasksVisible?: () => boolean,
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
        message: error instanceof Error ? error.message : t('service.error.toggle_complete'),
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
        message: error instanceof Error ? error.message : t('service.error.set_due_date'),
      };
    }
  }

  async addTag(task: TaskItem, rawTag: string): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: t('service.error.tags_parent_only') };
    }
    const tag = rawTag.trim();
    if (!TagParser.isValidTag(tag)) {
      return {
        ok: false,
        message: t('service.error.tag_invalid'),
      };
    }
    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    const nextNotes = TagParser.addTag(latest.notes, tag);
    if (nextNotes === latest.notes) {
      return { ok: true };
    }
    const result = await this.updateTaskNotes(latest, nextNotes, t('service.error.add_tag'));
    if (result.ok && this.store.getHiddenTags().has(tag)) {
      return {
        ok: true,
        message: t('service.toast.tag_added_hidden', { tag }),
      };
    }
    return result;
  }

  async removeTag(task: TaskItem, rawTag: string): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: t('service.error.tags_parent_only') };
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
    return this.updateTaskNotes(latest, nextNotes, t('service.error.remove_tag'));
  }

  async moveTaskToList(
    task: TaskItem,
    destinationList: GoogleTaskList,
  ): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: t('service.error.move_parent_only') };
    }

    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    if (latest.listId === destinationList.id) {
      return { ok: true };
    }

    const snapshotBefore = this.store.getSnapshot();
    const hasSubtasks = snapshotBefore.tasks.some(
      (item) => item.listId === latest.listId && item.parent === latest.id,
    );

    this.store.moveTaskLocal(latest.listId, latest.id, destinationList);

    try {
      const moved = await this.repository.moveTask(latest.listId, latest.id, destinationList);
      this.store.commitMovedTask(destinationList.id, latest.id, moved);

      if (hasSubtasks || moved.id !== latest.id) {
        void this.repository.refreshAll().catch(() => {});
      }

      if (this.store.isListHiddenBySidebar(destinationList.id)) {
        return {
          ok: true,
          message: t('service.toast.moved_hidden_list', { title: destinationList.title }),
        };
      }
      return { ok: true };
    } catch (error) {
      this.store.replaceAll(snapshotBefore.lists, snapshotBefore.tasks);
      const rawMessage = error instanceof Error ? error.message : '';
      if (/repeat|recurr/i.test(rawMessage)) {
        return {
          ok: false,
          message: t('service.error.move_recurring'),
        };
      }
      return {
        ok: false,
        message: rawMessage || t('service.error.move_task'),
      };
    }
  }

  async moveTaskToNewList(task: TaskItem, rawListTitle: string): Promise<TaskActionFeedback> {
    if (task.parent) {
      return { ok: false, message: t('service.error.move_parent_only') };
    }

    const title = rawListTitle.trim();
    if (!title) {
      return { ok: false, message: t('service.error.list_title_empty') };
    }
    if (title.length > 1024) {
      return { ok: false, message: t('service.error.list_title_max', { max: 1024 }) };
    }

    const normalized = title.toLowerCase();
    const existingList = this.store
      .getSnapshot()
      .lists.find((list) => list.title.trim().toLowerCase() === normalized);
    if (existingList) {
      return this.moveTaskToList(task, existingList);
    }

    try {
      const created = await this.repository.createTaskList(title);
      this.store.addList(created);

      const moveResult = await this.moveTaskToList(task, created);
      if (!moveResult.ok) {
        return {
          ok: false,
          message: moveResult.message
            ? t('service.error.create_list_move_failed_detail', {
                title: created.title,
                detail: moveResult.message,
              })
            : t('service.error.create_list_move_failed', { title: created.title }),
        };
      }

      return {
        ok: true,
        message: moveResult.message ?? t('service.toast.list_created_moved', { title: created.title }),
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : t('service.error.create_list'),
      };
    }
  }

  async openNativeDateTime(task: TaskItem): Promise<TaskActionFeedback> {
    this.onBeforeNativeDomInteraction?.();
    const result: DomActionResult = await this.domBridge.openNativeDateTimePicker(task.id, {
      fallbackTitle: task.title,
      listTitle: task.listTitle,
      webViewLink: task.webViewLink,
      ensureAllTasksVisible: this.ensureNativeAllTasksVisible,
    });
    return {
      ok: result.ok,
      message: result.reason,
    };
  }

  toggleStar(task: TaskItem): TaskActionFeedback {
    const result = this.domBridge.toggleStarInDom(task.id, {
      fallbackTitle: task.title,
      listTitle: task.listTitle,
      webViewLink: task.webViewLink,
    });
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
      return { ok: false, message: t('service.error.subtask_title_empty') };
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
        message: error instanceof Error ? error.message : t('service.error.add_subtask'),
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
        message: error instanceof Error ? error.message : t('service.error.delete_task'),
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
