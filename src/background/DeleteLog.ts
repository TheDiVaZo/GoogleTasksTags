import { scopedKey } from '../shared/account';
import { deleteStages, type DeleteLogEntry, type DeleteStage, type DeleteTraceRef } from '../shared/deleteDiagnostics';

/** Temporary session-only ring buffer. One writer per account, including concurrent tabs. */
export class DeleteLog {
  private readonly key: string;
  private tail = Promise.resolve();

  constructor(accountId: string) {
    this.key = scopedKey('gtt_delete_log', accountId);
  }

  private async load(): Promise<DeleteLogEntry[]> {
    const stored = (await chrome.storage.session.get(this.key))[this.key];
    return Array.isArray(stored) ? stored : [];
  }

  record(trace: DeleteTraceRef, stage: DeleteStage, status?: number, subtask?: boolean): void {
    if (!trace || typeof trace.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(trace.id) ||
        !['native', 'board', 'editor'].includes(trace.source) || !deleteStages.includes(stage)) return;
    // Whitelist primitive fields. Never persist the request, API body, error message or fingerprint.
    const entry: DeleteLogEntry = { time: Date.now(), id: trace.id, source: trace.source, stage };
    if (status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599) entry.status = status;
    if (typeof subtask === 'boolean') entry.subtask = subtask;
    this.tail = this.tail.then(async () => {
      const entries = await this.load();
      await chrome.storage.session.set({ [this.key]: [...entries.slice(-199), entry] });
    }).catch(() => {}); // Diagnostics must never delay or fail a deletion.
  }

  async read(): Promise<DeleteLogEntry[]> {
    await this.tail;
    return this.load();
  }

  clear(): Promise<void> {
    const cleared = this.tail.then(() => chrome.storage.session.remove(this.key));
    this.tail = cleared.catch(() => {});
    return cleared;
  }
}
