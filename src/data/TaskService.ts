import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { DomActionResult, DomBridge } from '../integration/DomBridge';
import type { TaskPatch } from '../shared/messages';
import type { DeleteTrace } from '../shared/deleteDiagnostics';
import type { GoogleTaskList, TaskItem, TaskStatus, TaskTreeNode } from '../shared/types';
import { TaskMutationService } from './TaskMutationService';
import { TaskDeletionService } from './TaskDeletionService';
import { RepositoryError, type TaskRepository } from './TaskRepository';
import type { NativeTaskLookup, TaskStore } from './TaskStore';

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
    private readonly mutations = new TaskMutationService(repository, store),
    private readonly deletions = new TaskDeletionService(store, repository, mutations),
  ) {}

  async toggleComplete(task: TaskItem): Promise<TaskActionFeedback> {
    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    const nextStatus: TaskStatus = latest.status === 'completed' ? 'needsAction' : 'completed';

    try {
      await this.mutations.patch(latest, {
        status: nextStatus,
        completed: nextStatus === 'completed' ? new Date().toISOString() : null,
      });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : t('service.error.toggle_complete'),
      };
    }
  }

  setDueDate(task: TaskItem, dateYmd: string | null): Promise<TaskActionFeedback> {
    return this.updateDate(task, { due: dateYmd ? `${dateYmd}T00:00:00.000Z` : null });
  }

  setDeadline(task: TaskItem, dateYmd: string | null): Promise<TaskActionFeedback> {
    return this.updateDate(task, { deadline: dateYmd });
  }

  private async updateDate(task: TaskItem, patch: Pick<TaskPatch, 'due' | 'deadline'>): Promise<TaskActionFeedback> {
    const latest = this.store.getTaskById(task.listId, task.id) ?? task;
    try {
      const saved = await this.mutations.patch(latest, patch);
      if (patch.deadline !== undefined && saved.deadline !== (patch.deadline ?? undefined)) {
        return { ok: false, message: t('service.error.set_deadline') };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message :
          t(patch.deadline !== undefined ? 'service.error.set_deadline' : 'service.error.set_due_date'),
      };
    }
  }

  async changeNativeTag(
    lookup: NativeTaskLookup,
    mode: 'add' | 'remove',
    tag: string,
    nativeChanged: boolean,
    refresh: () => Promise<boolean>,
  ): Promise<TaskActionFeedback> {
    // Matching titles and notes cannot identify the target of a write.
    let task = this.store.findNativeTaskById(lookup);
    // A pending click already carries this card's local notes forward.
    const knownNotes = task?.etag && !task.parent &&
      (this.mutations.hasPending(task) || task.notes.trim() === lookup.rawNotes?.trim());
    if (!task || (nativeChanged && !knownNotes)) {
      if (!await refresh()) return { ok: false };
      task = this.store.findNativeTaskById(lookup);
    }
    if (!task) return { ok: false, message: t('service.error.task_not_found_tags') };
    return mode === 'add' ? this.addTag(task, tag) : this.removeTag(task, tag);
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

    try {
      await this.mutations.flushTree(latest);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : t('service.error.move_task') };
    }
    const source = this.store.getTaskById(latest.listId, latest.id);
    if (!source) return { ok: false, message: t('editor.conflict') };
    if (this.store.hasPendingDeleteInTree(source)) {
      return { ok: false, message: t('task.delete.movePending') };
    }
    const hasSubtasks = this.store.getSnapshot().tasks.some(
      (item) => item.listId === latest.listId && item.parent === latest.id,
    );

    // A task ID is scoped to its list. Wait for the new ID if the old one is taken.
    const optimistic = !this.store.getTaskById(destinationList.id, source.id) &&
      this.store.moveTaskLocal(source.listId, source.id, destinationList);

    try {
      const moved = await this.repository.moveTask(source.listId, source.id, destinationList, source.etag);
      this.store.commitMovedTask(source.listId, source.id, moved, optimistic);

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
      if (optimistic && !this.store.getTaskById(source.listId, source.id)) {
        this.store.moveTaskLocal(destinationList.id, source.id, { id: source.listId, title: source.listTitle });
      }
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
    if (this.store.hasPendingDeleteInTree(task)) {
      return { ok: false, message: t('task.delete.movePending') };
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

  async reorderSubtask(node: TaskTreeNode, from: string, to: string): Promise<TaskActionFeedback> {
    try {
      await this.mutations.reorderSubtask(node, from, to);
      return { ok: true };
    } catch (error) {
      if (error instanceof RepositoryError && error.code === 'CONFLICT') {
        return { ok: false, message: t('service.error.move_subtask') };
      }
      return { ok: false, message: error instanceof Error ? error.message : t('service.error.move_subtask') };
    }
  }

  async addSubtask(parentTask: TaskItem, rawTitle: string): Promise<TaskActionFeedback> {
    const title = rawTitle.trim();
    if (!title) {
      return { ok: false, message: t('service.error.subtask_title_empty') };
    }

    try {
      await this.mutations.waitForSubtaskMoves(parentTask);
      const created = await this.repository.createSubtask(
        parentTask.listId,
        parentTask.listTitle,
        parentTask.id,
        { title },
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

  deleteTask(task: TaskItem, trace?: DeleteTrace): Promise<TaskActionFeedback> {
    return this.deletions.deleteTask(task, trace);
  }

  private async updateTaskNotes(
    task: TaskItem,
    nextNotes: string,
    fallbackError: string,
  ): Promise<TaskActionFeedback> {
    try {
      await this.mutations.updateTags(task, nextNotes);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : fallbackError,
      };
    }
  }
}
