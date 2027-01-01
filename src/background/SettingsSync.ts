import { scopedKey } from '../shared/account';
import type { Logger } from '../shared/Logger';
import { SYNC_STATUS_KEY, type SyncStatus } from '../settings/SettingsRepository';
import { type AccountAuth, AuthError, hasDriveOrigin } from './auth';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';
import { LocalSettingsBackend } from './SettingsBackend';
import { parseDocument, sameDocument } from './settingsDocument';

const PERIODIC = 'gtt_preferences_periodic';
const RETRY = 'gtt_preferences_retry';
const SCHEDULE = 'gtt_preferences_schedule';

/** Install once per worker. Existing retry alarms can still wake the worker after upgrade.
 * Each verified account checks its own persistent retry deadline before accessing Drive. */
export function installSettingsAlarms(run: () => void): void {
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === PERIODIC || name === RETRY || name.startsWith(RETRY + '/gaia/')) run();
  });
  void chrome.alarms.get(PERIODIC).then(alarm => {
    if (!alarm) return chrome.alarms.create(PERIODIC, { periodInMinutes: 5 });
  });
}

interface Schedule {
  retryAt: number;
  lastAttempt: number;
  failures: number;
}

/** One verified account and one immutable set of input files per pass. */
export async function exchangeSettings(
  store: LocalSettingsBackend,
  drive: Pick<GoogleDriveSettingsStorage, 'accountId' | 'list' | 'read' | 'create' | 'remove'>,
  checkAccount: () => void,
): Promise<boolean> {
  const owner = await drive.accountId();
  checkAccount();
  await store.selectAccount(owner);
  checkAccount();
  const ids = await drive.list();
  checkAccount();
  const remote = await Promise.all(ids.map(async id => parseDocument(await drive.read(id))));
  checkAccount();
  const next = await store.prepare(owner, remote);
  if (remote.length !== 1 || !sameDocument(remote[0]!, next)) {
    checkAccount();
    const id = await drive.create(next);
    checkAccount();
    const verified = parseDocument(await drive.read(id));
    if (!sameDocument(verified, next)) throw new Error('Settings verification failed');
    // Never delete files discovered after the read. Concurrent writers leave siblings,
    // combined on the next pass. A missing input may already have been compacted by a peer.
    for (const old of ids) {
      checkAccount();
      if (old === id) continue;
      await drive.remove(old).catch(error => {
        if (!(error instanceof DriveError && error.status === 404)) throw error;
      });
    }
  }
  checkAccount();
  return store.acknowledge(owner, next);
}

export class SettingsSync {
  readonly store: LocalSettingsBackend;
  private readonly statusKey: string;
  private readonly scheduleKey: string;
  private running?: Promise<void>;
  private again?: 'force' | 'edited';
  private disposed = false;
  private driveGeneration = 0;
  private debounce?: ReturnType<typeof setTimeout>;
  private edits = 0;

  constructor(private readonly auth: AccountAuth, private readonly logger?: Logger) {
    this.store = new LocalSettingsBackend(() => this.changed(), auth.id);
    this.statusKey = scopedKey(SYNC_STATUS_KEY, auth.id);
    this.scheduleKey = scopedKey(SCHEDULE, auth.id);
  }

  revokeDrive(): void {
    this.driveGeneration++;
    void this.status('local').catch(() => {});
  }

  dispose(): void {
    this.disposed = true;
    this.again = undefined;
    clearTimeout(this.debounce);
    this.store.dispose();
  }

  private changed(): void {
    if (this.disposed) return;
    this.edits++;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => { void this.sync(false, true); }, 1000);
    void chrome.storage.local.get(this.statusKey).then(current => {
      const status = current[this.statusKey];
      if (status === 'synced') return this.status('pending');
    }).catch(() => {});
  }

  private async status(status: SyncStatus, schedule?: Schedule): Promise<void> {
    if (this.disposed) return;
    await chrome.storage.local.set({ [this.statusKey]: status, ...(schedule && { [this.scheduleKey]: schedule }) });
  }

  sync(force = false, edited = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running) {
      if (force) this.again = 'force';
      else if (edited) this.again ??= 'edited';
      return this.running;
    }
    this.running = this.run(force, edited).catch(() => {
      this.logger?.error('settings.sync', 'failed');
      // A local storage failure must not prevent the extension from serving Tasks.
      return this.status('error').catch(() => {});
    }).finally(() => {
      this.running = undefined;
      if (this.again && !this.disposed) {
        const forceNext = this.again === 'force';
        this.again = undefined;
        void this.sync(forceNext, true);
      }
    });
    return this.running;
  }

  private async run(force: boolean, edited: boolean): Promise<void> {
    const generation = this.driveGeneration;
    const data = await chrome.storage.local.get(this.scheduleKey);
    const schedule = data[this.scheduleKey] as Schedule | undefined;
    const now = Date.now();
    if (!force && schedule && (schedule.retryAt > now || (!edited && now - schedule.lastAttempt < 15_000))) return;
    const done = { retryAt: 0, lastAttempt: now, failures: 0 };
    const check = () => {
      if (this.disposed || generation !== this.driveGeneration) throw new Error('Account changed');
    };
    const before = this.edits;
    const trace = this.logger?.startOperation('settings.sync');
    try {
      await this.store.ready();
      if (!await hasDriveOrigin()) {
        trace?.cancel();
        return this.status('local', done);
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        check();
        const token = await this.auth.getDriveToken();
        check();
        await this.status('syncing');
        check();
        try {
          const pending = await exchangeSettings(this.store, new GoogleDriveSettingsStorage(token), check);
          check();
          await this.status(pending || this.edits !== before ? 'pending' : 'synced', done);
          trace?.finish();
          if (pending) this.again ??= 'edited';
          return;
        } catch (error) {
          if (!(error instanceof DriveError && error.status === 401)) throw error;
          check();
          await this.auth.invalidateAuthToken(token);
          if (attempt === 1) {
            trace?.fail({ status: 401 });
            return this.status('local', done);
          }
          trace?.step('retry', { status: 401 });
        }
      }
    } catch (error) {
      if (this.disposed || generation !== this.driveGeneration) return;
      if (error instanceof AuthError) {
        trace?.step('auth');
        trace?.cancel();
        return this.status('local', done);
      }
      trace?.fail(error instanceof DriveError ? { status: error.status } : {});
      const failures = Math.min((schedule?.failures ?? 0) + 1, 7);
      const retryAt = Date.now() + Math.min(30_000 * 2 ** (failures - 1), 30 * 60_000);
      await this.status('error', { ...done, failures, retryAt });
      if (!this.disposed) await chrome.alarms.create(scopedKey(RETRY, this.auth.id), { when: retryAt });
    }
  }
}
