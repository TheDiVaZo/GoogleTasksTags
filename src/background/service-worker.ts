import { t } from '../i18n/i18n';
import type { AccountBinding, AccountRequest, BindRequest } from '../shared/account';
import type { AllTasksPayload, BackgroundResponse } from '../shared/messages';
import { createAccountServices } from './AccountServices';
import { AccountSessions, isTasksDocument } from './AccountSessions';
import { AuthError, resolveAccount } from './auth';
import { STATE_KEY } from './SettingsBackend';
import { installSettingsAlarms } from './SettingsSync';
import { LOG_ENTRIES_KEY } from '../shared/LogTypes';
import { watchRuntimeErrors } from '../shared/Logger';
import { LogManager } from './LogManager';

const sessions = new AccountSessions();
const accounts = new Map<string, ReturnType<typeof createAccountServices>>();
const logs = new Map<string, LogManager>();
const validId = (id: string) => /^\d{16,24}$/.test(id);

function logManager(id: string): LogManager {
  let log = logs.get(id);
  if (!log) {
    log = new LogManager(id);
    logs.set(id, log);
  }
  return log;
}

// Global exceptions with ambiguous ownership must not leak between accounts.
if (typeof globalThis.addEventListener === 'function') {
  watchRuntimeErrors(globalThis, () => accounts.size === 1 ? accounts.values().next().value?.logger : undefined);
}

function services(id: string) {
  let context = accounts.get(id);
  if (!context) {
    context = createAccountServices(id, (event, except) => sessions.notify(id, event, except), mode => {
      void sessions.notify(id, { type: 'LOG_MODE_CHANGED', mode }).catch(() => {});
    }, logManager(id));
    accounts.set(id, context);
  }
  return context;
}

function changed(): BackgroundResponse<never> {
  return { ok: false, code: 'ACCOUNT_CHANGED', error: t('auth.error.account_changed') };
}

async function localKeys(): Promise<string[]> {
  const storage = chrome.storage.local;
  return storage.getKeys ? storage.getKeys() : Object.keys(await storage.get(null));
}

function accountIds(keys: string[], name: string): string[] {
  const prefix = name + '/gaia/';
  return keys.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)).filter(validId);
}

// If Google omits GAIA, first try previously connected accounts silently. A
// token used to discover an ID never reaches Tasks, Drive or local storage.
async function identify(request: BindRequest): Promise<string> {
  for (const id of accountIds(await localKeys(), STATE_KEY)) {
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
  const trace = context.logger.startOperation('account.connect');
  try {
    await context.auth.verifyPage(request.email, request.interactive);
    trace.finish();
  } catch (error) {
    trace.fail();
    throw error;
  }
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
  // Only the extension's own account-bound popup may read or configure a log.
  if (message.type === 'DIAGNOSTICS' && sender.url !== chrome.runtime.getURL('popup.html')) return changed();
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

function syncAccounts(force = false, prune = false): void {
  void localKeys().then(keys => {
    const jobs = accountIds(keys, STATE_KEY).map(id => services(id).sync.sync(force));
    if (prune) {
      for (const id of accountIds(keys, LOG_ENTRIES_KEY)) jobs.push(logManager(id).prune());
    }
    return Promise.allSettled(jobs);
  }).catch(() => {});
}

function maintenance(): void {
  syncAccounts(false, true);
}
installSettingsAlarms(maintenance);
chrome.runtime.onStartup.addListener(maintenance);
chrome.runtime.onInstalled.addListener(() => syncAccounts());
chrome.tabs.onRemoved.addListener(id => { void sessions.removeTab(id); });
chrome.identity.onSignInChanged.addListener(({ id }, signedIn) => {
  if (signedIn) return;
  const context = accounts.get(id);
  if (context) context.dispose();
  else logManager(id).dispose();
  accounts.delete(id);
  logs.delete(id);
  void sessions.notify(id, { type: 'ACCOUNT_INVALIDATED' });
});
chrome.permissions.onRemoved.addListener(() => {
  for (const context of accounts.values()) {
    context.attachments.reset();
    context.sync.revokeDrive();
  }
  syncAccounts(true);
});
