import { accountSender } from '../shared/account';
import { logger, type LogOperationTrace } from '../shared/Logger';
import type { LoadReason } from '../shared/LogTypes';
import { PerformanceTracker } from '../shared/PerformanceTracker';
import { mapRawTask, mergeTaskUpdates } from './taskUpdates';
import { t } from '../i18n/i18n';
import { validSubtaskMove } from '../shared/messages';
import { deletionFingerprint } from '../shared/taskDeletion';
import type { DeleteTraceRef } from '../shared/deleteDiagnostics';
import type {
  AllTasksPayload, BackgroundErrorCode, BackgroundRequest, BackgroundResponse, BoardChangeEvent,
  ListDeletionResult, TagChangeResult, TaskChangeEvent, TaskDeleteTarget, TaskInsert, TaskLoadProgress, TaskPatch,
} from '../shared/messages';
import type { GoogleTaskList, GoogleTaskRaw, TaskItem } from '../shared/types';
import { type DomBridge, matchesTaskInDomIdSet } from '../integration/DomBridge';
import { findListByDomId, type TaskStore } from './TaskStore';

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
  private inFlightRefresh: {
    promise: Promise<boolean>;
    trace: LogOperationTrace;
    changes: BoardChangeEvent[];
    progressId?: string;
    readyLists: Set<string>;
    newerLists: Set<string>;
  } | null = null;
  private readonly listReads = new Set<BoardChangeEvent[]>();
  private readonly nativeLoads = new Map<string, Promise<void>>();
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
    if (event.changed.length) this.recordChange(event);
    return this.store.applyRemoteChanges(event);
  }

  private recordChange(event: BoardChangeEvent): void {
    this.inFlightRefresh?.changes.push(event);
    for (const changes of this.listReads) changes.push(event);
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

  async listTaskLists(traceId?: string): Promise<GoogleTaskList[]> {
    const response = await this.sendMessage<GoogleTaskList[]>({ type: 'FETCH_TASK_LISTS', ...(traceId && { traceId }) });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    return response.data;
  }

  /**
   * Loads all task lists and tasks from Google Tasks API v1 and hydrates starred state from DOM.
   * Deduplicates concurrent calls to minimize API traffic.
   */
  async refreshAll(
    force = false, progressive = false, reason: LoadReason = force ? 'forced' : 'refresh', traceId?: string,
  ): Promise<void> {
    if (!force && this.inFlightRefresh) {
      this.inFlightRefresh.trace.step('reused', { reason });
      await this.inFlightRefresh.promise;
      return;
    }

    const olderReads = new Set(this.listReads);
    if (force) {
      this.listReads.clear();
      this.nativeLoads.clear();
    }
    const changes: BoardChangeEvent[] = [];
    const newerLists = new Set<string>();
    const progressId = progressive && !force && !this.store.getSnapshot().lastSyncedAt
      ? crypto.randomUUID() : undefined;
    const trace = logger.startOperation('board.load', { source: 'content', reason }, traceId);
    const pending: Promise<boolean> = this.sendMessage<AllTasksPayload>({
      type: 'FETCH_ALL_TASKS', force, ...(progressId && { progressId }), ...(trace.id && { traceId: trace.id }),
    })
      .then(response => {
        if (this.inFlightRefresh?.promise !== pending) {
          trace.step('stale');
          trace.cancel();
          // A user can save from one of the first lists. All callers waiting
          // on the initial read must wait for the missing lists after a write.
          if (progressId && !this.store.getSnapshot().lastSyncedAt) {
            return this.refreshAll(false, true, 'retry', trace.id).then(() => true);
          }
          return false;
        }
        if (!response.ok) throw new RepositoryError(response.error, response.code);
        for (const older of olderReads) this.listReads.delete(older);
        trace.step('ready', { lists: response.data.lists.length });
        this.applyRefresh(response.data, changes, newerLists, false, trace);
        trace.finish({ tasks: this.store.getSnapshot().tasks.length, lists: response.data.lists.length });
        return true;
      })
      .catch(error => { trace.fail(); throw error; })
      .finally(() => {
        if (this.inFlightRefresh?.promise === pending) this.inFlightRefresh = null;
      });
    this.inFlightRefresh = { promise: pending, trace, changes, progressId, readyLists: new Set(), newerLists };
    const applied = await pending;
    // The editor relies on a forced read before retrying an unconfirmed POST.
    // A discarded snapshot cannot establish that the insert never reached Google.
    if (force && !applied) throw new RepositoryError(t('service.error.sync_tasks'), 'API_ERROR');
  }

  applyProgress(event: TaskLoadProgress): void {
    const active = this.inFlightRefresh;
    if (!active?.progressId || event.progressId !== active.progressId) return;
    for (const id of Object.keys(event.tasksByList)) active.readyLists.add(id);
    active.trace.step('progress', { lists: active.readyLists.size });
    this.applyRefresh(event, active.changes, active.newerLists, true, active.trace);
  }

  /** A native click needs one complete family, even if another list has
   * thousands of pages. Resolve the real list ID before making the request. */
  refreshNativeList(domId: string, traceId?: string): Promise<void> {
    const existing = this.nativeLoads.get(domId);
    if (existing) return existing;
    const pending = this.readNativeList(domId, traceId).finally(() => {
      if (this.nativeLoads.get(domId) === pending) this.nativeLoads.delete(domId);
    });
    this.nativeLoads.set(domId, pending);
    return pending;
  }

  private async readNativeList(domId: string, traceId?: string): Promise<void> {
    const concurrent = this.inFlightRefresh;
    const changes: BoardChangeEvent[] = [];
    this.listReads.add(changes);
    try {
      let lists = this.store.getSnapshot().lists;
      let list = findListByDomId(lists, domId);
      if (!list) {
        lists = await this.listTaskLists(traceId);
        list = findListByDomId(lists, domId);
      }
      if (!list || !this.listReads.has(changes)) throw new RepositoryError(t('editor.unavailable'), 'CONFLICT');
      const { id } = list;
      const response = await this.sendMessage<GoogleTaskRaw[]>({
        type: 'FETCH_LIST_TASKS', listId: id, ...(traceId && { traceId }),
      });
      if (!response.ok) throw new RepositoryError(response.error, response.code);
      if (!this.listReads.has(changes)) throw new RepositoryError(t('editor.conflict'), 'CONFLICT');
      this.applyRefresh({ lists, tasksByList: { [id]: response.data } }, changes, new Set(), true);
      if (concurrent && this.inFlightRefresh === concurrent) concurrent.newerLists.add(id);
    } finally {
      this.listReads.delete(changes);
    }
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

  async createTag(tag: string, color: string | null, traceId?: string): Promise<void> {
    const response = await this.sendMessage<null>({ type: 'CREATE_TAG', tag, color, ...(traceId && { traceId }) });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
  }

  async setTagColor(tag: string, color: string | null, traceId?: string): Promise<void> {
    const response = await this.sendMessage<null>({ type: 'SET_TAG_COLOR', tag, color, ...(traceId && { traceId }) });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
  }

  async changeTag(from: string, to: string | null, confirmation?: string, traceId?: string): Promise<TagChangeResult> {
    const response = await this.sendMessage<TagChangeResult>({
      type: 'CHANGE_TAG', from, to, confirmation, ...(traceId && { traceId }),
    });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    return response.data;
  }

  async renameList(list: GoogleTaskList, nextTitle: string, traceId?: string): Promise<void> {
    const updated = await this.write<GoogleTaskList>({
      type: 'RENAME_TASK_LIST', listId: list.id, title: list.title, nextTitle, ...(traceId && { traceId }),
    });
    this.applyRemovalOrRename({ type: 'LIST_RENAMED', list: updated }, list);
  }

  async deleteList(
    listId: string, confirmation?: string, previous?: GoogleTaskList, traceId?: string,
  ): Promise<ListDeletionResult> {
    const response = await this.sendMessage<ListDeletionResult>({
      type: 'DELETE_TASK_LIST', listId, confirmation, ...(traceId && { traceId }),
    });
    if (!response.ok) throw new RepositoryError(response.error, response.code);
    if (response.data.kind === 'done') this.applyRemovalOrRename({ type: 'LIST_DELETED', listId }, previous);
    return response.data;
  }

  applyRemovalOrRename(event: Exclude<BoardChangeEvent, TaskChangeEvent>, fallback?: GoogleTaskList): void {
    this.recordChange(event);
    if (event.type === 'TASK_DELETED') {
      this.domBridge.cancelPendingStar(event.taskId);
      this.store.removeTask(event.listId, event.taskId);
      return;
    }
    const listId = event.type === 'LIST_RENAMED' ? event.list.id : event.listId;
    const previous = this.store.getSnapshot().lists.find(list => list.id === listId) ??
      (fallback?.id === listId ? fallback : undefined);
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
    // On the first load keep the already complete, locally edited list and
    // still accept the other lists. A move across lists or an insert into an
    // unloaded list needs a new snapshot, as do ordinary (non-initial) reads.
    const active = this.inFlightRefresh;
    if (active?.progressId && 'listId' in request &&
        (active.readyLists.has(request.listId) || active.newerLists.has(request.listId))) {
      active.newerLists.add(request.listId);
    } else {
      this.inFlightRefresh = null;
    }
    this.listReads.clear();
    this.nativeLoads.clear();
    return response.data;
  }

  private applyRefresh(
    { lists, tasksByList }: AllTasksPayload, changes: BoardChangeEvent[], newerLists: Set<string>, partial = false,
    trace?: LogOperationTrace,
  ): void {
    const processing = trace?.id && new PerformanceTracker();
    const previous = this.store.getSnapshot();
    if (partial || newerLists.size) {
      // Partial responses may provide the list picker before the slow lists
      // finish. Preserve verified metadata and rows already loaded separately.
      const incoming = new Set(lists.map(list => list.id));
      const keep = previous.lists.filter(list => partial || newerLists.has(list.id));
      const known = new Map(keep.map(list => [list.id, list]));
      lists = lists.map(list => ({ ...list, ...known.get(list.id) })).concat(keep.filter(list => !incoming.has(list.id)));
    }
    const starredIds = this.domBridge.collectStarredTaskIds();
    const allTasks: TaskItem[] = [];

    // Replay confirmed changes even on a tab that is still loading its first snapshot.
    for (const event of changes) {
      if (event.type === 'LIST_DELETED') lists = lists.filter(list => list.id !== event.listId);
      if (event.type === 'LIST_RENAMED') {
        lists = lists.map(list => list.id === event.list.id ? { ...list, ...event.list } : list);
      }
    }
    const retained = new Set<string>();
    for (const list of lists) {
      if (newerLists.has(list.id) || (partial && !Object.hasOwn(tasksByList, list.id))) {
        retained.add(list.id);
        continue;
      }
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
    if (retained.size) tasks = tasks.concat(previous.tasks.filter(task => retained.has(task.listId)));
    tasks = this.pendingTransform?.(tasks) ?? tasks;
    if (processing) trace?.step('parse', { durationMs: processing.elapsed(), tasks: tasks.length });
    this.store.replaceAll(lists, tasks, !partial);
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
