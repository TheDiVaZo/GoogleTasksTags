import { isTasksRoute } from './PageObserver';

export interface PageAccount {
  email: string;
  gaia?: string;
  /** Optional bootstrap slot, used only to detect an unfinished SPA navigation. */
  slot?: string;
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

const META = 'meta[name="og-profile-acct"]';
const SOURCES = '#TasksApp, ' + META + ', script:not([src])';

/** Match only Google's JSON bootstrap assignment. Treat all other JavaScript as opaque. */
function* configs(doc: Document): Generator<Record<string, unknown>> {
  for (const script of doc.querySelectorAll('script:not([src])')) {
    const body = script.textContent ?? '';
    const prefix = /^\s*(?:window\.)?WIZ_global_data\s*=\s*/.exec(body);
    if (!prefix) continue;
    try {
      const value: unknown = JSON.parse(body.slice(prefix[0].length).trim().replace(/;$/, ''));
      if (value && typeof value === 'object' && !Array.isArray(value)) yield value as Record<string, unknown>;
    } catch {
      // The worker can verify an email even if the bootstrap format changes.
    }
  }
}

/** Read the Tasks document itself, including when it runs inside Calendar. */
export function readPageAccount(doc: Document = document): PageAccount | null {
  const roots = doc.querySelectorAll('#TasksApp');
  if (roots.length !== 1) return null;
  const email = normalizeEmail(roots[0]!.getAttribute('data-email'));
  if (!email) return null;
  for (const meta of doc.querySelectorAll(META)) {
    if (normalizeEmail(meta.getAttribute('content')) !== email) return null;
  }
  let gaia: string | undefined;
  let slot: string | undefined;
  for (const config of configs(doc)) {
    const owner = normalizeEmail(config.oPEP7c);
    if (!owner) continue;
    if (owner !== email) return null;
    if (typeof config.QrtxK === 'string' && /^\d{1,5}$/.test(config.QrtxK)) {
      if (slot !== undefined && slot !== config.QrtxK) return null;
      slot = config.QrtxK;
    }
    for (const value of [config.S06Grb, config.W3Yyqf, config.qDCSke]) {
      if (typeof value !== 'string' || !/^\d{16,24}$/.test(value)) continue;
      if (gaia && gaia !== value) return null;
      gaia = value;
    }
  }
  return { email, ...(gaia && { gaia }), ...(slot !== undefined && { slot }) };
}

function sourceChanged(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (record.type === 'attributes') {
    if (record.attributeName === 'src') return target?.localName === 'script';
    if (record.attributeName === 'name' || record.attributeName === 'content') {
      return target?.localName === 'meta' && (target.matches(META) || record.oldValue === 'og-profile-acct');
    }
    return target?.id === 'TasksApp' || record.oldValue === 'TasksApp';
  }
  if (target?.localName === 'script') return true;
  if (record.type === 'characterData') return false;
  if (target?.closest('.gtt-root, .gtt-editor')) return false;
  return [...record.addedNodes, ...record.removedNodes].some(node =>
    node instanceof Element && (node.matches(SOURCES) || node.querySelector(SOURCES)));
}

/** A numeric URL slot signals a transition. It can never authenticate a user. */
function accountHint(url: URL, account: PageAccount): string | null {
  const slot = /^\/u\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
  const user = url.searchParams.get('authuser')?.trim().toLowerCase();
  if (user?.includes('@') && user !== account.email) return null;
  const number = user && !user.includes('@') ? user : undefined;
  if (slot && number && slot !== number) return null;
  const explicit = slot ?? number;
  if (explicit && account.slot && account.slot !== explicit) return null;
  return explicit ?? '0';
}

/** Each successful activation owns a fresh object, including a return to the
 * same account after navigating away or restoring from the back/forward cache. */
export class AccountObserver {
  private observer?: MutationObserver;
  private timer?: number;
  private current?: PageAccount | null;
  private previous?: { hint: string; email: string };
  private href = '';
  private suspended = false;

  constructor(private readonly callback: (account: PageAccount | null) => void) {}

  start(): void {
    if (this.observer) return;
    this.observer = new MutationObserver(this.onMutations);
    this.observer.observe(document, {
      childList: true, subtree: true, characterData: true, attributeOldValue: true,
      attributeFilter: ['id', 'data-email', 'name', 'content', 'src'],
    });
    window.navigation?.addEventListener('currententrychange', this.check);
    window.addEventListener('popstate', this.check);
    window.addEventListener('hashchange', this.check);
    window.addEventListener('focus', this.check);
    window.addEventListener('pagehide', this.hide);
    window.addEventListener('pageshow', this.show);
    document.addEventListener('visibilitychange', this.check);
    // Fallback for History API calls made outside our isolated world.
    this.timer = window.setInterval(this.checkUrl, 500);
    this.check();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    window.navigation?.removeEventListener('currententrychange', this.check);
    window.removeEventListener('popstate', this.check);
    window.removeEventListener('hashchange', this.check);
    window.removeEventListener('focus', this.check);
    window.removeEventListener('pagehide', this.hide);
    window.removeEventListener('pageshow', this.show);
    document.removeEventListener('visibilitychange', this.check);
    window.clearInterval(this.timer);
    this.current = undefined;
    this.previous = undefined;
    this.suspended = false;
  }

  isCurrent(account: PageAccount): boolean {
    if (!this.observer || this.current !== account) return false;
    // A write can run in the same event as an account switch, before the next microtask.
    this.onMutations(this.observer.takeRecords());
    return this.current === account;
  }

  private readonly onMutations = (records: MutationRecord[]) => {
    if (records.some(sourceChanged)) this.check();
    else this.checkUrl();
  };

  private readonly checkUrl = () => {
    if (this.href !== window.location.href) this.check();
  };

  private readonly hide = () => {
    this.suspended = true;
    this.check();
  };

  private readonly show = () => {
    this.suspended = false;
    this.check();
  };

  private readonly check = () => {
    if (!this.observer) return;
    this.href = window.location.href;
    const url = new URL(this.href);
    let account = !this.suspended && isTasksRoute(url) ? readPageAccount() : null;
    if (account) {
      const hint = accountHint(url, account);
      // Navigation can precede replacement of the Tasks document. Keep the
      // previous address blocked until the DOM catches up or navigation reverses.
      const pending = this.previous && hint !== this.previous.hint && account.email === this.previous.email;
      if (!hint || (pending && hint !== account.slot)) account = null;
      else this.previous = { hint, email: account.email };
    }
    if (this.current === account ||
        (account && this.current?.email === account.email && this.current.gaia === account.gaia)) return;
    this.current = account;
    this.callback(account);
  };
}
