import { t } from '../i18n/i18n';

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: 'AUTH_REQUIRED' | 'CONFIG_ERROR',
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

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
