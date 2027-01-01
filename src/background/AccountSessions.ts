import type { AccountBinding } from '../shared/account';
import type { BoardChangeEvent } from '../shared/messages';
import type { LogMode } from '../shared/LogTypes';

type Sender = chrome.runtime.MessageSender;
type AccountEvent = BoardChangeEvent | { type: 'ACCOUNT_INVALIDATED' } | { type: 'LOG_MODE_CHANGED'; mode: LogMode };
interface Client extends AccountBinding {
  tabId: number;
  documentId: string;
  frameId: number;
}

const PREFIX = 'gtt_session/';

export function isTasksDocument(sender: Sender): boolean {
  return sender.id === chrome.runtime.id && sender.url?.startsWith('https://tasks.google.com/') === true &&
    sender.tab?.id !== undefined && sender.frameId !== undefined && !!sender.documentId;
}

function fromDocument(client: Client, sender: Sender): boolean {
  return isTasksDocument(sender) && client.tabId === sender.tab?.id &&
    client.frameId === sender.frameId && client.documentId === sender.documentId;
}

/** MV3 can suspend the worker between two edits. Only the extension's trusted
 * contexts can read storage.session. No tokens or addresses are stored here. */
export class AccountSessions {
  private readonly clients = new Map<string, Client>();
  private restored?: Promise<void>;

  private async readClients() {
    const storage = chrome.storage.session;
    // Resuming after suspension must not deserialize thousands of recorded events.
    if (!storage.getKeys) return storage.get(null);
    const keys = (await storage.getKeys()).filter(key => key.startsWith(PREFIX));
    return keys.length ? storage.get(keys) : {};
  }

  private restore(): Promise<void> {
    return this.restored ??= this.readClients().then(entries => {
      for (const [key, value] of Object.entries(entries)) {
        const client = value as Client;
        if (key.startsWith(PREFIX) && key === PREFIX + client?.sessionId) {
          this.clients.set(client.sessionId, client);
        }
      }
    }).catch(error => {
      this.restored = undefined;
      throw error;
    });
  }

  async register(binding: AccountBinding, sender: Sender): Promise<void> {
    await this.restore();
    if (this.clients.has(binding.sessionId)) throw new Error('Duplicate session');
    const client: Client = {
      ...binding, documentId: sender.documentId!, frameId: sender.frameId!, tabId: sender.tab!.id!,
    };
    this.clients.set(client.sessionId, client);
    try {
      await chrome.storage.session.set({ [PREFIX + client.sessionId]: client });
    } catch (error) {
      this.clients.delete(client.sessionId);
      throw error;
    }
  }

  matches(binding: AccountBinding, sender: Sender, allowPopup: boolean): boolean {
    const client = this.clients.get(binding.sessionId);
    if (!client || binding.accountId !== client.accountId) return false;
    return fromDocument(client, sender) || (allowPopup && sender.id === chrome.runtime.id &&
      sender.url === chrome.runtime.getURL('popup.html'));
  }

  async resume(): Promise<void> {
    await this.restore();
  }

  remove(sessionId: string): Promise<void> {
    this.clients.delete(sessionId);
    return chrome.storage.session.remove(PREFIX + sessionId);
  }

  async removeTab(tabId: number): Promise<void> {
    await this.restore();
    for (const client of this.clients.values()) {
      if (client.tabId === tabId) void this.remove(client.sessionId);
    }
  }

  async notify(accountId: string, event: AccountEvent, exceptTab?: number): Promise<void> {
    // A notification failure cannot undo an operation Google has accepted.
    await this.restore().catch(() => {});
    for (const client of this.clients.values()) {
      if (client.accountId !== accountId || client.tabId === exceptTab) continue;
      const { tabId, documentId, sessionId } = client;
      void chrome.tabs.sendMessage(tabId, { ...event, accountId, sessionId }, { documentId }).catch(() => {});
      if (event.type === 'ACCOUNT_INVALIDATED') void this.remove(sessionId);
    }
  }
}
