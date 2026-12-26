import { defaultBoardSettings, parseBoardSettings, type BoardSettings, type FilterGroup } from '../domain/BoardView';
import type { BoardId } from '../domain/BoardDefinitions';
import { SettingsRepository, type SettingsStorageAdapter } from './SettingsRepository';

export const BOARD_STORAGE_KEYS = {
  native: 'gtt_board_lists_v1', // All Tasks owns its existing filters.
  lists: 'gtt_board_by_list_v1',
  tags: 'gtt_board_tags_v1',
  search: 'gtt_board_search_v1',
  starred: 'gtt_board_starred_v1',
} as const satisfies Record<BoardId, string>;
const BOARD_IDS = Object.keys(BOARD_STORAGE_KEYS) as BoardId[];

function renameFilterTag(group: FilterGroup, from: string, to: string): boolean {
  let changed = false;
  for (const child of group.children) {
    if ('children' in child) {
      if (renameFilterTag(child, from, to)) changed = true;
    } else if (child.field === 'tags' && Array.isArray(child.value) && child.value.includes(from)) {
      child.value = [...new Set(child.value.map(tag => tag === from ? to : tag))];
      changed = true;
    }
  }
  return changed;
}

/** Run once in the worker, even when no page is open. Active boards follow storage events. */
export async function renameBoardFilterTags(storage: SettingsStorageAdapter, from: string, to: string): Promise<void> {
  const updates = await Promise.allSettled(BOARD_IDS.map(async id => {
    const key = BOARD_STORAGE_KEYS[id];
    const raw = await storage.get(key, { forUpdate: true });
    if (!raw || typeof raw !== 'object') return;
    // The parser builds a fresh tree. Preserve unrelated preferences and skip malformed trees.
    const { filters } = parseBoardSettings(raw, id);
    if (renameFilterTag(filters, from, to)) await storage.set(key, { ...raw, filters });
  }));
  // Finish all writes before a subsequent rename can read the same boards.
  const failure = updates.find(update => update.status === 'rejected');
  if (failure) throw failure.reason;
}

/** A separate storage key per view prevents an edit from overwriting another view's rules. */
export class BoardStore {
  private readonly settings: Record<BoardId, BoardSettings> = {
    native: defaultBoardSettings('native'),
    lists: defaultBoardSettings('lists'),
    tags: defaultBoardSettings('tags'),
    search: defaultBoardSettings('search'),
    starred: defaultBoardSettings('starred'),
  };
  // Search belongs to the page session only. Never pass it to the storage adapter.
  private readonly queries: Record<BoardId, string> = { native: '', lists: '', tags: '', search: '', starred: '' };
  private accountEpoch = 0;
  private readonly writes = new Map<BoardId, Promise<void>>();
  private unsubscribe?: () => void;

  constructor(
    private readonly onChange: (id: BoardId) => void,
    private readonly storage: SettingsStorageAdapter = new SettingsRepository(Object.values(BOARD_STORAGE_KEYS)),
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
      if (Object.values(changes).some(change => change.switched)) this.accountEpoch++;
      for (const id of BOARD_IDS) {
        const change = changes[BOARD_STORAGE_KEYS[id]];
        if (change && (!this.writes.has(id) || change.restored)) this.replace(id, change.newValue);
      }
    }) ?? (() => {});
    this.unsubscribe = unsubscribe;
    await Promise.all(BOARD_IDS.map(async (id) => {
      const initial = this.settings[id];
      try {
        const raw = await this.storage.get(BOARD_STORAGE_KEYS[id]);
        // A user edit or storage event may have won the race with the initial read.
        if (this.unsubscribe === unsubscribe && this.settings[id] === initial && !this.writes.has(id)) {
          this.replace(id, raw);
          if (id === 'native' && raw && typeof raw === 'object' && ('sorting' in raw || 'groupBySort' in raw)) {
            await this.save(id);
          }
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
    const base = this.settings[id];
    const changed = this.replace(id, settings);
    if (changed) await this.save(id, base);
  }

  private async save(id: BoardId, base?: BoardSettings): Promise<void> {
    const account = this.accountEpoch;
    const { filters, hideEmpty, showHiddenTasks } = this.settings[id];
    const next = id === 'native' ? { filters, hideEmpty, showHiddenTasks } : this.settings[id];

    // Preserve the order of successive Apply clicks across worker calls.
    const write = (this.writes.get(id) ?? Promise.resolve())
      .then(() => {
        if (account === this.accountEpoch) return this.storage.set(BOARD_STORAGE_KEYS[id], next, base);
      })
      .catch(() => { /* Keep the applied settings in this tab. */ });
    this.writes.set(id, write);
    await write;
    if (this.writes.get(id) === write) this.writes.delete(id);
  }

  private replace(id: BoardId, raw: unknown): BoardSettings | undefined {
    const next = parseBoardSettings(raw, id);
    if (JSON.stringify(this.settings[id]) === JSON.stringify(next)) return;
    this.settings[id] = next;
    this.onChange(id);
    return next;
  }
}
