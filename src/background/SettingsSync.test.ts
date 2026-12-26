import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopedKey } from '../shared/account';
import { CACHE_KEY, SYNC_STATUS_KEY } from '../settings/SettingsRepository';
import { TAG_METADATA_KEY } from '../settings/TagMetadata';
import { AccountAuth, DRIVE_ORIGIN, DRIVE_SCOPE, TASKS_SCOPE, USERINFO_SCOPES } from './auth';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';
import { preferences, type SettingsDocument } from './settingsDocument';
import { installSettingsAlarms, SettingsSync } from './SettingsSync';

const profile = 'profile';
const retry = scopedKey('gtt_preferences_retry', profile);
const cacheKey = scopedKey(CACHE_KEY, profile);

function event<Args extends unknown[]>() {
  let callback: (...args: Args) => void;
  return {
    addListener(listener: typeof callback) { callback = listener; },
    emit(...args: Args) { callback(...args); },
  };
}

function fixture() {
  const data: Record<string, unknown> = {};
  const onAlarm = event<[{ name: string }]>();
  const alarms = { onAlarm, get: vi.fn().mockResolvedValue(undefined), create: vi.fn().mockResolvedValue(undefined) };
  const permissions = { request: vi.fn(), contains: vi.fn().mockResolvedValue(true) };
  const identity = {
    getAuthToken: vi.fn().mockResolvedValue({ token: 'current', grantedScopes: [DRIVE_SCOPE] }),
    removeCachedAuthToken: vi.fn().mockResolvedValue(undefined),
  };
  const local = {
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().map(k => [k, structuredClone(data[k])])),
    set: async (values: Record<string, unknown>) => { Object.assign(data, structuredClone(values)); },
    remove: async (keys: string | string[]) => { for (const key of [keys].flat()) delete data[key]; },
  };
  vi.stubGlobal('chrome', {
    alarms, permissions, identity, storage: { local },
    runtime: { getManifest: () => ({ oauth2: { client_id: 'configured' } }) },
  });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    sub: profile, email: 'owner@example.com', email_verified: true,
  })));
  const files = new Map<string, SettingsDocument>();
  let serial = 0;
  const prototype = GoogleDriveSettingsStorage.prototype;
  const account = vi.spyOn(prototype, 'accountId').mockResolvedValue('owner');
  const list = vi.spyOn(prototype, 'list').mockImplementation(async () => [...files.keys()]);
  vi.spyOn(prototype, 'read').mockImplementation(async id => structuredClone(files.get(id)));
  const create = vi.spyOn(prototype, 'create').mockImplementation(async doc => {
    const id = String(++serial);
    files.set(id, structuredClone(doc as SettingsDocument));
    return id;
  });
  vi.spyOn(prototype, 'remove').mockImplementation(async id => { files.delete(id); });
  const launch = () => {
    const worker = new SettingsSync(new AccountAuth(profile));
    installSettingsAlarms(() => { void worker.sync(); });
    return worker;
  };
  return {
    data, alarms, permissions, identity, account, list, create, files, launch, worker: launch(),
    status: () => data[scopedKey(SYNC_STATUS_KEY, profile)],
  };
}

function changeColor(worker: SettingsSync, color: string) {
  return worker.store.write({ key: TAG_METADATA_KEY, owner: profile, value: [['work', { color }]] });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('silent Drive authorization', () => {
  it('rejects a token belonging to another Google account before any Drive reads or writes', async () => {
    const { worker, account, create, status } = fixture();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      sub: 'other', email: 'other@example.com', email_verified: true,
    }));
    await worker.sync();
    expect(status()).toBe('local');
    expect(account).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps preferences local without requesting host access or elevating an existing Tasks grant', async () => {
    const { permissions, identity, account, worker, status } = fixture();
    permissions.contains.mockResolvedValueOnce(false);
    await worker.sync();
    expect(permissions.contains).toHaveBeenCalledWith({ origins: [DRIVE_ORIGIN] });
    expect(identity.getAuthToken).not.toHaveBeenCalled();
    expect(status()).toBe('local');
    identity.getAuthToken.mockResolvedValueOnce({ token: 'tasks', grantedScopes: [TASKS_SCOPE] })
      .mockRejectedValueOnce(new Error('Consent needed'));
    await worker.sync(true);
    await worker.sync(true);
    const request = { account: { id: profile }, interactive: false, scopes: [DRIVE_SCOPE, ...USERINFO_SCOPES] };
    expect(identity.getAuthToken.mock.calls).toEqual([[request], [request]]);
    expect(permissions.request).not.toHaveBeenCalled();
    expect(account).not.toHaveBeenCalled();
    expect(status()).toBe('local');
  });

  it('invalidates an expired token and starts a fresh, account-verified pass exactly once', async () => {
    const { identity, worker, account, list, create, status } = fixture();
    identity.getAuthToken.mockResolvedValueOnce({ token: 'expired', grantedScopes: [DRIVE_SCOPE] });
    list.mockRejectedValueOnce(new DriveError(401));
    await worker.sync();
    expect(identity.removeCachedAuthToken).toHaveBeenCalledExactlyOnceWith({ token: 'expired' });
    expect(identity.getAuthToken).toHaveBeenCalledTimes(2);
    expect(account).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
    expect(status()).toBe('synced');
  });

  it('stops after the second 401 and never opens a consent prompt', async () => {
    const { identity, worker, account, create, status } = fixture();
    account.mockRejectedValue(new DriveError(401));
    await worker.sync();
    expect(identity.getAuthToken).toHaveBeenCalledTimes(2);
    expect(identity.getAuthToken.mock.calls.every(([request]) => request.interactive === false)).toBe(true);
    expect(identity.removeCachedAuthToken).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    expect(status()).toBe('local');
  });

  it('discards an in-flight response when the optional host permission is revoked', async () => {
    const { permissions, list, create, worker, status } = fixture();
    let finish!: (files: string[]) => void;
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const running = worker.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('syncing');
    permissions.contains.mockResolvedValue(false);
    worker.revokeDrive();
    void worker.sync(true);
    finish([]);
    await running;
    await vi.advanceTimersByTimeAsync(0);
    expect(create).not.toHaveBeenCalled();
    expect(status()).toBe('local');
  });

  it('stops scheduled writes on sign-out and resumes the verified account after Drive access returns', async () => {
    const { identity, worker, data, status, files, launch } = fixture();
    await worker.sync();
    await changeColor(worker, '#112233');
    worker.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(identity.getAuthToken).toHaveBeenCalledOnce();
    await expect(changeColor(worker, '#abcdef')).rejects.toThrow('account changed');
    const reopened = launch();
    identity.getAuthToken.mockRejectedValueOnce(new Error('Drive permission removed'));
    await reopened.sync(true);
    expect(status()).toBe('local');
    expect(data[cacheKey]).toMatchObject({ owner: profile });
    expect(JSON.stringify(data[cacheKey])).toContain('#112233');
    await reopened.sync(true);
    expect(status()).toBe('synced');
    expect(preferences([...files.values()][0]!)[TAG_METADATA_KEY]).toEqual([['work', { color: '#112233' }]]);
  });
});

describe('settings synchronization scheduling', () => {
  it('isolates retry status and deadlines by account and ignores the unowned pre-upgrade schedule', async () => {
    const { worker, account, status, data, identity } = fixture();
    data.gtt_preferences_schedule = { retryAt: Date.now() + 30_000, lastAttempt: Date.now(), failures: 4 };
    account.mockRejectedValueOnce(new DriveError(503));
    await worker.sync();
    expect(status()).toBe('error');
    const another = new SettingsSync(new AccountAuth('another'));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      sub: 'another', email: 'other@example.com', email_verified: true,
    }));
    account.mockResolvedValueOnce('other-owner');
    await another.sync();
    await worker.sync();
    expect(identity.getAuthToken).toHaveBeenCalledTimes(2);
    expect(status()).toBe('error');
    expect(data[scopedKey(SYNC_STATUS_KEY, 'another')]).toBe('synced');
    expect(data[scopedKey('gtt_preferences_schedule', 'another')]).toMatchObject({ failures: 0 });
    expect(data[scopedKey('gtt_preferences_schedule', profile)]).toMatchObject({ failures: 1 });
    expect(data.gtt_preferences_schedule).toMatchObject({ failures: 4 });
    expect(data[SYNC_STATUS_KEY]).toBeUndefined();
  });

  it('recreates a missing periodic alarm, ignores unrelated alarms and throttles focus events', async () => {
    const { worker, alarms, account, launch } = fixture();
    await worker.sync();
    expect(alarms.create).toHaveBeenCalledExactlyOnceWith('gtt_preferences_periodic', { periodInMinutes: 5 });
    alarms.get.mockResolvedValue({ name: 'gtt_preferences_periodic' });
    launch();
    await vi.advanceTimersByTimeAsync(14_999);
    await worker.sync();
    expect(account).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    alarms.onAlarm.emit({ name: 'other' });
    await vi.advanceTimersByTimeAsync(0);
    expect(account).toHaveBeenCalledOnce();
    alarms.onAlarm.emit({ name: 'gtt_preferences_periodic' });
    await vi.advanceTimersByTimeAsync(0);
    expect(account).toHaveBeenCalledTimes(2);
    expect(alarms.create).toHaveBeenCalledOnce();
  });

  it('stores rapid edits locally immediately and sends the final color one second after the last edit', async () => {
    const { worker, create, data, status, files } = fixture();
    await worker.sync();
    create.mockClear();
    await changeColor(worker, '#112233');
    await vi.advanceTimersByTimeAsync(700);
    expect(status()).toBe('pending');
    await changeColor(worker, '#445566');
    const final = [['work', { color: '#445566' }]];
    expect(data[cacheKey]).toMatchObject({ values: { [TAG_METADATA_KEY]: final } });
    await vi.advanceTimersByTimeAsync(999);
    expect(create).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(create).toHaveBeenCalledOnce();
    expect(preferences([...files.values()][0]!)[TAG_METADATA_KEY]).toEqual(final);
    expect(status()).toBe('synced');
  });

  it('serializes a follow-up when an edit lands during a slow upload', async () => {
    const { worker, create, account, files, status } = fixture();
    await worker.sync();
    account.mockClear();
    let finish!: () => void;
    create.mockImplementationOnce(doc => new Promise(resolve => {
      finish = () => {
        files.set('slow', structuredClone(doc as SettingsDocument));
        resolve('slow');
      };
    }));
    await changeColor(worker, '#111111');
    await vi.advanceTimersByTimeAsync(1000);
    await changeColor(worker, '#222222');
    await vi.advanceTimersByTimeAsync(1000);
    expect(account).toHaveBeenCalledOnce();
    expect(status()).toBe('syncing');
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(account).toHaveBeenCalledTimes(2);
    expect(status()).toBe('synced');
    expect(files.size).toBe(1);
    expect(preferences([...files.values()][0]!)[TAG_METADATA_KEY]).toEqual([['work', { color: '#222222' }]]);
  });

  it('replays unsent changes after a worker restart and honors persistent retry deadlines', async () => {
    const { worker, launch, account, alarms, status, files } = fixture();
    await worker.sync();
    account.mockClear().mockRejectedValueOnce(new DriveError(0)).mockRejectedValueOnce(new DriveError(429));
    await changeColor(worker, '#abcdef');
    await vi.advanceTimersByTimeAsync(1000);
    expect(status()).toBe('error');
    expect(alarms.create).toHaveBeenLastCalledWith(retry, { when: Date.now() + 30_000 });
    await launch().sync();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(account).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    alarms.onAlarm.emit({ name: retry });
    await vi.advanceTimersByTimeAsync(0);
    expect(account).toHaveBeenCalledTimes(2);
    expect(alarms.create).toHaveBeenLastCalledWith(retry, { when: Date.now() + 60_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    alarms.onAlarm.emit({ name: 'gtt_preferences_retry' });
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('synced');
    expect(preferences([...files.values()][0]!)[TAG_METADATA_KEY]).toEqual([['work', { color: '#abcdef' }]]);
  });

  it('allows a manual retry before the deadline and resets the delay after success', async () => {
    const { worker, account, alarms, status } = fixture();
    account.mockRejectedValueOnce(new DriveError(503));
    await worker.sync();
    expect(status()).toBe('error');
    await worker.sync(true);
    expect(status()).toBe('synced');
    account.mockRejectedValueOnce(new DriveError(503));
    await worker.sync(true);
    expect(alarms.create).toHaveBeenLastCalledWith(retry, { when: Date.now() + 30_000 });
  });

  it('respects the retry deadline when another edit arrives during a slow failing upload', async () => {
    const { worker, create, account, status } = fixture();
    await worker.sync();
    account.mockClear();
    let fail!: (e: Error) => void;
    create.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    await changeColor(worker, '#112233');
    await vi.advanceTimersByTimeAsync(1000);
    await changeColor(worker, '#445566');
    await vi.advanceTimersByTimeAsync(1000);
    fail(new DriveError(503));
    await vi.advanceTimersByTimeAsync(0);
    expect(account).toHaveBeenCalledOnce();
    expect(status()).toBe('error');
  });

  it('backs off up to thirty minutes while keeping edits local between attempts', async () => {
    const { worker, alarms, account, create } = fixture();
    await worker.sync();
    create.mockClear();
    account.mockClear().mockRejectedValue(new DriveError(429));
    for (const [index, delay] of [30, 60, 120, 240, 480, 960, 1800, 1800].entries()) {
      await worker.sync(false, true);
      expect(alarms.create).toHaveBeenLastCalledWith(retry, { when: Date.now() + 1000 * delay });
      await changeColor(worker, index % 2 ? '#112233' : '#abcdef');
      await vi.advanceTimersByTimeAsync(delay * 1000);
    }
    expect(account).toHaveBeenCalledTimes(8);
    expect(create).not.toHaveBeenCalled();
  });
});
