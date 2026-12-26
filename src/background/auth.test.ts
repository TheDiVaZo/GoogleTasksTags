import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENT_SCOPE, DRIVE_ORIGIN, DRIVE_SCOPE, getAttachmentToken, getAuthToken, getDriveToken,
  hasDriveOrigin, signInWithSync, TASKS_SCOPE,
} from './auth';

afterEach(() => vi.unstubAllGlobals());

function fixture(clientId = 'test-client') {
  const token = vi.fn<(options: chrome.identity.TokenDetails) => Promise<chrome.identity.GetAuthTokenResult>>();
  const request = vi.fn().mockResolvedValue(true);
  const contains = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('chrome', {
    runtime: { getManifest: () => ({ oauth2: { client_id: clientId } }) },
    permissions: { request, contains },
    identity: { getAuthToken: token },
  });
  return { token, request, contains };
}

describe('Google Tasks and optional Drive authorization', () => {
  it('only asks for file access on demand and never substitutes the settings grant', async () => {
    const { request, contains, token } = fixture();
    contains.mockResolvedValueOnce(false);
    await expect(getAttachmentToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(request).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
    token.mockResolvedValueOnce({ token: 'file', grantedScopes: [ATTACHMENT_SCOPE] })
      .mockResolvedValueOnce({ token: 'settings', grantedScopes: [DRIVE_SCOPE] });
    const grant = getAttachmentToken(true);
    expect(request).toHaveBeenCalledOnce();
    await expect(grant).resolves.toBe('file');
    await expect(getAttachmentToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token.mock.calls).toEqual([
      [{ interactive: true, scopes: [ATTACHMENT_SCOPE] }],
      [{ interactive: false, scopes: [ATTACHMENT_SCOPE] }],
    ]);
  });

  it('requests the optional host synchronously before interactive granular OAuth', async () => {
    const { request, token } = fixture();
    token.mockResolvedValue({ token: 'both', grantedScopes: [DRIVE_SCOPE, TASKS_SCOPE] });
    const result = signInWithSync();
    expect(request).toHaveBeenCalledWith({ origins: [DRIVE_ORIGIN] });
    expect(token).not.toHaveBeenCalled();
    await expect(result).resolves.toEqual({ drive: true });
    expect(token).toHaveBeenCalledExactlyOnceWith({
      interactive: true, scopes: [TASKS_SCOPE, DRIVE_SCOPE], enableGranularPermissions: true,
    });
  });

  it('only asks for Tasks after the optional host request fails or is refused', async () => {
    const { request, token } = fixture();
    request.mockRejectedValueOnce(new Error('No gesture')).mockResolvedValueOnce(false);
    token.mockResolvedValue({ token: 'tasks', grantedScopes: [TASKS_SCOPE] });
    await expect(signInWithSync()).resolves.toEqual({ drive: false });
    await expect(signInWithSync()).resolves.toEqual({ drive: false });
    expect(token.mock.calls).toEqual([
      [{ interactive: true, scopes: [TASKS_SCOPE] }], [{ interactive: true, scopes: [TASKS_SCOPE] }],
    ]);
  });

  it('accepts Tasks without Drive and rejects a Drive-only sign-in', async () => {
    const { token } = fixture();
    token.mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] })
      .mockResolvedValueOnce({ token: 'drive', grantedScopes: [DRIVE_SCOPE] });
    await expect(signInWithSync()).resolves.toEqual({ drive: false });
    await expect(signInWithSync()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it('keeps already granted Tasks access after cancelling the combined prompt', async () => {
    const { token } = fixture();
    token.mockRejectedValueOnce(new Error('Cancelled')).mockResolvedValueOnce({ token: 'tasks' });
    await expect(signInWithSync()).resolves.toEqual({ drive: false });
    expect(token).toHaveBeenLastCalledWith({ interactive: false, scopes: [TASKS_SCOPE] });
  });

  it('probes both grants silently when the combined response has no scope list', async () => {
    const { token } = fixture();
    token.mockResolvedValueOnce({ token: 'unknown' }).mockResolvedValueOnce({ token: 'tasks' })
      .mockRejectedValueOnce(new Error('Drive consent required'));
    await expect(signInWithSync()).resolves.toEqual({ drive: false });
    expect(token.mock.calls.slice(1)).toEqual([
      [{ interactive: false, scopes: [TASKS_SCOPE] }], [{ interactive: false, scopes: [DRIVE_SCOPE] }],
    ]);
  });

  it('checks individual permissions silently and fails closed on wrong or missing tokens', async () => {
    const { contains, request, token } = fixture();
    token.mockResolvedValueOnce({ token: 'tasks' }).mockResolvedValueOnce({ token: 'appdata' })
      .mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] }).mockResolvedValueOnce({});
    await expect(hasDriveOrigin()).resolves.toBe(true);
    expect(contains).toHaveBeenCalledWith({ origins: [DRIVE_ORIGIN] });
    await expect(getAuthToken(false)).resolves.toBe('tasks');
    await expect(getDriveToken()).resolves.toBe('appdata');
    expect(token.mock.calls).toEqual([
      [{ interactive: false, scopes: [TASKS_SCOPE] }], [{ interactive: false, scopes: [DRIVE_SCOPE] }],
    ]);
    await expect(getDriveToken()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    await expect(getAuthToken(false)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(request).not.toHaveBeenCalled();
  });

  it('shows no prompts in a build without OAuth configured', async () => {
    const { request, token } = fixture('YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com');
    await expect(signInWithSync()).rejects.toMatchObject({ code: 'CONFIG_ERROR' });
    expect(request).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });
});
