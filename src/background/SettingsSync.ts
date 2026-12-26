import { SYNC_STATUS_KEY, type SyncStatus } from '../settings/SettingsRepository';
import { AuthError, getDriveToken, hasDriveOrigin, invalidateAuthToken } from './auth';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';
import { LocalSettingsBackend } from './SettingsBackend';
import { parseDocument, sameDocument } from './settingsDocument';

const PERIODIC = 'gtt_preferences_periodic';
const RETRY = 'gtt_preferences_retry';
const SCHEDULE = 'gtt_preferences_schedule';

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
  const ids = await drive.list();
  const remote = await Promise.all(ids.map(async id => parseDocument(await drive.read(id))));
  checkAccount();
  const next = await store.prepare(owner, remote);
  if (remote.length !== 1 || !sameDocument(remote[0]!, next)) {
    checkAccount();
    const id = await drive.create(next);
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
  private running?: Promise<void>;
  private again?: 'force' | 'edited';
  private generation = 0;
  private debounce?: ReturnType<typeof setTimeout>;
  private edits = 0;

  constructor(accountChanged: () => void) {
    this.store = new LocalSettingsBackend(() => this.changed(), accountChanged);
  }

  install(): void {
    chrome.alarms.onAlarm.addListener(alarm => {
      if (alarm.name === PERIODIC || alarm.name === RETRY) void this.sync();
    });
    const start = () => {
      void this.store.ready().catch(() => {});
      void this.sync();
    };
    chrome.runtime.onInstalled.addListener(start);
    chrome.runtime.onStartup.addListener(start);
    // Chrome can discard alarms on restart. Do not reset the period on every worker wake.
    void chrome.alarms.get(PERIODIC).then(alarm => {
      if (!alarm) return chrome.alarms.create(PERIODIC, { periodInMinutes: 5 });
    });
    chrome.identity.onSignInChanged.addListener(() => {
      this.generation++;
      // Park any verified profile until Drive confirms the active account again.
      void this.store.selectAccount(null).catch(() => {});
      void this.sync(true);
    });
    chrome.permissions.onRemoved.addListener(() => {
      this.generation++;
      void this.sync(true);
    });
  }

  private changed(): void {
    this.edits++;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => { void this.sync(false, true); }, 1000);
    void chrome.storage.local.get(SYNC_STATUS_KEY).then(current => {
      const status = current[SYNC_STATUS_KEY];
      if (status === 'synced') return this.status('pending');
    }).catch(() => {});
  }

  private async status(status: SyncStatus, schedule?: Schedule): Promise<void> {
    await chrome.storage.local.set({ [SYNC_STATUS_KEY]: status, ...(schedule && { [SCHEDULE]: schedule }) });
  }

  sync(force = false, edited = false): Promise<void> {
    if (this.running) {
      if (force) this.again = 'force';
      else if (edited) this.again ??= 'edited';
      return this.running;
    }
    const generation = this.generation;
    this.running = this.run(generation, force, edited).catch(() => {
      // A local storage failure must not prevent the extension from serving Tasks.
      return this.status('error').catch(() => {});
    }).finally(() => {
      this.running = undefined;
      if (this.again) {
        const forceNext = this.again === 'force';
        this.again = undefined;
        void this.sync(forceNext, true);
      }
    });
    return this.running;
  }

  private async run(generation: number, force: boolean, edited: boolean): Promise<void> {
    const data = await chrome.storage.local.get(SCHEDULE);
    const schedule = data[SCHEDULE] as Schedule | undefined;
    const now = Date.now();
    if (!force && schedule && (schedule.retryAt > now || (!edited && now - schedule.lastAttempt < 15_000))) return;
    const done = { retryAt: 0, lastAttempt: now, failures: 0 };
    const check = () => {
      if (this.generation !== generation) throw new Error('Account changed');
    };
    const before = this.edits;
    try {
      await this.store.ready();
      if (!await hasDriveOrigin()) return this.status('local', done);
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = await getDriveToken();
        check();
        await this.status('syncing');
        try {
          const pending = await exchangeSettings(this.store, new GoogleDriveSettingsStorage(token), check);
          check();
          await this.status(pending || this.edits !== before ? 'pending' : 'synced', done);
          if (pending) this.again ??= 'edited';
          return;
        } catch (error) {
          if (!(error instanceof DriveError && error.status === 401)) throw error;
          await invalidateAuthToken(token);
          if (attempt === 1) return this.status('local', done);
        }
      }
    } catch (error) {
      if (this.generation !== generation) return;
      if (error instanceof AuthError) return this.status('local', done);
      const failures = Math.min((schedule?.failures ?? 0) + 1, 7);
      const retryAt = Date.now() + Math.min(30_000 * 2 ** (failures - 1), 30 * 60_000);
      await this.status('error', { ...done, failures, retryAt });
      await chrome.alarms.create(RETRY, { when: retryAt });
    }
  }
}
