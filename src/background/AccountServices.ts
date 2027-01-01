import { t } from '../i18n/i18n';
import { SettingsSync } from './SettingsSync';
import { SettingsRepository } from '../settings/SettingsRepository';
import {
  validSubtaskMove, type AllTasksPayload, type BackgroundRequest, type BackgroundResponse,
  type BoardChangeEvent, type TaskDeleteTarget, type TaskUpdate,
} from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';
import { AuthError, AccountAuth } from './auth';
import { GoogleTasksApiClient, GoogleTasksApiError } from './googleTasksApi';
import { TagManager } from './TagManager';
import { TaskDeleteQueue } from './TaskDeleteQueue';
import { deletionEvent, type DeleteEvent } from '../shared/deleteDiagnostics';
import { Logger, type LogOperationTrace } from '../shared/Logger';
import { DEFAULT_LOG_SETTINGS, type LogMode } from '../shared/LogTypes';
import { sanitizeLogEntry } from '../shared/LogSanitizer';
import { LogManager } from './LogManager';
import { requestOperation } from './requestLog';
import { TaskListService } from './TaskListService';
import { TaskLoadBatch } from './TaskLoadBatch';
import { AttachmentBackend } from './AttachmentBackend';

/** All caches, confirmations, queued mutations and credentials share one immutable owner. */
export function createAccountServices(
  id: string, broadcastChanges: (event: BoardChangeEvent, senderTabId?: number) => Promise<void>,
  modeChanged?: (mode: LogMode) => void,
  logs = new LogManager(id),
) {
  const logger = new Logger();
  const disconnect = logger.connect(entry => logs.record(entry), 'worker');
  void logs.mode().then(mode => logger.setMode(mode)).catch(() =>
    logger.setMode({ settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 }));
  const auth = new AccountAuth(id);
  const apiClient = new GoogleTasksApiClient(auth, logger);
  const taskLists = new TaskListService(apiClient);
  const deletions = new TaskDeleteQueue();
  const attachments = new AttachmentBackend(auth);
  const sync = new SettingsSync(auth, logger);
  const tagManager = new TagManager(apiClient, broadcastChanges, new SettingsRepository([], sync.store, id));

  async function recordChange(
    message: Extract<BackgroundRequest, { type: 'PATCH_TASK' | 'MOVE_SUBTASK' | 'CREATE_SUBTASK' }>,
    task: GoogleTaskRaw,
    senderTabId?: number,
  ): Promise<void> {
    const { listId } = message;
    await tagManager.recordTask(listId, task);
    const update: TaskUpdate = { listId, taskId: 'taskId' in message ? message.taskId : task.id, task };
    if (message.type === 'CREATE_SUBTASK') update.created = true;
    // Dispatch before the editor can issue the next write, e.g. a completion
    // patch for a newly inserted subtask. Other tabs need not acknowledge it.
    await broadcastChanges({ type: 'TASKS_PATCHED', changed: [update] }, senderTabId);
  }

  function deleteTask(target: TaskDeleteTarget, senderTabId?: number): Promise<void> {
    const { listId, taskId, trace } = target;
    const event: DeleteEvent | undefined = trace
      ? (stage, status) => deletionEvent(logger, trace, stage, status, target.subtask)
      : undefined;
    event?.('queued');
    return deletions.run(listId, async () => {
      try {
        await apiClient.deleteTask(target, event);
      } catch (error) {
        event?.(error instanceof AuthError ? 'auth' : 'failed');
        throw error;
      }
      tagManager.recordDeletion(listId, taskId);
      void broadcastChanges({ type: 'TASK_DELETED', listId, taskId }, senderTabId);
    });
  }

  async function handleRequest(
    message: BackgroundRequest, senderTabId?: number, progress?: (batch: AllTasksPayload) => void,
  ): Promise<BackgroundResponse> {
    const operation = requestOperation(message);
    const trace = operation && logger.startOperation(operation, {}, message.traceId);
    const response = await execute(message, senderTabId, progress, trace);
    if (response.ok) trace?.finish();
    else trace?.fail();
    return response;
  }

  async function execute(
    message: BackgroundRequest, senderTabId?: number, progress?: (batch: AllTasksPayload) => void,
    trace?: LogOperationTrace,
  ): Promise<BackgroundResponse> {
    try {
      // Preserve user activation for chrome.permissions.request, including clicks from a content script.
      if (message.type === 'ATTACHMENT' && message.action === 'authorize') {
        return { ok: true, data: await attachments.handle(message) };
      }
      if (message.type === 'AUTH_SIGN_IN') {
        const { drive } = await auth.signInWithSync();
        void sync.sync(true);
        return { ok: true, data: { authenticated: true, drive } };
      }
      switch (message.type) {
        case 'LOG_EVENTS':
          if (Array.isArray(message.entries)) {
            for (const raw of message.entries.slice(0, 100)) {
              const entry = sanitizeLogEntry(raw);
              if (entry) logs.record(entry);
            }
          }
          return { ok: true, data: null };
        case 'LOG_MODE':
          return { ok: true, data: await logs.mode() };
        case 'DIAGNOSTICS': {
          const state = await logs.command(message);
          if (message.action !== 'read') {
            const mode = { settings: state.settings, recordingUntil: state.recordingUntil };
            logger.setMode(mode);
            modeChanged?.(mode);
          }
          return { ok: true, data: state };
        }
        case 'ATTACHMENT':
          return { ok: true, data: await attachments.handle(message) };
        case 'AUTH_CHECK': {
          await auth.getAuthToken(false);
          return { ok: true, data: { authenticated: true } };
        }
        case 'SETTINGS_INIT':
          await sync.store.ready();
          return { ok: true, data: null };
        case 'SETTINGS_WRITE':
          await sync.store.write(message);
          return { ok: true, data: null };
        case 'SYNC_SETTINGS':
          void sync.sync(message.force);
          return { ok: true, data: null };
        case 'FETCH_TASK_LISTS': {
          taskLists.preloadDefault();
          return { ok: true, data: await taskLists.identifyDefault(await apiClient.listTaskLists()) };
        }
        case 'FETCH_LIST_TASKS': {
          const rows = await apiClient.listTasks(message.listId, false, undefined, message.traceId);
          return { ok: true, data: rows };
        }
        case 'FETCH_ALL_TASKS': {
          // Native list operations bypass the worker's write handlers.
          if (message.force) tagManager.invalidateListMembership();
          taskLists.preloadDefault();
          const batch = progress && new TaskLoadBatch(data => {
            // The picker and the default-list alias need the same verified
            // metadata as the final board, even while other lists paginate.
            void taskLists.identifyDefault(data.lists).then(lists => progress({ ...data, lists }));
          });
          try {
            const data = await tagManager.fetchVisibleTasks(message.force, batch?.add, trace?.id);
            const lists = await taskLists.identifyDefault(data.lists);
            return { ok: true, data: { ...data, lists } };
          } finally {
            batch?.stop();
          }
        }
        case 'GET_TASK':
          return { ok: true, data: await apiClient.getTask(message.listId, message.taskId) };
        case 'GET_TAGS':
          return { ok: true, data: await tagManager.list(message.refresh) };
        case 'MOVE_TAG':
          return { ok: true, data: await tagManager.move(message.from, message.to, message.names) };
        case 'RESET_TAG_ORDER':
          return { ok: true, data: await tagManager.resetOrder() };
        case 'CREATE_TAG':
          await tagManager.create(message.tag, message.color);
          return { ok: true, data: null };
        case 'SET_TAG_COLOR':
          await tagManager.setColor(message.tag, message.color);
          return { ok: true, data: null };
        case 'CHANGE_TAG':
          return { ok: true, data: await tagManager.change(message.from, message.to, message.confirmation) };
        case 'PATCH_TASK': {
          const updated = await apiClient.patchTask(message.listId, message.taskId, message.patch, message.etag);
          await recordChange(message, updated, senderTabId);
          return { ok: true, data: updated };
        }
        case 'CREATE_TASK': {
          const created = await apiClient.createTask(message.listId, message.task);
          await tagManager.recordTask(message.listId, created);
          return { ok: true, data: created };
        }
        case 'CREATE_SUBTASK': {
          const created = await apiClient.createTask(
            message.listId,
            message.task,
            message.parentTaskId,
            message.previousTaskId,
          );
          await recordChange(message, created, senderTabId);
          return { ok: true, data: created };
        }
        case 'MOVE_SUBTASK': {
          const { listId, taskId, parentTaskId, previousTaskId, etag } = message;
          if (!validSubtaskMove(listId, taskId, parentTaskId, previousTaskId)) {
            return { ok: false, error: t('editor.conflict'), code: 'CONFLICT' };
          }
          const moved = await apiClient.moveSubtask(listId, taskId, parentTaskId, previousTaskId, etag);
          if (moved.id !== taskId || moved.parent !== parentTaskId || moved.hidden || moved.deleted) {
            return { ok: false, error: t('editor.conflict'), code: 'CONFLICT' };
          }
          await recordChange(message, moved, senderTabId);
          return { ok: true, data: moved };
        }
        case 'DELETE_TASK': {
          await deleteTask(message, senderTabId);
          return { ok: true, data: { deleted: true } };
        }
        case 'SCHEDULE_TASK_DELETE': {
          if (message.trace) deletionEvent(logger, message.trace, 'pending', undefined, message.subtask);
          const deleted = await deletions.schedule(message.token, () => deleteTask(message, senderTabId));
          return { ok: true, data: { deleted } };
        }
        case 'CANCEL_TASK_DELETE':
          return { ok: true, data: { cancelled: deletions.cancel(message.token) } };
        case 'MOVE_TASK': {
          const moved = await apiClient.moveTask(
            message.sourceListId,
            message.taskId,
            message.destinationListId,
            message.etag,
          );
          await tagManager.recordTask(message.destinationListId, moved, {
            listId: message.sourceListId, taskId: message.taskId,
          });
          return { ok: true, data: moved };
        }
        case 'CREATE_TASK_LIST': {
          const createdList = await apiClient.createTaskList(message.title);
          tagManager.invalidateVisible();
          return { ok: true, data: { ...createdList, isDefault: false } };
        }
        case 'RENAME_TASK_LIST': {
          const list = await taskLists.rename(message.listId, message.title, message.nextTitle);
          tagManager.invalidateVisible();
          void broadcastChanges({ type: 'LIST_RENAMED', list }, senderTabId);
          return { ok: true, data: list };
        }
        case 'DELETE_TASK_LIST': {
          const data = await taskLists.delete(message.listId, message.confirmation);
          if (data.kind === 'done') {
            tagManager.invalidateListMembership();
            void broadcastChanges({ type: 'LIST_DELETED', listId: message.listId }, senderTabId);
          }
          return { ok: true, data };
        }
        default: {
          return { ok: false, error: t('service.error.unknown_request'), code: 'API_ERROR' };
        }
      }
    } catch (error) {
      if (error instanceof AuthError) {
        return { ok: false, error: error.message, code: error.code };
      }
      if (error instanceof GoogleTasksApiError && (error.status === 400 || error.status === 422)) {
        const fields = message.type === 'PATCH_TASK' ? message.patch :
          message.type === 'CREATE_SUBTASK' || message.type === 'CREATE_TASK' ? message.task : undefined;
        if (fields?.deadline) {
          return { ok: false, error: t('service.error.deadline_rejected'), code: 'DEADLINE_REJECTED' };
        }
      }
      if (
        error instanceof GoogleTasksApiError && [404, 409, 410, 412].includes(error.status) &&
        (message.type === 'GET_TASK' || message.type === 'CREATE_SUBTASK' || message.type === 'MOVE_SUBTASK' ||
          message.type === 'CREATE_TASK' || ('etag' in message && message.etag))
      ) {
        return { ok: false, error: t('editor.conflict'), code: 'CONFLICT' };
      }
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, error: detail, code: 'API_ERROR' };
    }
  }

  function dispose(): void {
    auth.invalidate();
    disconnect();
    logs.dispose();
    sync.dispose();
    tagManager.invalidateAccount();
    attachments.reset();
  }

  return { auth, sync, attachments, logger, handleRequest, dispose };
}
