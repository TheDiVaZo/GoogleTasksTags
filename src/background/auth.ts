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

function ensureOAuthConfigured(): void {
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest.oauth2?.client_id ?? '';
  if (!clientId || clientId.includes(PLACEHOLDER_CLIENT_ID)) {
    throw new AuthError(
      'Не настроен OAuth2 client_id в manifest.json. Укажите ваш Google Cloud OAuth Client ID и пересоберите расширение.',
      'CONFIG_ERROR',
    );
  }
}

export async function getAuthToken(interactive: boolean): Promise<string> {
  ensureOAuthConfigured();

  try {
    const result = await chrome.identity.getAuthToken({ interactive });
    if (!result.token) {
      throw new AuthError('Требуется авторизация Google Tasks API.', 'AUTH_REQUIRED');
    }
    return result.token;
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new AuthError(
      `Требуется авторизация Google Tasks API (${detail}).`,
      'AUTH_REQUIRED',
    );
  }
}

export async function invalidateAuthToken(token: string): Promise<void> {
  await chrome.identity.removeCachedAuthToken({ token });
}
