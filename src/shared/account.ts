import { t } from '../i18n/i18n';
import type { BackgroundRequest, BackgroundResponse } from './messages';

export interface AccountBinding {
  accountId: string;
  sessionId: string;
}

export interface BindRequest {
  type: 'BIND_ACCOUNT';
  email: string;
  gaia?: string;
  interactive: boolean;
  sessionId: string;
}

export type AccountRequest = BindRequest | ((BackgroundRequest | { type: 'UNBIND_ACCOUNT' }) & AccountBinding);

export function scopedKey(key: string, accountId?: string): string {
  return accountId ? key + '/gaia/' + accountId : key;
}

interface Session {
  binding: AccountBinding;
  current: () => boolean;
  expired: (error: string) => void;
}

// One isolated world per document. The worker always uses explicit account IDs.
let active: Session | undefined;

export function bindAccount(binding: AccountBinding, current: Session['current'], expired: Session['expired']): () => void {
  const session = { binding, current, expired };
  active = session;
  return () => {
    if (active === session) active = undefined;
    void chrome.runtime.sendMessage({ type: 'UNBIND_ACCOUNT', ...binding }).catch(() => {});
  };
}

export function currentAccountId(): string | undefined {
  return active?.binding.accountId;
}

export function acceptsEvent(event: Partial<AccountBinding>): boolean {
  return !!active && active.binding.accountId === event.accountId &&
    active.binding.sessionId === event.sessionId && active.current();
}

type Transport = <T>(request: BackgroundRequest) => Promise<BackgroundResponse<T>>;

/** Capture at construction. Old editors, retries and uploads must never inherit
 * the next page's identity, including when switching back to the same user. */
export function accountSender(transport: Transport = request => chrome.runtime.sendMessage(request)): Transport {
  const session = active;
  const valid = () => active === session && (!session || session.current());
  return async <T>(request: BackgroundRequest): Promise<BackgroundResponse<T>> => {
    const changed = { ok: false, code: 'ACCOUNT_CHANGED', error: t('auth.error.account_changed') } as const;
    if (!valid()) return changed;
    const result = await transport<T>(session ? { ...request, ...session.binding } : request);
    if (!valid()) return changed;
    if (result && !result.ok && (result.code === 'ACCOUNT_CHANGED' || result.code === 'ACCOUNT_MISMATCH')) {
      session?.expired(result.error);
    }
    return result;
  };
}
