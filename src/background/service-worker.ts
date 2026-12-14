import { i18n, t } from '../i18n/i18n';
import { TagParser } from '../domain/TagParser';
import { SettingsStore } from '../settings/SettingsStore';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import { AuthError, getAuthToken } from './auth';
import { GoogleTasksApiClient, GoogleTasksApiError } from './googleTasksApi';
import { TagManager } from './TagManager';

const apiClient = new GoogleTasksApiClient();
const tagManager = new TagManager(apiClient, event => {
  void chrome.tabs.query({}).then(tabs => {
    for (const tab of tabs) {
      if (tab.id !== undefined) {
        // Only tabs with our Tasks content script can receive the event.
        void chrome.tabs.sendMessage(tab.id, event).catch(() => {});
      }
    }
  });
});
const settingsStore = new SettingsStore();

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

async function handleRequest(message: BackgroundRequest): Promise<BackgroundResponse> {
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
        const data = await tagManager.fetchVisibleTasks();
        return { ok: true, data };
      }
      case 'GET_TASK':
        return { ok: true, data: await apiClient.getTask(message.listId, message.taskId) };
      case 'GET_TAGS':
        return { ok: true, data: await tagManager.list(message.refresh) };
      case 'SET_TAG_COLOR':
        await tagManager.setColor(message.tag, message.color);
        return { ok: true, data: null };
      case 'CHANGE_TAG':
        return { ok: true, data: await tagManager.change(message.from, message.to, message.confirmation) };
      case 'PATCH_TASK': {
        const updated = await apiClient.patchTask(message.listId, message.taskId, message.patch, message.etag);
        if (message.patch.notes !== undefined && !updated.parent) {
          await tagManager.remember(TagParser.extractTags(updated.notes)).catch(() => {});
        }
        return { ok: true, data: updated };
      }
      case 'CREATE_TASK': {
        const created = await apiClient.createTask(message.listId, message.task);
        await tagManager.remember(TagParser.extractTags(created.notes)).catch(() => {});
        return { ok: true, data: created };
      }
      case 'CREATE_SUBTASK': {
        const created = await apiClient.createTask(
          message.listId,
          { title: message.title, notes: message.notes || undefined, due: message.due || undefined },
          message.parentTaskId,
          message.previousTaskId,
        );
        return { ok: true, data: created };
      }
      case 'DELETE_TASK': {
        await apiClient.deleteTask(message.listId, message.taskId, message.etag);
        return { ok: true, data: { deleted: true } };
      }
      case 'MOVE_TASK': {
        const moved = await apiClient.moveTask(
          message.sourceListId,
          message.taskId,
          message.destinationListId,
          message.etag,
        );
        return { ok: true, data: moved };
      }
      case 'CREATE_TASK_LIST': {
        const createdList = await apiClient.createTaskList(message.title);
        return { ok: true, data: createdList };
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

chrome.runtime.onMessage.addListener((message: BackgroundRequest, _sender, sendResponse) => {
  handleRequest(message).then(sendResponse);
  return true;
});
