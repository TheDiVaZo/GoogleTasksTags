import { i18n, t } from '../i18n/i18n';
import { SettingsStore } from '../settings/SettingsStore';
import type { BackgroundRequest, BackgroundResponse, BoardChangeEvent } from '../shared/messages';
import { AuthError, getAuthToken } from './auth';
import { GoogleTasksApiClient, GoogleTasksApiError } from './googleTasksApi';
import { TagManager } from './TagManager';
import { TaskDeleteQueue } from './TaskDeleteQueue';
import { TaskListService } from './TaskListService';

const apiClient = new GoogleTasksApiClient();
const taskLists = new TaskListService(apiClient);
const deletions = new TaskDeleteQueue();
const tagManager = new TagManager(apiClient, broadcastChanges);
const settingsStore = new SettingsStore();

// Only this extension's Tasks content scripts receive the update. The caller
// already gets its own confirmed task in the response to PATCH_TASK.
function broadcastChanges(event: BoardChangeEvent, senderTabId?: number): void {
  void chrome.tabs.query({}).then(tabs => {
    for (const { id } of tabs) {
      if (id !== undefined && id !== senderTabId) {
        void chrome.tabs.sendMessage(id, event).catch(() => {});
      }
    }
  }).catch(() => {});
}

async function deleteTask(listId: string, taskId: string, etag?: string, senderTabId?: number): Promise<void> {
  await apiClient.deleteTask(listId, taskId, etag);
  tagManager.recordDeletion(listId, taskId);
  broadcastChanges({ type: 'TASK_DELETED', listId, taskId }, senderTabId);
}

settingsStore.startSyncListener();
settingsStore.subscribe((settings) => {
  i18n.setLanguageSetting(settings.language, { includePageLocale: false });
});

let localeInitPromise: Promise<void> | null = null;
function ensureLocaleReady(): Promise<void> {
  if (!localeInitPromise) {
    localeInitPromise = settingsStore
      .load()
      .then((settings) => {
        i18n.setLanguageSetting(settings.language, { includePageLocale: false });
      })
      .catch(() => {
        // Keep auto-detected fallback locale
      });
  }
  return localeInitPromise;
}

async function handleRequest(message: BackgroundRequest, senderTabId?: number): Promise<BackgroundResponse> {
  await ensureLocaleReady();
  try {
    switch (message.type) {
      case 'AUTH_CHECK': {
        await getAuthToken(false);
        return { ok: true, data: { authenticated: true } };
      }
      case 'AUTH_SIGN_IN': {
        await getAuthToken(true);
        return { ok: true, data: { authenticated: true } };
      }
      case 'FETCH_TASK_LISTS':
        return { ok: true, data: await apiClient.listTaskLists() };
      case 'FETCH_ALL_TASKS': {
        // Native list operations bypass the worker's write handlers.
        if (message.force) tagManager.invalidateListMembership();
        const data = await tagManager.fetchVisibleTasks(message.force);
        const lists = await taskLists.identifyDefault(data.lists);
        return { ok: true, data: { ...data, lists } };
      }
      case 'GET_TASK':
        return { ok: true, data: await apiClient.getTask(message.listId, message.taskId) };
      case 'GET_TAGS':
        return { ok: true, data: await tagManager.list(message.refresh) };
      case 'MOVE_TAG':
        return { ok: true, data: await tagManager.move(message.from, message.to, message.names) };
      case 'RESET_TAG_ORDER':
        return { ok: true, data: await tagManager.resetOrder() };
      case 'SET_TAG_COLOR':
        await tagManager.setColor(message.tag, message.color);
        return { ok: true, data: null };
      case 'CHANGE_TAG':
        return { ok: true, data: await tagManager.change(message.from, message.to, message.confirmation) };
      case 'PATCH_TASK': {
        const updated = await apiClient.patchTask(message.listId, message.taskId, message.patch, message.etag);
        await tagManager.recordTask(message.listId, updated);
        broadcastChanges({
          type: 'TASKS_PATCHED',
          changed: [{ listId: message.listId, taskId: message.taskId, task: updated }],
        }, senderTabId);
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
          { title: message.title, notes: message.notes || undefined, due: message.due || undefined },
          message.parentTaskId,
          message.previousTaskId,
        );
        await tagManager.recordTask(message.listId, created);
        return { ok: true, data: created };
      }
      case 'DELETE_TASK': {
        await deleteTask(message.listId, message.taskId, message.etag, senderTabId);
        return { ok: true, data: { deleted: true } };
      }
      case 'SCHEDULE_TASK_DELETE': {
        const deleted = await deletions.schedule(message.token, () =>
          deleteTask(message.listId, message.taskId, message.etag, senderTabId));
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
        broadcastChanges({ type: 'LIST_RENAMED', list }, senderTabId);
        return { ok: true, data: list };
      }
      case 'DELETE_TASK_LIST': {
        const data = await taskLists.delete(message.listId, message.confirmation);
        if (data.kind === 'done') {
          tagManager.invalidateListMembership();
          broadcastChanges({ type: 'LIST_DELETED', listId: message.listId }, senderTabId);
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
    if (
      error instanceof GoogleTasksApiError && [404, 409, 410, 412].includes(error.status) &&
      (message.type === 'GET_TASK' || message.type === 'CREATE_SUBTASK' ||
        message.type === 'CREATE_TASK' || ('etag' in message && message.etag))
    ) {
      return { ok: false, error: t('editor.conflict'), code: 'CONFLICT' };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: detail, code: 'API_ERROR' };
  }
}

chrome.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
  handleRequest(message, sender.tab?.id).then(sendResponse);
  return true;
});
