import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { AllTasksPayload, BackgroundRequest, BackgroundResponse } from '../shared/messages';
import type { GoogleTaskList, GoogleTaskRaw, TaskItem, TaskStatus } from '../shared/types';
import { type DomBridge, matchesTaskInDomIdSet } from '../integration/DomBridge';
import type { TaskStore } from './TaskStore';

export class RepositoryError extends Error {
  constructor(
    message: string,
    public readonly code?: 'AUTH_REQUIRED' | 'API_ERROR' | 'CONFIG_ERROR',
  ) {
    super(message);
    this.name = 'RepositoryError';
  }
}

export class TaskRepository {
  private inFlightRefresh: Promise<void> | null = null;

  constructor(
    private readonly store: TaskStore,
    private readonly domBridge: DomBridge,
  ) {}

  async checkAuth(): Promise<boolean> {
    const response = await this.sendMessage<{ authenticated: boolean }>({ type: 'AUTH_CHECK' });
    if (response.ok) {
      return true;
    }
    if (response.code === 'AUTH_REQUIRED') {
      return false;
    }
    throw new RepositoryError(response.error, response.code);
  }

  async signIn(): Promise<void> {
    const response = await this.sendMessage<{ authenticated: boolean }>({ type: 'AUTH_SIGN_IN' });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
  }

  /**
   * Loads all task lists and tasks from Google Tasks API v1 and hydrates starred state from DOM.
   * Deduplicates concurrent calls to minimize API traffic.
   */
  async refreshAll(): Promise<void> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    this.inFlightRefresh = this.performRefresh().finally(() => {
      this.inFlightRefresh = null;
    });

    return this.inFlightRefresh;
  }

  async patchTask(
    listId: string,
    listTitle: string,
    taskId: string,
    patch: {
      status?: TaskStatus;
      due?: string | null;
      completed?: string | null;
      title?: string;
      notes?: string;
    },
  ): Promise<TaskItem> {
    const response = await this.sendMessage<GoogleTaskRaw>({
      type: 'PATCH_TASK',
      listId,
      taskId,
      patch,
    });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
    const existing = this.store.getTaskById(listId, taskId);
    return this.mapRawTask(response.data, listId, listTitle, existing?.starred ?? false);
  }

  async createSubtask(
    listId: string,
    listTitle: string,
    parentTaskId: string,
    title: string,
    notes?: string,
    due?: string,
  ): Promise<TaskItem> {
    const response = await this.sendMessage<GoogleTaskRaw>({
      type: 'CREATE_SUBTASK',
      listId,
      parentTaskId,
      title,
      notes,
      due,
    });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
    return this.mapRawTask(response.data, listId, listTitle, false);
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    const response = await this.sendMessage<{ deleted: boolean }>({
      type: 'DELETE_TASK',
      listId,
      taskId,
    });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
  }

  async moveTask(
    sourceListId: string,
    taskId: string,
    destinationList: GoogleTaskList,
  ): Promise<TaskItem> {
    const existing = this.store.getTaskById(sourceListId, taskId);
    const response = await this.sendMessage<GoogleTaskRaw>({
      type: 'MOVE_TASK',
      sourceListId,
      taskId,
      destinationListId: destinationList.id,
    });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
    return this.mapRawTask(
      response.data,
      destinationList.id,
      destinationList.title,
      existing?.starred ?? false,
    );
  }

  async createTaskList(title: string): Promise<GoogleTaskList> {
    const response = await this.sendMessage<GoogleTaskList>({
      type: 'CREATE_TASK_LIST',
      title,
    });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }
    return response.data;
  }

  syncStarredFromDom(): void {
    const starredIds = this.domBridge.collectStarredTaskIds();
    this.store.applyStarredStates(task => matchesTaskInDomIdSet(task.id, task.webViewLink, starredIds));
  }

  private async performRefresh(): Promise<void> {
    const response = await this.sendMessage<AllTasksPayload>({ type: 'FETCH_ALL_TASKS' });
    if (!response.ok) {
      throw new RepositoryError(response.error, response.code);
    }

    const starredIds = this.domBridge.collectStarredTaskIds();
    const { lists, tasksByList } = response.data;
    const allTasks: TaskItem[] = [];

    for (const list of lists) {
      const rawTasks = tasksByList[list.id] ?? [];
      for (const raw of rawTasks) {
        const isStarred = matchesTaskInDomIdSet(raw.id, raw.webViewLink, starredIds);
        allTasks.push(this.mapRawTask(raw, list.id, list.title, isStarred));
      }
    }

    this.store.replaceAll(lists, allTasks);
  }

  private mapRawTask(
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

  private sendMessage<T>(request: BackgroundRequest): Promise<BackgroundResponse<T>> {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(request, (response: BackgroundResponse<T> | undefined) => {
        if (chrome.runtime.lastError) {
          resolve({
            ok: false,
            error: chrome.runtime.lastError.message ?? t('service.error.bg_connection'),
            code: 'API_ERROR',
          });
          return;
        }
        if (!response) {
          resolve({
            ok: false,
            error: t('service.error.bg_no_response'),
            code: 'API_ERROR',
          });
          return;
        }
        resolve(response);
      });
    });
  }
}
