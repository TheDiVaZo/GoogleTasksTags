import { accountSender, currentAccountId, scopedKey } from '../shared/account';
import type { BackgroundRequest } from '../shared/messages';
import { HIDDEN_TAGS_STORAGE_KEY, SETTINGS_STORAGE_KEY } from './settingsSchema';

export const CACHE_KEY = 'gtt_preferences_v2';
export const SYNC_STATUS_KEY = 'gtt_drive_status';
export type SyncStatus = 'local' | 'pending' | 'syncing' | 'synced' | 'error';
export type SettingsValues = Record<string, unknown>;
export interface SettingsCache {
  owner: string | null;
  source: 'local' | 'restore';
  values: SettingsValues;
}

export interface SettingsWrite {
  key: string;
  value?: unknown;
  owner: string | null;
  /** Diff against what the editor actually saw, not a newer snapshot from another tab. */
  base?: unknown;
}

export interface SettingsBackend {
  ready(): Promise<void>;
  write(change: SettingsWrite): Promise<void>;
}

export interface StorageReadOptions {
  forUpdate?: boolean;
}

export type StorageAreaName = 'local' | 'memory';
export type SettingsChanges = Record<string, { newValue?: unknown; restored?: boolean; switched?: boolean }>;
export interface SettingsStorageAdapter {
  readonly accountId?: string;
  get(key: string, options?: StorageReadOptions): Promise<unknown>;
  set(key: string, value: unknown, base?: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  onChange?(listener: (changes: SettingsChanges) => void): () => void;
  areaFor?(key: string): StorageAreaName;
}

/** All contexts read the same local view. Only the worker commits preferences and their revisions. */
export class SettingsRepository implements SettingsStorageAdapter {
  private readonly send = accountSender();
  private readonly cacheKey: string;
  private area: StorageAreaName = 'local';
  private owner: string | null | undefined;
  private readonly bases = new Map<string, { owner: string | null; value: unknown }>();

  constructor(
    private readonly watchedKeys: readonly string[] = [SETTINGS_STORAGE_KEY, HIDDEN_TAGS_STORAGE_KEY],
    private readonly backend?: SettingsBackend,
    readonly accountId = currentAccountId(),
  ) {
    this.cacheKey = scopedKey(CACHE_KEY, accountId);
  }

  areaFor(_key: string): StorageAreaName {
    return this.area;
  }

  private async request(message: BackgroundRequest): Promise<void> {
    const response = await this.send(message);
    if (!response?.ok) throw new Error('Settings storage unavailable');
  }

  async get(key: string, options?: StorageReadOptions): Promise<unknown> {
    try {
      const read = async () => (await chrome.storage.local.get(this.cacheKey))[this.cacheKey] as SettingsCache | undefined;
      let cache = await read().catch(() => read());
      if (!cache) {
        if (this.backend) await this.backend.ready();
        else await this.request({ type: 'SETTINGS_INIT' });
        cache = await read();
      }
      if (!cache || (this.accountId && cache.owner !== this.accountId)) throw new Error('Settings storage unavailable');
      this.owner = cache.owner;
      this.area = 'local';
      const value = cache.values[key];
      if (options?.forUpdate) this.bases.set(key, { value: value ?? null, owner: cache.owner });
      return value;
    } catch (error) {
      this.area = 'memory';
      throw error;
    }
  }

  async set(key: string, value: unknown, base?: unknown): Promise<void> {
    const baseline = this.bases.get(key);
    this.bases.delete(key);
    if (this.owner === undefined) await this.get(key);
    const change = { key, value, base: base === undefined ? baseline?.value : base,
      owner: baseline ? baseline.owner : this.owner ?? null };
    try {
      if (this.backend) await this.backend.write(change);
      else await this.request({ type: 'SETTINGS_WRITE', ...change });
      this.area = 'local';
    } catch (error) {
      this.area = 'memory';
      throw error;
    }
  }

  remove(key: string): Promise<void> {
    return this.set(key, undefined);
  }

  onChange(listener: (changes: SettingsChanges) => void): () => void {
    const events = globalThis.chrome?.storage?.onChanged;
    if (!events) return () => {};
    const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const event = changes[this.cacheKey];
      if (area !== 'local' || !event?.newValue) return;
      const next = event.newValue as SettingsCache;
      if (this.accountId && next.owner !== this.accountId) return;
      const old = event.oldValue as SettingsCache | undefined;
      this.owner = next.owner;
      this.area = 'local';
      const relevant: SettingsChanges = {};
      for (const key of this.watchedKeys) {
        const value = next.values[key];
        if (next.owner !== old?.owner || JSON.stringify(old?.values[key]) !== JSON.stringify(value)) {
          relevant[key] = {
            newValue: value, restored: next.source === 'restore', switched: !!old && next.owner !== old.owner,
          };
        }
      }
      if (Object.keys(relevant).length) listener(relevant);
    };
    events.addListener(handler);
    return () => events.removeListener(handler);
  }
}
