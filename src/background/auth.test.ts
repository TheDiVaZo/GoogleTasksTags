import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENT_SCOPE, DRIVE_ORIGIN, DRIVE_SCOPE, AccountAuth, resolveAccount,
  hasDriveOrigin, TASKS_SCOPE, USERINFO_SCOPES,
} from './auth';

const first = '111111111111111111111';
const second = '222222222222222222222';
const owner = { sub: first, email: 'alice@example.test', email_verified: true };
const other = { sub: second, email: 'bob@example.test', email_verified: true };
const account = { id: first };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(clientId = 'test-client') {
  const token = vi.fn<(options: chrome.identity.TokenDetails) => Promise<chrome.identity.GetAuthTokenResult>>();
  const request = vi.fn().mockResolvedValue(true);
  const contains = vi.fn().mockResolvedValue(true);
  const remove = vi.fn(async () => {});
  const userInfo = vi.fn(async (_url: string, _init: RequestInit) => Response.json(owner));
  vi.stubGlobal('fetch', userInfo);
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ oauth2: { client_id: clientId } }) },
    permissions: { request, contains },
    identity: { getAuthToken: token, removeCachedAuthToken: remove },
  });
  return { token, request, contains, userInfo, remove, auth: new AccountAuth(first) };
}

describe('Google Tasks and optional Drive authorization', () => {
  it('only asks for file access on demand and never substitutes the settings grant', async () => {
    const { auth, request, contains, token } = fixture();
    contains.mockResolvedValueOnce(false);
    await expect(auth.getAttachmentToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(request).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
    token.mockResolvedValueOnce({ token: 'file', grantedScopes: [ATTACHMENT_SCOPE] })
      .mockResolvedValueOnce({ token: 'settings', grantedScopes: [DRIVE_SCOPE] });
    const grant = auth.getAttachmentToken(true);
    expect(request).toHaveBeenCalledOnce();
    await expect(grant).resolves.toBe('file');
    await expect(auth.getAttachmentToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token.mock.calls).toEqual([
      [{ account, interactive: true, scopes: [ATTACHMENT_SCOPE, ...USERINFO_SCOPES] }],
      [{ account, interactive: false, scopes: [ATTACHMENT_SCOPE, ...USERINFO_SCOPES] }],
    ]);
  });

  it('requests the optional host synchronously before interactive granular OAuth', async () => {
    const { auth, request, token } = fixture();
    token.mockResolvedValue({ token: 'both', grantedScopes: [DRIVE_SCOPE, TASKS_SCOPE] });
    const result = auth.signInWithSync();
    expect(request).toHaveBeenCalledWith({ origins: [DRIVE_ORIGIN] });
    expect(token).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ drive: true });
    expect(token).toHaveBeenCalledExactlyOnceWith({
      account, interactive: true, scopes: [TASKS_SCOPE, DRIVE_SCOPE, ...USERINFO_SCOPES], enableGranularPermissions: true,
    });
  });

  it('only asks for Tasks after the optional host request fails or is refused', async () => {
    const { auth, request, token } = fixture();
    request.mockRejectedValueOnce(new Error('No gesture')).mockResolvedValueOnce(false);
    token.mockResolvedValue({ token: 'tasks', grantedScopes: [TASKS_SCOPE] });
    await expect(auth.signInWithSync()).resolves.toEqual({ drive: false });
    await expect(auth.signInWithSync()).resolves.toEqual({ drive: false });
    expect(token.mock.calls).toEqual([
      [{ account, interactive: true, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }], [{ account, interactive: true, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }],
    ]);
  });

  it('accepts Tasks without Drive and rejects a Drive-only sign-in', async () => {
    const { auth, token } = fixture();
    token.mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] })
      .mockResolvedValueOnce({ token: 'drive', grantedScopes: [DRIVE_SCOPE] });
    await expect(auth.signInWithSync()).resolves.toEqual({ drive: false });
    await expect(auth.signInWithSync()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it('keeps already granted Tasks access after cancelling the combined prompt', async () => {
    const { auth, token } = fixture();
    token.mockRejectedValueOnce(new Error('Cancelled')).mockResolvedValueOnce({ token: 'tasks' });
    await expect(auth.signInWithSync()).resolves.toEqual({ drive: false });
    expect(token).toHaveBeenLastCalledWith({ account, interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] });
  });

  it('probes both grants silently when the combined response has no scope list', async () => {
    const { auth, token } = fixture();
    token.mockResolvedValueOnce({ token: 'unknown' }).mockResolvedValueOnce({ token: 'tasks' })
      .mockRejectedValueOnce(new Error('Drive consent required'));
    await expect(auth.signInWithSync()).resolves.toEqual({ drive: false });
    expect(token.mock.calls.slice(1)).toEqual([
      [{ account, interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }], [{ account, interactive: false, scopes: [DRIVE_SCOPE, ...USERINFO_SCOPES] }],
    ]);
  });

  it('checks individual permissions silently and fails closed on wrong or missing tokens', async () => {
    const { auth, contains, request, token } = fixture();
    token.mockResolvedValueOnce({ token: 'tasks' }).mockResolvedValueOnce({ token: 'appdata' })
      .mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] }).mockResolvedValueOnce({});
    await expect(hasDriveOrigin()).resolves.toBe(true);
    expect(contains).toHaveBeenCalledWith({ origins: [DRIVE_ORIGIN] });
    await expect(auth.getAuthToken(false)).resolves.toBe('tasks');
    await expect(auth.getDriveToken()).resolves.toBe('appdata');
    expect(token.mock.calls).toEqual([
      [{ account, interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }], [{ account, interactive: false, scopes: [DRIVE_SCOPE, ...USERINFO_SCOPES] }],
    ]);
    await expect(auth.getDriveToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await expect(auth.getAuthToken(false)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(request).not.toHaveBeenCalled();
  });

  it('shows no prompts in a build without OAuth configured', async () => {
    const { auth, request, token } = fixture('YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com');
    await expect(auth.signInWithSync()).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(request).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });
});

describe('matching the OAuth bearer with the Tasks account', () => {
  it('only uses an unbound token for the verified email lookup, even on a silent retry', async () => {
    const { token, userInfo, remove } = fixture();
    token.mockResolvedValueOnce({ token: 'expired' }).mockResolvedValueOnce({ token: 'new' });
    userInfo.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await resolveAccount('  ALICE@example.test ', true)).toBe(first);
    expect(token.mock.calls).toEqual([
      [{ interactive: true, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }],
      [{ interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }],
    ]);
    expect(remove).toHaveBeenCalledExactlyOnceWith({ token: 'expired' });
    expect(userInfo).toHaveBeenLastCalledWith('https://openidconnect.googleapis.com/v1/userinfo',
      expect.objectContaining({ headers: { Authorization: 'Bearer new' },
        credentials: 'omit', redirect: 'error', cache: 'no-store' }));
  });

  it('rejects an incorrect primary account during discovery and never uses an empty page identity', async () => {
    const { token } = fixture();
    token.mockResolvedValue({ token: 'primary' });
    await expect(resolveAccount(other.email, false)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    await expect(resolveAccount('', false)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(() => new AccountAuth('')).toThrow();
    expect(token).toHaveBeenCalledOnce();
  });

  it.each([other, { ...owner, sub: second }, { ...owner, email: other.email },
    { ...owner, email_verified: false }, { ...owner, email: '' }, { ...owner, sub: '' }])(
    'rejects mismatching or unverified UserInfo during sign-in without a fallback', async claims => {
      const { auth, token, userInfo } = fixture();
      token.mockResolvedValue({ token: 'wrong', grantedScopes: [TASKS_SCOPE, DRIVE_SCOPE] });
      userInfo.mockResolvedValueOnce(Response.json(claims));
      await expect(auth.verifyPage(owner.email, true)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
      expect(token).toHaveBeenCalledOnce();
      expect(userInfo).toHaveBeenCalledOnce();
    },
  );

  it('checks both grants when the consent and subsequent Tasks bearer belong to different people', async () => {
    const { auth, token, userInfo } = fixture();
    token.mockResolvedValueOnce({ token: 'combined', grantedScopes: [TASKS_SCOPE, DRIVE_SCOPE] })
      .mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] });
    userInfo.mockResolvedValueOnce(Response.json(owner)).mockResolvedValueOnce(Response.json(other));
    await expect(auth.verifyPage(owner.email, true)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(token.mock.calls.map(([options]) => options.account)).toEqual([account, account]);
    expect(userInfo.mock.calls.map(([, options]) => options.headers)).toEqual([
      { Authorization: 'Bearer combined' }, { Authorization: 'Bearer tasks' },
    ]);
  });

  it('checks the residual Tasks grant after the user dismisses optional Drive consent', async () => {
    const { auth, token, userInfo } = fixture();
    token.mockRejectedValueOnce(new Error('cancel')).mockResolvedValueOnce({ token: 'residual' });
    userInfo.mockResolvedValueOnce(Response.json(other));
    await expect(auth.verifyPage(owner.email, true)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(token).toHaveBeenLastCalledWith({ account, interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] });
  });

  it('authorizes Tasks independently and blocks new Drive tokens owned by another user', async () => {
    const { auth, token, request, userInfo } = fixture();
    token.mockResolvedValue({ token: 'tasks', grantedScopes: [TASKS_SCOPE] });
    request.mockResolvedValue(false);
    await expect(auth.verifyPage(owner.email, true)).resolves.toEqual({ drive: false });
    expect(userInfo).toHaveBeenCalledOnce();
    token.mockResolvedValueOnce({ token: 'drive' }).mockResolvedValueOnce({ token: 'file' });
    userInfo.mockResolvedValueOnce(Response.json(other)).mockResolvedValueOnce(Response.json({ ...owner, email: other.email }));
    await expect(auth.getDriveToken()).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    await expect(auth.getAttachmentToken()).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(userInfo).toHaveBeenCalledTimes(3);
  });

  it('shares in-flight checks only within the TTL of one account and bearer', async () => {
    vi.useFakeTimers();
    const { auth, token, userInfo, request } = fixture();
    token.mockResolvedValue({ token: 'one' });
    await expect(auth.verifyPage(owner.email, false)).resolves.toEqual({ drive: false });
    expect(request).not.toHaveBeenCalled();
    await Promise.all([auth.getAuthToken(false), auth.getAuthToken(false)]);
    expect(userInfo).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(61_000);
    await Promise.all([auth.getAuthToken(false), auth.getAuthToken(false)]);
    expect(userInfo).toHaveBeenCalledTimes(2);
    await auth.invalidateAuthToken('one');
    await auth.getAuthToken(false);
    expect(userInfo).toHaveBeenCalledTimes(3);
    await expect(new AccountAuth(second).getAuthToken(false)).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(userInfo).toHaveBeenCalledTimes(4);
  });

  it('retries a rejected bearer only once and keeps the requested account', async () => {
    const { auth, token, remove, userInfo } = fixture();
    token.mockResolvedValueOnce({ token: 'bad1' }).mockResolvedValueOnce({ token: 'bad2' });
    userInfo.mockImplementation(async () => new Response(null, { status: 401 }));
    await expect(auth.getAuthToken(true)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token.mock.calls).toEqual([
      [{ account, interactive: true, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }],
      [{ account, interactive: false, scopes: [TASKS_SCOPE, ...USERINFO_SCOPES] }],
    ]);
    expect(remove.mock.calls).toEqual([[{ token: 'bad1' }], [{ token: 'bad2' }]]);
  });

  it('never exposes network details, nor caches a transient UserInfo failure', async () => {
    const { auth, userInfo, token } = fixture();
    token.mockImplementationOnce(() => { throw new Error('private details'); })
      .mockRejectedValueOnce(new Error('private details')).mockResolvedValue({ token: 'sensitive' });
    userInfo.mockRejectedValueOnce(new Error('sensitive'));
    await expect(auth.getAuthToken(false)).rejects.not.toThrow(/private details/);
    await expect(auth.getAuthToken(false)).rejects.not.toThrow(/private details/);
    await expect(auth.getAuthToken(false)).rejects.not.toThrow(/sensitive/);
    expect(await auth.getAuthToken(false)).toBe('sensitive');
    expect(userInfo).toHaveBeenCalledTimes(2);
  });

  it('permanently discards a pending verification and future requests after sign out', async () => {
    const { auth, userInfo, token, request } = fixture();
    token.mockResolvedValue({ token: 'prior' });
    let finish!: (response: Response) => void;
    userInfo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = auth.getAuthToken(false);
    await vi.waitFor(() => expect(userInfo).toHaveBeenCalledOnce());
    auth.invalidate();
    finish(Response.json(owner));
    await expect(pending).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await expect(auth.getAuthToken(false)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await expect(auth.signInWithSync()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
  });
});
