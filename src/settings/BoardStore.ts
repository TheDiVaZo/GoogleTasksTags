import { defaultBoardSettings, parseBoardSettings, type BoardSettings } from '../domain/BoardView';
import { ChromeSyncStorageAdapter, type SettingsStorageAdapter } from './SettingsStore';

const BOARDS = ['lists', 'tags', 'search'] as const;
export type BoardId = typeof BOARDS[number];
const storageKey = (id: BoardId) => `gtt_board_${id}_v1`;

/** A separate storage key per view prevents an edit from overwriting another view's rules. */
export class BoardStore {
  private readonly settings: Record<BoardId, BoardSettings> = {
    lists: defaultBoardSettings(),
    tags: defaultBoardSettings(),
    search: defaultBoardSettings(),
  };
  // Search belongs to the page session only. Never pass it to the storage adapter.
  private readonly queries: Record<BoardId, string> = { lists: '', tags: '', search: '' };
  private readonly writes = new Map<BoardId, Promise<void>>();
  private unsubscribe?: () => void;

  constructor(
    private readonly onChange: (id: BoardId) => void,
    private readonly storage: SettingsStorageAdapter = new ChromeSyncStorageAdapter(BOARDS.map(storageKey)),
  ) {}

  getSettings(id: BoardId): BoardSettings {
    return this.settings[id];
  }

  getQuery(id: BoardId): string {
    return this.queries[id];
  }

  setQuery(id: BoardId, query: string): void {
    if (this.queries[id] === query) return;
    this.queries[id] = query;
    this.onChange(id);
  }

  async start(): Promise<void> {
    if (this.unsubscribe) return;
    const unsubscribe = this.storage.onChange?.((changes) => {
      for (const id of BOARDS) {
        const change = changes[storageKey(id)];
        if (change && !this.writes.has(id)) this.replace(id, change.newValue);
      }
    }) ?? (() => {});
    this.unsubscribe = unsubscribe;
    await Promise.all(BOARDS.map(async (id) => {
      const initial = this.settings[id];
      try {
        const raw = await this.storage.get(storageKey(id));
        // A user edit or storage event may have won the race with the initial read.
        if (this.unsubscribe === unsubscribe && this.settings[id] === initial && !this.writes.has(id)) {
          this.replace(id, raw);
        }
      } catch {
        // The current view still works in memory when both storage areas are unavailable.
      }
    }));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  async apply(id: BoardId, settings: BoardSettings): Promise<void> {
    const changed = this.replace(id, settings);
    const key = storageKey(id);
    // Reapplying unchanged local rules also lets the user retry a previously rejected sync.
    if (!changed && this.storage.areaFor?.(key) === 'sync') return;
    const next = this.settings[id];

    // Preserve the order of successive Apply clicks even when a sync write falls back to local.
    const write = (this.writes.get(id) ?? Promise.resolve())
      .then(() => this.storage.set(key, next))
      .catch(() => { /* Keep the applied settings in this tab. */ });
    this.writes.set(id, write);
    await write;
    if (this.writes.get(id) === write) this.writes.delete(id);
  }

  private replace(id: BoardId, raw: unknown): BoardSettings | undefined {
    const next = parseBoardSettings(raw);
    if (JSON.stringify(this.settings[id]) === JSON.stringify(next)) return;
    this.settings[id] = next;
    this.onChange(id);
    return next;
  }
}
