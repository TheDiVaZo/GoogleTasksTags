import { i18n, t } from '../i18n/i18n';
import { AccountObserver, type PageAccount } from '../integration/PageAccount';
import { isTasksRoute } from '../integration/PageObserver';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { acceptsEvent, bindAccount, type AccountBinding, type BindRequest } from '../shared/account';
import type { BackgroundResponse } from '../shared/messages';
import { createAuthBanner } from '../ui/AuthBanner';
import { startClientLogging } from '../shared/clientLogging';
import { logger } from '../shared/Logger';

interface App {
  start(): void;
  stop(): void;
}

/** Do not construct stores or editors until we have a verified owner. A new
 * generation gets a fresh app even on A -> B -> A within the same document. */
export class AccountController {
  private readonly observer = new AccountObserver(page => this.activate(page));
  private readonly popups = new Set<chrome.runtime.Port>();
  private page?: PageAccount | null;
  private binding?: AccountBinding;
  private lastOwner?: string;
  private switched = false;
  private app?: App;
  private unbind?: () => void;
  private stopLogging?: () => void;
  private dismiss?: () => void;
  private pending = false;
  private error?: string;

  constructor(private readonly createApp: (switched: boolean) => App) {}

  start(): void {
    chrome.runtime.onConnect.addListener(this.onPopup);
    chrome.runtime.onMessage.addListener(this.onInvalidated);
    this.observer.start();
  }

  stop(): void {
    this.observer.stop();
    this.activate(null);
    chrome.runtime.onConnect.removeListener(this.onPopup);
    chrome.runtime.onMessage.removeListener(this.onInvalidated);
  }

  private activate(page: PageAccount | null, error?: string): void {
    this.stopLogging?.();
    this.stopLogging = undefined;
    this.unbind?.();
    this.unbind = undefined;
    this.app?.stop();
    this.app = undefined;
    this.binding = undefined;
    this.dismiss?.();
    this.dismiss = undefined;
    this.page = page;
    this.pending = false;
    this.error = error;
    i18n.setLanguageSetting('auto', { includePageLocale: true });
    if (page && !error) {
      void this.connect(page, false);
    } else {
      this.publish();
      if (page && error) this.showNotice(page, error);
    }
  }

  private async connect(page: PageAccount, interactive: boolean): Promise<void> {
    if (this.pending || this.binding || !this.observer.isCurrent(page)) return;
    this.dismiss?.();
    this.pending = true;
    this.error = undefined;
    this.publish();
    const request: BindRequest = {
      type: 'BIND_ACCOUNT', sessionId: crypto.randomUUID(), interactive, email: page.email, gaia: page.gaia,
    };
    let reply: BackgroundResponse<AccountBinding>;
    try {
      reply = await chrome.runtime.sendMessage(request);
    } catch {
      reply = { ok: false, code: 'API_ERROR', error: t('service.error.bg_connection') };
    }
    if (!this.observer.isCurrent(page)) {
      if (reply?.ok) void chrome.runtime.sendMessage({ type: 'UNBIND_ACCOUNT', ...reply.data }).catch(() => {});
      return;
    }
    this.pending = false;
    if (!reply?.ok || reply.data.sessionId !== request.sessionId ||
        (page.gaia && page.gaia !== reply.data.accountId)) {
      this.error = !reply || reply.ok ? t('auth.error.account_mismatch')
        : reply.code === 'AUTH_REQUIRED' && !interactive ? t('account.consent') : reply.error;
      this.showNotice(page, this.error, reply && !reply.ok && reply.code === 'CONFIG_ERROR');
    } else {
      this.binding = reply.data;
      this.unbind = bindAccount(reply.data, () => this.observer.isCurrent(page), error => {
        if (this.observer.isCurrent(page)) this.activate(page, error);
      });
      this.stopLogging = startClientLogging('content');
      const changed = this.lastOwner !== undefined && this.lastOwner !== this.binding.accountId;
      logger.info(changed ? 'account.switch' : 'account.connect', 'ready');
      this.lastOwner = this.binding.accountId;
      this.switched ||= changed;
      this.app = this.createApp(this.switched);
      this.app.start();
    }
    this.publish();
  }

  private showNotice(page: PageAccount, message: string, config = false): void {
    const card = createAuthBanner({
      mode: config ? 'config_error' : 'auth_required',
      title: config ? undefined : t('account.connect'),
      message: page.email + '\n' + message,
      onSignIn: () => { void this.connect(page, true); },
      onRetry: () => { void this.connect(page, false); },
    });
    card.classList.add('gtt-account-notice');
    card.setAttribute('role', 'alert');
    const detach = new ThemeAdapter().attach(card);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'gtt-btn gtt-btn-text';
    close.textContent = t('account.close');
    this.dismiss = () => { detach(); card.remove(); };
    close.addEventListener('click', this.dismiss);
    card.querySelector('.gtt-auth-actions')?.append(close);
    document.body.append(card);
  }

  private readonly onInvalidated = (event: AccountBinding & { type: string }): void => {
    if (event.type === 'ACCOUNT_INVALIDATED' && this.page && acceptsEvent(event)) {
      this.activate(this.page, t('auth.error.account_changed'));
    }
  };

  private readonly onPopup = (port: chrome.runtime.Port): void => {
    if (port.name !== 'tasktags-popup' || port.sender?.id !== chrome.runtime.id ||
        port.sender.url !== chrome.runtime.getURL('popup.html') || !isTasksRoute()) return;
    this.popups.add(port);
    port.onDisconnect.addListener(() => this.popups.delete(port));
    port.onMessage.addListener(message => {
      if (message.type === 'CONNECT_ACCOUNT' && this.page && message.email === this.page.email) {
        void this.connect(this.page, true);
      }
    });
    this.publish();
  };

  private publish(): void {
    for (const port of this.popups) {
      try {
        port.postMessage({ email: this.page?.email ?? '', binding: this.binding, error: this.error, pending: this.pending });
      } catch {
        this.popups.delete(port);
      }
    }
  }
}
