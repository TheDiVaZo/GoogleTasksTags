import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type {
  AllTasksPayload, BackgroundErrorCode, BackgroundRequest, BackgroundResponse, TaskInsert, TaskPatch,
} from '../shared/messages';
import type { GoogleTaskList, GoogleTaskRaw, TaskItem } from '../shared/types';
import { type DomBridge, matchesTaskInDomIdSet } from '../integration/DomBridge';
import type { TaskStore } from './TaskStore';

export class RepositoryError extends Error {
  constructor(
    message: string,
    public readonly code?: BackgroundErrorCode,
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
  async refreshAll(force = false): Promise<void> {
    if (!force && this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    const pending = this.sendMessage<AllTasksPayload>({ type: 'FETCH_ALL_TASKS' })
      .then(response => {
        if (this.inFlightRefresh !== pending) return;
        if (!response.ok) throw new RepositoryError(response.error, response.code);
        this.applyRefresh(response.data);
      })
      .finally(() => {
        if (this.inFlightRefresh === pending) this.inFlightRefresh = null;
      });
    this.inFlightRefresh = pending;
    return pending;
  }

  async getTask(task: TaskItem): Promise<TaskItem> {
    const response = await this.sendMessage<GoogleTaskRaw>({
      type: 'GET_TASK', listId: task.listId, taskId: task.id,
    });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    if (response.data.deleted || response.data.hidden) {
      throw new RepositoryError(t('editor.conflict'), 'CONFLICT');
    }
    return this.mapRawTask(response.data, task.listId, task.listTitle, task.starred);
  }

  async patchTask(
    listId: string,
    listTitle: string,
    taskId: string,
    patch: TaskPatch,
    etag?: string,
  ): Promise<TaskItem> {
    const updated = await this.write<GoogleTaskRaw>({
      type: 'PATCH_TASK',
      listId,
      taskId,
      patch,
      etag,
    });
    const existing = this.store.getTaskById(listId, taskId);
    return this.mapRawTask(updated, listId, listTitle, existing?.starred ?? false);
  }

  async createTask(list: GoogleTaskList, task: TaskInsert): Promise<TaskItem> {
    const created = await this.write<GoogleTaskRaw>({ type: 'CREATE_TASK', listId: list.id, task });
    return this.mapRawTask(created, list.id, list.title, false);
  }

  async createSubtask(
    listId: string,
    listTitle: string,
    parentTaskId: string,
    title: string,
    notes?: string,
    due?: string,
    previousTaskId?: string,
  ): Promise<TaskItem> {
    const created = await this.write<GoogleTaskRaw>({
      type: 'CREATE_SUBTASK',
      listId,
      parentTaskId,
      previousTaskId,
      title,
      notes,
      due,
    });
    return this.mapRawTask(created, listId, listTitle, false);
  }

  async deleteTask(listId: string, taskId: string, etag?: string): Promise<void> {
    await this.write({
      type: 'DELETE_TASK',
      listId,
      taskId,
      etag,
    });
    this.domBridge.cancelPendingStar(taskId);
  }

  async moveTask(
    sourceListId: string,
    taskId: string,
    destinationList: GoogleTaskList,
    etag?: string,
  ): Promise<TaskItem> {
    const moved = await this.write<GoogleTaskRaw>({
      type: 'MOVE_TASK',
      sourceListId,
      taskId,
      destinationListId: destinationList.id,
      etag,
    });
    // TaskService already moved the local row, while TaskEditor waits for this response.
    const existing = this.store.getTaskById(sourceListId, taskId) ?? this.store.getTaskById(destinationList.id, taskId);
    const pendingStar = this.domBridge.cancelPendingStar(taskId);
    if (pendingStar) this.domBridge.queueCreatedStar(moved);
    return this.mapRawTask(
      moved,
      destinationList.id,
      destinationList.title,
      pendingStar || !!existing?.starred,
    );
  }

  async createTaskList(title: string): Promise<GoogleTaskList> {
    return this.write<GoogleTaskList>({
      type: 'CREATE_TASK_LIST',
      title,
    });
  }

  syncStarredFromDom(): void {
    const starredIds = this.domBridge.collectStarredTaskIds();
    this.store.applyStarredStates(task => matchesTaskInDomIdSet(task.id, task.webViewLink, starredIds));
  }

  private async write<T>(request: BackgroundRequest): Promise<T> {
    const response = await this.sendMessage<T>(request);
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    // A snapshot already in flight may predate this write. Ignore its result
    // and let the next explicit refresh start a new request immediately.
    this.inFlightRefresh = null;
    return response.data;
  }

  private applyRefresh({ lists, tasksByList }: AllTasksPayload): void {
    const starredIds = this.domBridge.collectStarredTaskIds();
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
      etag: raw.etag,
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
