import { accountSender } from '../shared/account';
import { mapRawTask, mergeTaskUpdates } from './taskUpdates';
import { t } from '../i18n/i18n';
import { validSubtaskMove } from '../shared/messages';
import { deletionFingerprint } from '../shared/taskDeletion';
import type { DeleteTraceRef } from '../shared/deleteDiagnostics';
import type {
  AllTasksPayload, BackgroundErrorCode, BackgroundRequest, BackgroundResponse, BoardChangeEvent,
  ListDeletionResult, TagChangeResult, TaskChangeEvent, TaskDeleteTarget, TaskInsert, TaskPatch,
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

export async function deletionTarget(
  task: TaskItem, rows: readonly TaskItem[] = [], trace?: DeleteTraceRef,
): Promise<TaskDeleteTarget> {
  const { listId, id: taskId, etag } = task;
  if (!etag) throw new RepositoryError(t('task.delete.conflict'), 'CONFLICT');
  const target: TaskDeleteTarget = {
    listId, taskId, etag, subtask: !!task.parent, fingerprint: await deletionFingerprint(listId, task, rows),
  };
  if (trace) target.trace = { id: trace.id, source: trace.source };
  return target;
}

export class TaskRepository {
  private inFlightRefresh: { promise: Promise<boolean>; changes: BoardChangeEvent[] } | null = null;
  private pendingTransform?: (tasks: TaskItem[]) => TaskItem[];

  constructor(
    private readonly store: TaskStore,
    private readonly domBridge: DomBridge,
    private readonly onListChange?: (previous: GoogleTaskList, title: string | null) => void,
  ) {}

  setPendingTransform(transform: (tasks: TaskItem[]) => TaskItem[]): void {
    this.pendingTransform = transform;
  }

  applyRemoteChanges(event: TaskChangeEvent): TaskItem[] {
    // A slow refresh may already have read this list before the other tab wrote it.
    if (event.changed.length) this.inFlightRefresh?.changes.push(event);
    return this.store.applyRemoteChanges(event);
  }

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
      await this.inFlightRefresh.promise;
      return;
    }

    const changes: BoardChangeEvent[] = [];
    const pending = this.sendMessage<AllTasksPayload>({ type: 'FETCH_ALL_TASKS', force })
      .then(response => {
        if (this.inFlightRefresh?.promise !== pending) return false;
        if (!response.ok) throw new RepositoryError(response.error, response.code);
        this.applyRefresh(response.data, changes);
        return true;
      })
      .finally(() => {
        if (this.inFlightRefresh?.promise === pending) this.inFlightRefresh = null;
      });
    this.inFlightRefresh = { promise: pending, changes };
    const applied = await pending;
    // The editor relies on a forced read before retrying an unconfirmed POST.
    // A discarded snapshot cannot establish that the insert never reached Google.
    if (force && !applied) throw new RepositoryError(t('service.error.sync_tasks'), 'API_ERROR');
  }

  async getTask(task: TaskItem): Promise<TaskItem> {
    const response = await this.sendMessage<GoogleTaskRaw>({
      type: 'GET_TASK', listId: task.listId, taskId: task.id,
    });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    if (response.data.deleted || response.data.hidden) {
      throw new RepositoryError(t('editor.conflict'), 'CONFLICT');
    }
    return mapRawTask(response.data, task.listId, task.listTitle, task.starred);
  }

  /** After a native toggle the list response can lag behind the individual
   * task. Only a fresh, matching resource may fill in the missing child. */
  async reconcileNativeCompletion(source: TaskItem): Promise<void> {
    const { listId, id, parent } = source;
    if (!parent || this.store.isPendingDelete(source)) return;
    const current = this.store.getTaskById(listId, id);
    if (current?.parent && (current.parent !== parent || current.status !== source.status)) return;
    const owner = this.store.getTopLevelTask(listId, parent);
    if (!owner) return;
    const latest = await this.getTask(source).catch(() => undefined);
    if (!latest || latest.id !== id || latest.parent !== parent || latest.status === source.status) return;
    if (this.store.getTopLevelTask(listId, parent) !== owner ||
        this.store.getTaskById(listId, id) !== current || this.store.isPendingDelete(source)) return;
    this.store.upsertTask({ ...latest, listTitle: owner.listTitle });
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
    return mapRawTask(updated, listId, listTitle, existing?.starred ?? false);
  }

  async createTask(list: GoogleTaskList, task: TaskInsert): Promise<TaskItem> {
    const created = await this.write<GoogleTaskRaw>({ type: 'CREATE_TASK', listId: list.id, task });
    return mapRawTask(created, list.id, list.title, false);
  }

  async createSubtask(
    listId: string,
    listTitle: string,
    parentTaskId: string,
    task: TaskInsert,
    previousTaskId?: string,
  ): Promise<TaskItem> {
    const created = await this.write<GoogleTaskRaw>({
      type: 'CREATE_SUBTASK',
      listId,
      parentTaskId,
      previousTaskId,
      task,
    });
    return mapRawTask(created, listId, listTitle, false);
  }

  async moveSubtask(task: TaskItem, previousTaskId?: string): Promise<TaskItem> {
    const { id: taskId, listId, parent, etag } = task;
    if (!validSubtaskMove(listId, taskId, parent, previousTaskId)) {
      throw new RepositoryError(t('editor.conflict'), 'CONFLICT');
    }
    const moved = await this.write<GoogleTaskRaw>({
      type: 'MOVE_SUBTASK', listId, taskId, parentTaskId: parent, previousTaskId, etag,
    });
    const current = this.store.getTaskById(listId, taskId) ?? task;
    return mapRawTask(moved, listId, current.listTitle, current.starred);
  }

  async deleteTask(target: TaskDeleteTarget): Promise<void> {
    await this.write({ type: 'DELETE_TASK', ...target });
    this.domBridge.cancelPendingStar(target.taskId);
  }

  async scheduleTaskDelete(target: TaskDeleteTarget, token: string): Promise<boolean> {
    const response = await this.sendMessage<{ deleted: boolean }>({
      type: 'SCHEDULE_TASK_DELETE', ...target, token,
    });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    return response.data.deleted;
  }

  async cancelTaskDelete(token: string): Promise<boolean> {
    const response = await this.sendMessage<{ cancelled: boolean }>({ type: 'CANCEL_TASK_DELETE', token });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    return response.data.cancelled;
  }

  async createTag(tag: string, color: string | null): Promise<void> {
    const response = await this.sendMessage<null>({ type: 'CREATE_TAG', tag, color });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
  }

  async setTagColor(tag: string, color: string | null): Promise<void> {
    const response = await this.sendMessage<null>({ type: 'SET_TAG_COLOR', tag, color });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
  }

  async changeTag(from: string, to: string | null, confirmation?: string): Promise<TagChangeResult> {
    const response = await this.sendMessage<TagChangeResult>({ type: 'CHANGE_TAG', from, to, confirmation });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    return response.data;
  }

  async renameList(list: GoogleTaskList, nextTitle: string): Promise<void> {
    const updated = await this.write<GoogleTaskList>({
      type: 'RENAME_TASK_LIST', listId: list.id, title: list.title, nextTitle,
    });
    this.applyRemovalOrRename({ type: 'LIST_RENAMED', list: updated });
  }

  async deleteList(listId: string, confirmation?: string): Promise<ListDeletionResult> {
    const response = await this.sendMessage<ListDeletionResult>({ type: 'DELETE_TASK_LIST', listId, confirmation });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    if (response.data.kind === 'done') this.applyRemovalOrRename({ type: 'LIST_DELETED', listId });
    return response.data;
  }

  applyRemovalOrRename(event: Exclude<BoardChangeEvent, TaskChangeEvent>): void {
    this.inFlightRefresh?.changes.push(event);
    if (event.type === 'TASK_DELETED') {
      this.domBridge.cancelPendingStar(event.taskId);
      this.store.removeTask(event.listId, event.taskId);
      return;
    }
    const listId = event.type === 'LIST_RENAMED' ? event.list.id : event.listId;
    const previous = this.store.getSnapshot().lists.find(list => list.id === listId);
    if (event.type === 'LIST_RENAMED') {
      this.store.updateList(event.list);
    } else {
      for (const task of this.store.getSnapshot().tasks) {
        if (task.listId === event.listId) this.domBridge.cancelPendingStar(task.id);
      }
      this.store.removeList(event.listId);
    }
    if (previous) this.onListChange?.(previous, event.type === 'LIST_RENAMED' ? event.list.title : null);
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
    return mapRawTask(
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

  private applyRefresh({ lists, tasksByList }: AllTasksPayload, changes: BoardChangeEvent[]): void {
    const starredIds = this.domBridge.collectStarredTaskIds();
    const allTasks: TaskItem[] = [];

    // Replay confirmed changes even on a tab that is still loading its first snapshot.
    for (const event of changes) {
      if (event.type === 'LIST_DELETED') lists = lists.filter(list => list.id !== event.listId);
      if (event.type === 'LIST_RENAMED') {
        lists = lists.map(list => list.id === event.list.id ? { ...list, ...event.list } : list);
      }
    }
    for (const list of lists) {
      const rawTasks = tasksByList[list.id] ?? [];
      for (const raw of rawTasks) {
        const isStarred = matchesTaskInDomIdSet(raw.id, raw.webViewLink, starredIds);
        allTasks.push(mapRawTask(raw, list.id, list.title, isStarred));
      }
    }

    let tasks = allTasks;
    for (const event of changes) {
      if (event.type === 'TASK_DELETED') {
        tasks = tasks.filter(task => task.listId !== event.listId ||
          (task.id !== event.taskId && task.parent !== event.taskId));
      } else if (event.type === 'TASKS_PATCHED' || event.type === 'TAGS_CHANGED') {
        tasks = mergeTaskUpdates(tasks, event).tasks;
      }
    }
    this.store.replaceAll(lists, this.pendingTransform?.(tasks) ?? tasks);
  }

  private readonly sendMessage = accountSender(<T>(request: BackgroundRequest): Promise<BackgroundResponse<T>> => {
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
  });
}
