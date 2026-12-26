import { t } from '../i18n/i18n';
import { bindAccount, type AccountBinding } from '../shared/account';

interface PageState {
  email: string;
  binding?: AccountBinding;
  error?: string;
  pending?: boolean;
}

/** A popup borrows one verified session from the active Tasks document.
 * The content script owns that session, even after this window closes. */
export class PopupAccount {
  private readonly address = document.getElementById('accountEmail')!;
  private readonly gate = document.getElementById('accountGate')!;
  private readonly message = document.getElementById('accountMessage')!;
  private readonly action = document.getElementById('accountAction') as HTMLButtonElement;
  private readonly open = document.getElementById('openTasksBtn')!;
  private readonly content = document.getElementById('popupContent')!;
  private readonly footer = document.getElementById('popupFooter')!;
  private port?: chrome.runtime.Port;
  private binding?: AccountBinding;
  private email = '';
  private timeout?: number;
  private closed = false;

  constructor(private readonly ready: () => void) {}

  async start(): Promise<void> {
    this.open.addEventListener('click', this.openTasks);
    this.action.addEventListener('click', () => {
      if (!this.email) return this.openTasks();
      this.receive({ email: this.email, pending: true });
      try {
        this.port!.postMessage({ type: 'CONNECT_ACCOUNT', email: this.email });
      } catch {
        this.close();
      }
    });
    window.addEventListener('pagehide', () => { this.closed = true; }, { once: true });
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (this.closed) return;
      if (tab?.id === undefined) return this.receive({ email: '' });
      // Calendar hosts Tasks in a child frame. Targeting only frame 0 would miss it.
      this.port = chrome.tabs.connect(tab.id, { name: 'tasktags-popup' });
      this.port.onMessage.addListener(this.receive);
      this.port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (this.binding) this.close();
        else this.receive({ email: '' });
      });
      // Some tabs have content scripts but no active Tasks view.
      this.timeout = window.setTimeout(() => this.receive({ email: '' }), 1500);
    } catch {
      this.receive({ email: '' });
    }
  }

  private readonly openTasks = () => {
    void chrome.tabs.create({ url: 'https://tasks.google.com/' });
  };

  private readonly receive = ({ email, binding, error, pending }: PageState) => {
    if (this.closed) return;
    window.clearTimeout(this.timeout);
    if (this.email && email !== this.email) return this.close();
    if (this.binding) {
      if (!binding || pending || error || binding.sessionId !== this.binding.sessionId ||
          binding.accountId !== this.binding.accountId) this.close();
      return;
    }
    this.email = email;
    this.address.textContent = email;
    this.address.hidden = !email;
    if (email && binding?.accountId && binding.sessionId && !pending && !error) {
      this.binding = binding;
      bindAccount(binding, () => !this.closed && this.binding === binding, this.close);
      this.ready();
      this.gate.hidden = true;
      this.open.hidden = this.content.hidden = this.footer.hidden = false;
      return;
    }
    this.message.textContent = pending ? t('account.checking')
      : error || t(email ? 'auth.banner.title.auth_required' : 'account.unavailable');
    this.action.hidden = !!pending;
    this.action.textContent = t(email ? 'auth.banner.sign_in' : 'account.open');
  };

  private readonly close = () => {
    if (this.closed) return;
    this.closed = true;
    this.binding = undefined;
    this.content.hidden = this.footer.hidden = this.address.hidden = this.gate.hidden = true;
    this.address.textContent = '';
    (document.getElementById('tagDialog') as HTMLDialogElement).close();
    window.close();
  };
}
