import { scopedKey } from '../shared/account';
import { sanitizeLogEntry } from '../shared/LogSanitizer';
import {
  LOG_ENTRIES_KEY, LOG_LEVELS, LOG_RECORDING_UNTIL_KEY, LOG_RETENTION_MS, LOG_SETTINGS_KEY,
  RECORDING_LIMIT, RECORDING_MS, sanitizeLogSettings,
  type DiagnosticsRequest, type LogEntry, type LogMode, type LogState,
} from '../shared/LogTypes';

const BATCH_SIZE = 100;
const FLUSH_MS = 250;

interface Controls extends LogMode {
  since: number;
}

interface Received {
  entry: LogEntry;
  receivedAt: number;
}

function ordinary({ settings, since }: Controls, entry: LogEntry): boolean {
  return settings.enabled && entry.time >= since && LOG_LEVELS.indexOf(entry.level) <= LOG_LEVELS.indexOf(settings.level);
}

function recording({ recordingUntil }: Controls, { entry, receivedAt }: Received): boolean {
  // Use receipt time for expiry even if the storage queue drains after the deadline.
  return receivedAt < recordingUntil && entry.time >= recordingUntil - RECORDING_MS;
}

function publicMode({ settings, recordingUntil }: Controls): LogMode {
  return { settings: { ...settings }, recordingUntil: recordingUntil > Date.now() ? recordingUntil : 0 };
}

/** One writer per account. A command closes the current batch before changing
 * the filter or the recording window, even when storage is still busy. */
export class LogManager {
  private readonly settingsKey: string;
  private readonly sinceKey: string;
  private readonly entriesKey: string;
  private readonly untilKey: string;
  private readonly recordingKey: string;
  private controls?: Controls;
  private tail = Promise.resolve();
  private batch: Received[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private commands = 0;
  private disposed = false;

  constructor(accountId: string) {
    this.settingsKey = scopedKey(LOG_SETTINGS_KEY, accountId);
    this.sinceKey = scopedKey('gtt_log_since_v1', accountId);
    this.entriesKey = scopedKey(LOG_ENTRIES_KEY, accountId);
    this.untilKey = scopedKey(LOG_RECORDING_UNTIL_KEY, accountId);
    this.recordingKey = scopedKey('gtt_log_recording_v1', accountId);
  }

  private run<T>(operation: (controls: Controls) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      if (!this.controls) {
        const [local, session] = await Promise.all([
          chrome.storage.local.get([this.settingsKey, this.sinceKey]),
          chrome.storage.session.get(this.untilKey),
        ]);
        const until = session[this.untilKey];
        const since = local[this.sinceKey];
        this.controls = {
          settings: sanitizeLogSettings(local[this.settingsKey]),
          since: typeof since === 'number' && Number.isSafeInteger(since) ? since : 0,
          recordingUntil: typeof until === 'number' && Number.isSafeInteger(until) &&
            until <= Date.now() + RECORDING_MS ? until : 0,
        };
      }
      if (this.disposed) throw new Error('Inactive log manager');
      return operation(this.controls);
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  mode(): Promise<LogMode> {
    return this.run(async controls => publicMode(controls));
  }

  record(value: LogEntry): void {
    if (this.disposed) return;
    const entry = sanitizeLogEntry(value);
    const receivedAt = Date.now();
    if (!entry || entry.time > receivedAt) return;
    const item = { entry, receivedAt };
    // Wait for earlier commands before deciding which filter applies.
    if (!this.commands && this.controls && !ordinary(this.controls, entry) && !recording(this.controls, item)) return;
    this.batch.push(item);
    if (this.batch.length >= BATCH_SIZE) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.batch.length) return;
    const batch = this.batch;
    this.batch = [];
    void this.run(async controls => {
      const entries: LogEntry[] = [];
      const trace: LogEntry[] = [];
      for (const item of batch) {
        if (ordinary(controls, item.entry)) entries.push(item.entry);
        if (recording(controls, item)) trace.push(item.entry);
      }
      // The session capture must survive a full local quota, and vice versa.
      const writes = [];
      if (entries.length) writes.push(this.entries(controls, entries));
      if (trace.length) writes.push(this.recording(trace));
      await Promise.allSettled(writes);
    });
  }

  private entries(controls: Controls, append?: LogEntry[]): Promise<LogEntry[]> {
    return this.buffer(chrome.storage.local, this.entriesKey, controls.settings.limit, Date.now() - LOG_RETENTION_MS, append);
  }

  private recording(append?: LogEntry[]): Promise<LogEntry[]> {
    return this.buffer(chrome.storage.session, this.recordingKey, RECORDING_LIMIT, 0, append);
  }

  /** Revalidate every stored row before returning or rewriting it. */
  private async buffer(
    area: chrome.storage.StorageArea, key: string, limit: number, oldest: number, append: LogEntry[] = [],
  ): Promise<LogEntry[]> {
    const raw = (await area.get(key))[key];
    const existing = Array.isArray(raw) ? raw : [];
    const now = Date.now();
    const rows: LogEntry[] = [];
    for (const value of existing) {
      const entry = sanitizeLogEntry(value);
      if (entry && entry.time >= oldest && entry.time <= now) rows.push(entry);
    }
    for (const entry of append) if (entry.time >= oldest) rows.push(entry);
    const kept = rows.slice(-limit);
    if (!this.disposed && (append.length || kept.length !== existing.length)) {
      if (kept.length) await area.set({ [key]: kept });
      else await area.remove(key);
    }
    return kept;
  }

  command(request: DiagnosticsRequest): Promise<LogState> {
    const now = Date.now();
    this.flush();
    this.commands++;
    return this.run(async controls => {
      switch (request.action) {
        case 'configure': {
          const settings = sanitizeLogSettings(request.settings);
          await chrome.storage.local.set({ [this.settingsKey]: settings, [this.sinceKey]: now });
          controls.settings = settings;
          controls.since = now;
          break;
        }
        case 'clear':
          await chrome.storage.local.set({ [this.entriesKey]: [], [this.sinceKey]: now });
          controls.since = now;
          break;
        case 'start':
        case 'stop':
        case 'clearRecording': {
          const until = request.action === 'start' ? now + RECORDING_MS : 0;
          await chrome.storage.session.set({
            [this.untilKey]: until,
            ...(request.action !== 'stop' && { [this.recordingKey]: [] }),
          });
          controls.recordingUntil = until;
          break;
        }
      }
      const [entries, recording] = await Promise.all([this.entries(controls), this.recording()]);
      return { ...publicMode(controls), entries, recording };
    }).finally(() => { this.commands--; });
  }

  prune(): Promise<void> {
    this.flush();
    return this.run(async controls => { await this.entries(controls); });
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.batch = [];
    void this.tail.then(() => Promise.all([
      chrome.storage.session.remove(this.untilKey), chrome.storage.session.remove(this.recordingKey),
    ])).catch(() => {});
  }
}
