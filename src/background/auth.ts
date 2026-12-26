import { t } from '../i18n/i18n';

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: 'AUTH_REQUIRED' | 'CONFIG_ERROR' | 'ACCOUNT_MISMATCH',
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

const USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
const VERIFY_TTL = 60_000;
export const USERINFO_SCOPES = ['openid', 'https://www.googleapis.com/auth/userinfo.email'] as const;
const PLACEHOLDER_CLIENT_ID = 'YOUR_GOOGLE_OAUTH_CLIENT_ID';
export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
export const ATTACHMENT_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_ORIGIN = 'https://www.googleapis.com/*';

function ensureOAuthConfigured(): void {
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest.oauth2?.client_id ?? '';
  if (!clientId || clientId.includes(PLACEHOLDER_CLIENT_ID)) {
    throw new AuthError(t('auth.error.config_missing'), 'CONFIG_ERROR');
  }
}

export async function requestDriveOrigin(): Promise<boolean> {
  try {
    return await chrome.permissions.request({ origins: [DRIVE_ORIGIN] });
  } catch {
    // Missing user activation or a browser policy must not prevent Tasks sign-in.
    return false;
  }
}

export async function hasDriveOrigin(): Promise<boolean> {
  return chrome.permissions.contains({ origins: [DRIVE_ORIGIN] });
}

async function authorize(details: chrome.identity.TokenDetails): Promise<{ token: string; grantedScopes?: string[] }> {
  ensureOAuthConfigured();

  try {
    const { token, grantedScopes } = await chrome.identity.getAuthToken(details);
    if (!token) {
      throw new AuthError(t('auth.error.required'), 'AUTH_REQUIRED');
    }
    return { token, grantedScopes };
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new AuthError(t('auth.error.required_detail', { detail }), 'AUTH_REQUIRED');
  }
}

async function singleScopeToken(scope: string, interactive: boolean): Promise<string> {
  const { token, grantedScopes } = await authorize({ interactive, scopes: [scope] });
  if (grantedScopes && !grantedScopes.includes(scope)) {
    throw new AuthError(t('auth.error.required'), 'AUTH_REQUIRED');
  }
  return token;
}

export function getAuthToken(interactive: boolean): Promise<string> {
  return singleScopeToken(TASKS_SCOPE, interactive);
}

export function getDriveToken(): Promise<string> {
  return singleScopeToken(DRIVE_SCOPE, false);
}

/** Request file access separately, and only on a user-initiated attachment action. */
export async function getAttachmentToken(interactive = false): Promise<string> {
  ensureOAuthConfigured();
  const allowed = interactive ? await requestDriveOrigin() : await hasDriveOrigin();
  if (!allowed) throw new AuthError(t('attachment.error.permission'), 'AUTH_REQUIRED');
  return singleScopeToken(ATTACHMENT_SCOPE, interactive);
}

export async function signInWithSync(): Promise<{ drive: boolean }> {
  ensureOAuthConfigured();
  // The host permission request must run in the original click handler's turn.
  if (!await requestDriveOrigin()) {
    await getAuthToken(true);
    return { drive: false };
  }

  const consent = await authorize({
    interactive: true, scopes: [TASKS_SCOPE, DRIVE_SCOPE], enableGranularPermissions: true,
  }).catch(() => undefined);
  if (!consent) {
    // Cancelling the extra consent screen can leave an earlier Tasks grant valid.
    await getAuthToken(false);
    return { drive: false };
  }
  const { grantedScopes } = consent;
  if (!grantedScopes) {
    // Chrome may omit the grant list. Check each scope without a second prompt.
    await getAuthToken(false);
    return { drive: await getDriveToken().then(() => true, () => false) };
  }
  if (!grantedScopes.includes(TASKS_SCOPE)) {
    throw new AuthError(t('auth.error.required'), 'AUTH_REQUIRED');
  }
  return { drive: grantedScopes.includes(DRIVE_SCOPE) };
}

export async function invalidateAuthToken(token: string): Promise<void> {
  await chrome.identity.removeCachedAuthToken({ token });
}

function required(): AuthError {
  return new AuthError(t('auth.error.required'), 'AUTH_REQUIRED');
}

function mismatch(): AuthError {
  return new AuthError(t('auth.error.account_mismatch'), 'ACCOUNT_MISMATCH');
}

function normalizedEmail(email: unknown): string {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim())) throw mismatch();
  return email.trim().toLowerCase();
}

interface Owner { id: string; email: string }
interface Grant { token: string; grantedScopes?: string[]; owner: Owner }
class ConsentUnavailable extends AuthError {}
class ExpiredToken extends Error {}

/** A Chrome account selection is a hint. Only UserInfo identifies the bearer
 * actually returned by Chrome, including after an interactive account change. */
async function userInfo(token: string): Promise<Owner> {
  try {
    const response = await fetch(USERINFO, {
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) throw new ExpiredToken();
    if (!response.ok) throw required();
    const info = await response.json() as { sub?: unknown; email?: unknown; email_verified?: unknown };
    if (typeof info?.sub !== 'string' || !info.sub || info.sub !== info.sub.trim() ||
        info.email_verified !== true) throw mismatch();
    return { id: info.sub, email: normalizedEmail(info.email) };
  } catch (error) {
    // Network, Google and browser errors can contain private information.
    if (error instanceof AuthError || error instanceof ExpiredToken) throw error;
    throw required();
  }
}

/** Cache successful checks and coalesce concurrent reads, in this worker only.
 * A new bearer always requires its own check, even for the same scopes. */
class VerifiedTokens {
  private readonly checks = new Map<string, { expires: number; owner: Promise<Owner> }>();
  private active = true;

  constructor(private readonly id?: string) {}

  check(): void {
    if (!this.active) throw required();
  }

  invalidate(): void {
    this.active = false;
    this.checks.clear();
  }

  async remove(token: string): Promise<void> {
    this.checks.delete(token);
    try {
      await chrome.identity.removeCachedAuthToken({ token });
    } catch {
      throw required();
    }
  }

  private owner(token: string): Promise<Owner> {
    const now = Date.now();
    for (const [key, entry] of this.checks) {
      if (entry.expires <= now) this.checks.delete(key);
    }
    const cached = this.checks.get(token);
    if (cached) return cached.owner;
    const owner = userInfo(token).catch(error => {
      if (this.checks.get(token)?.owner === owner) this.checks.delete(token);
      throw error;
    });
    this.checks.set(token, { owner, expires: now + VERIFY_TTL });
    return owner;
  }

  async get(scope: string, interactive: boolean, email?: string, includeDrive = false): Promise<Grant> {
    ensureOAuthConfigured();
    const scopes = includeDrive ? [scope, DRIVE_SCOPE, ...USERINFO_SCOPES] : [scope, ...USERINFO_SCOPES];
    for (let attempt = 0; attempt < 2; attempt++) {
      this.check();
      let grant: chrome.identity.GetAuthTokenResult;
      try {
        grant = await chrome.identity.getAuthToken({
          ...(this.id ? { account: { id: this.id } } : {}),
          interactive: interactive && attempt === 0, scopes,
          ...(includeDrive ? { enableGranularPermissions: true } : {}),
        });
      } catch {
        if (attempt === 0) throw new ConsentUnavailable(t('auth.error.required'), 'AUTH_REQUIRED');
        throw required();
      }
      this.check();
      const { token, grantedScopes } = grant;
      if (!token || (grantedScopes && !grantedScopes.includes(scope))) throw required();
      try {
        const owner = await this.owner(token);
        this.check();
        if ((this.id && owner.id !== this.id) || (email && email !== owner.email)) throw mismatch();
        return { token, grantedScopes, owner };
      } catch (error) {
        if (!(error instanceof ExpiredToken)) throw error;
        await this.remove(token);
      }
    }
    throw required();
  }
}

/** Bootstrap when only the page email is available. The unbound bearer is
 * never exposed to API clients, and an unrelated default account is rejected. */
export async function resolveAccount(email: string, interactive: boolean): Promise<string> {
  const grant = await new VerifiedTokens().get(TASKS_SCOPE, interactive, normalizedEmail(email));
  return grant.owner.id;
}

export class AccountAuth {
  private readonly tokens: VerifiedTokens;
  private email?: string;

  constructor(readonly id: string) {
    if (!id || id !== id.trim()) throw mismatch();
    this.tokens = new VerifiedTokens(id);
  }

  invalidate(): void {
    this.tokens.invalidate();
  }

  invalidateAuthToken(token: string): Promise<void> {
    return this.tokens.remove(token);
  }

  async verifyPage(email: string, interactive: boolean): Promise<{ drive: boolean }> {
    const expected = normalizedEmail(email);
    if (this.email && this.email !== expected) throw mismatch();
    const result = interactive ? await this.signInWithSync(expected) : { drive: false };
    // A granular consent and a subsequent Tasks-only call can return different bearers.
    await this.tokens.get(TASKS_SCOPE, false, expected);
    this.tokens.check();
    this.email = expected;
    return result;
  }

  async getAuthToken(interactive: boolean): Promise<string> {
    return (await this.tokens.get(TASKS_SCOPE, interactive, this.email)).token;
  }

  async getDriveToken(): Promise<string> {
    return (await this.tokens.get(DRIVE_SCOPE, false, this.email)).token;
  }

  /** Only request file access on the original user-initiated attachment action. */
  async getAttachmentToken(interactive = false): Promise<string> {
    this.tokens.check();
    ensureOAuthConfigured();
    const allowed = interactive ? await requestDriveOrigin() : await hasDriveOrigin();
    if (!allowed) throw new AuthError(t('attachment.error.permission'), 'AUTH_REQUIRED');
    return (await this.tokens.get(ATTACHMENT_SCOPE, interactive, this.email)).token;
  }

  async signInWithSync(email = this.email): Promise<{ drive: boolean }> {
    this.tokens.check();
    ensureOAuthConfigured();
    // Host access requires the original user gesture. Drive is always optional.
    if (!await requestDriveOrigin()) {
      await this.tokens.get(TASKS_SCOPE, true, email);
      return { drive: false };
    }
    let grant: Grant;
    try {
      grant = await this.tokens.get(TASKS_SCOPE, true, email, true);
    } catch (error) {
      // Only a cancelled Chrome consent prompt can retain the existing Tasks grant.
      // Failed ownership checks must never fall back to another token.
      if (!(error instanceof ConsentUnavailable)) throw error;
      await this.tokens.get(TASKS_SCOPE, false, email);
      return { drive: false };
    }
    if (grant.grantedScopes) return { drive: grant.grantedScopes.includes(DRIVE_SCOPE) };
    // Some Chrome versions omit the scope list. Probe both grants without UI.
    await this.tokens.get(TASKS_SCOPE, false, email);
    try {
      await this.tokens.get(DRIVE_SCOPE, false, email);
      return { drive: true };
    } catch (error) {
      this.tokens.check();
      if (!(error instanceof AuthError) || error.code !== 'AUTH_REQUIRED') throw error;
      return { drive: false };
    }
  }
}
