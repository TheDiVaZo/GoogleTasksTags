import { t } from '../i18n/i18n';
import type { AccountBinding, AccountRequest, BindRequest } from '../shared/account';
import type { AllTasksPayload, BackgroundResponse } from '../shared/messages';
import { createAccountServices } from './AccountServices';
import { AccountSessions, isTasksDocument } from './AccountSessions';
import { AuthError, resolveAccount } from './auth';
import { STATE_KEY } from './SettingsBackend';
import { installSettingsAlarms } from './SettingsSync';

const sessions = new AccountSessions();
const accounts = new Map<string, ReturnType<typeof createAccountServices>>();
const validId = (id: string) => /^\d{16,24}$/.test(id);

function services(id: string) {
  let context = accounts.get(id);
  if (!context) {
    context = createAccountServices(id, (event, except) => sessions.notify(id, event, except));
    accounts.set(id, context);
  }
  return context;
}

function changed(): BackgroundResponse<never> {
  return { ok: false, code: 'ACCOUNT_CHANGED', error: t('auth.error.account_changed') };
}

async function knownIds(): Promise<Set<string>> {
  const keys = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() :
    Object.keys(await chrome.storage.local.get(null));
  const prefix = STATE_KEY + '/gaia/';
  return new Set(keys.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)).filter(validId));
}

// If Google omits GAIA, first try previously connected accounts silently. A
// token used to discover an ID never reaches Tasks, Drive or local storage.
async function identify(request: BindRequest): Promise<string> {
  for (const id of await knownIds()) {
    try {
      await services(id).auth.verifyPage(request.email, false);
      return id;
    } catch (error) {
      if (!(error instanceof AuthError) || error.code === 'CONFIG_ERROR') throw error;
    }
  }
  return resolveAccount(request.email, request.interactive);
}

async function connect(request: BindRequest, sender: chrome.runtime.MessageSender): Promise<BackgroundResponse<AccountBinding>> {
  if (!isTasksDocument(sender) || !/^[0-9a-f-]{36}$/.test(request.sessionId)) return changed();
  const id = request.gaia ?? await identify(request);
  if (!validId(id)) return changed();
  const context = services(id);
  await context.auth.verifyPage(request.email, request.interactive);
  const binding = { accountId: id, sessionId: request.sessionId };
  if (accounts.get(id) !== context) return changed();
  await sessions.register(binding, sender);
  if (accounts.get(id) !== context) {
    await sessions.remove(binding.sessionId);
    return changed();
  }
  void context.sync.sync(request.interactive);
  return { ok: true, data: binding };
}

async function route(message: AccountRequest, sender: chrome.runtime.MessageSender): Promise<BackgroundResponse> {
  if (message.type === 'BIND_ACCOUNT') return connect(message, sender);
  const allowPopup = message.type !== 'UNBIND_ACCOUNT';
  if (!message.accountId || !message.sessionId) return changed();
  // Preserve user activation for optional permissions on the warm worker path.
  if (!sessions.matches(message, sender, allowPopup)) {
    await sessions.resume();
    if (!sessions.matches(message, sender, allowPopup)) return changed();
  }
  if (message.type === 'UNBIND_ACCOUNT') {
    await sessions.remove(message.sessionId);
    return { ok: true, data: null };
  }
  const context = services(message.accountId);
  const tabId = sender.tab?.id;
  const progress = message.type === 'FETCH_ALL_TASKS' && message.progressId && tabId !== undefined
    ? (data: AllTasksPayload) => {
      // Only the initiating document may render an intermediate snapshot.
      if (accounts.get(message.accountId) !== context || !sessions.matches(message, sender, false)) return;
      void chrome.tabs.sendMessage(tabId, {
        type: 'TASK_LISTS_READY', progressId: message.progressId, ...data,
        accountId: message.accountId, sessionId: message.sessionId,
      }, { documentId: sender.documentId }).catch(() => {});
    } : undefined;
  const result = await context.handleRequest(message, tabId, progress);
  if (!sessions.matches(message, sender, true) || accounts.get(message.accountId) !== context) return changed();
  return result;
}

chrome.runtime.onMessage.addListener((message: AccountRequest, sender, sendResponse) => {
  void route(message, sender).catch((error): BackgroundResponse => error instanceof AuthError
    ? { ok: false, error: error.message, code: error.code }
    : { ok: false, error: t('service.error.bg_connection'), code: 'API_ERROR' }).then(sendResponse);
  return true;
});

function syncAccounts(force = false): void {
  void knownIds().then(ids => Promise.allSettled([...ids].map(id => services(id).sync.sync(force)))).catch(() => {});
}

installSettingsAlarms(syncAccounts);
chrome.runtime.onStartup.addListener(syncAccounts);
chrome.runtime.onInstalled.addListener(() => syncAccounts());
chrome.tabs.onRemoved.addListener(id => { void sessions.removeTab(id); });
chrome.identity.onSignInChanged.addListener(({ id }, signedIn) => {
  if (signedIn) return;
  accounts.get(id)?.dispose();
  accounts.delete(id);
  void sessions.notify(id, { type: 'ACCOUNT_INVALIDATED' });
});
chrome.permissions.onRemoved.addListener(() => {
  for (const context of accounts.values()) {
    context.attachments.reset();
    context.sync.revokeDrive();
  }
  syncAccounts(true);
});
