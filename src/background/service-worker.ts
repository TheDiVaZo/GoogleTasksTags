import { i18n, t } from '../i18n/i18n';
import { SettingsStore } from '../settings/SettingsStore';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import { AuthError, getAuthToken } from './auth';
import { GoogleTasksApiClient } from './googleTasksApi';

const apiClient = new GoogleTasksApiClient();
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
      case 'FETCH_ALL_TASKS': {
        const data = await apiClient.fetchAllTasks();
        return { ok: true, data };
      }
      case 'PATCH_TASK': {
        const updated = await apiClient.patchTask(message.listId, message.taskId, message.patch);
        return { ok: true, data: updated };
      }
      case 'CREATE_SUBTASK': {
        const created = await apiClient.createSubtask(
          message.listId,
          message.parentTaskId,
          message.title,
          message.notes,
          message.due,
        );
        return { ok: true, data: created };
      }
      case 'DELETE_TASK': {
        await apiClient.deleteTask(message.listId, message.taskId);
        return { ok: true, data: { deleted: true } };
      }
      case 'MOVE_TASK': {
        const moved = await apiClient.moveTask(
          message.sourceListId,
          message.taskId,
          message.destinationListId,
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
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: detail, code: 'API_ERROR' };
  }
}

chrome.runtime.onMessage.addListener((message: BackgroundRequest, _sender, sendResponse) => {
  handleRequest(message).then(sendResponse);
  return true;
});
