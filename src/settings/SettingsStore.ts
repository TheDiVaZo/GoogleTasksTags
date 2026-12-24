import {
  areSettingsEqual,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  HIDDEN_TAGS_STORAGE_KEY,
  LAST_TAB_STORAGE_KEY,
  sanitizeHiddenTags,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from './settingsSchema';
import { isTabId, type TabId } from './tabs';

type StorageAreaName = 'sync' | 'local' | 'memory';

export interface StorageReadOptions {
  /** Require a known baseline before replacing a whole collection with an edited copy. */
  forUpdate?: boolean;
}

export interface SettingsStorageAdapter {
  get(key: string, options?: StorageReadOptions): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  onChange?(listener: (changes: Record<string, { newValue?: unknown }>) => void): () => void;
  areaFor?(key: string): StorageAreaName;
}

// A rejected sync write can leave an older value readable in sync, even after a reload.
const pendingKey = (key: string): string => `${key}_pending`;

async function readArea(
  area: chrome.storage.StorageArea | undefined,
  keys: string | string[],
): Promise<Record<string, unknown> | undefined> {
  try {
    return await area?.get<Record<string, unknown>>(keys);
  } catch {
    // An empty result is a successful read. Only a missing or failing area returns undefined.
    return undefined;
  }
}

export class ChromeSyncStorageAdapter implements SettingsStorageAdapter {
  private readonly areas = new Map<string, StorageAreaName>();

  constructor(
    private readonly watchedKeys: readonly string[] = [SETTINGS_STORAGE_KEY, HIDDEN_TAGS_STORAGE_KEY],
  ) {}

  areaFor(key: string): StorageAreaName {
    const storage = globalThis.chrome?.storage;
    return this.areas.get(key) ?? (storage?.sync ? 'sync' : storage?.local ? 'local' : 'memory');
  }

  async get(key: string, options?: StorageReadOptions): Promise<unknown> {
    const storage = globalThis.chrome?.storage;
    const pending = pendingKey(key);
    const pendingTags = pendingKey(HIDDEN_TAGS_STORAGE_KEY);
    const keys = key === SETTINGS_STORAGE_KEY ? [key, pending, pendingTags, LAST_TAB_STORAGE_KEY] : [key, pending];
    let [synced, local] = await Promise.all([
      readArea(storage?.sync, key),
      readArea(storage?.local, keys),
    ]);

    if (options?.forUpdate) {
      // Local storage may hold a newer, pending edit. A successful sync save
      // clears that copy, so neither failed read means the collection is empty.
      if (storage?.local && !local) local = await readArea(storage.local, keys);
      if (storage?.sync && !synced && !local?.[pending]) synced = await readArea(storage.sync, key);
      if ((storage?.local && !local) || (storage?.sync && !synced && !local?.[pending])) {
        throw new Error('Settings storage unavailable');
      }
    }

    // Retry a failed deletion even when the user has disabled hidden-tag persistence.
    if (storage?.sync && local?.[pendingTags] === 'remove') {
      await this.remove(HIDDEN_TAGS_STORAGE_KEY).catch(() => {});
      if (key === HIDDEN_TAGS_STORAGE_KEY) {
        return undefined;
      }
    }

    const source = synced && !local?.[pending] ? synced : local;
    if (!source) {
      this.areas.set(key, 'memory');
      throw new Error('Settings storage unavailable');
    }
    this.areas.set(key, source === synced ? 'sync' : 'local');
    // The startup choice may have changed on another device while no page was listening.
    if (key === SETTINGS_STORAGE_KEY && source[key] !== undefined &&
        local?.[LAST_TAB_STORAGE_KEY] !== undefined && sanitizeSettings(source[key]).startupTab !== 'last') {
      await storage?.local?.remove(LAST_TAB_STORAGE_KEY).catch(() => {});
    }
    return source[key];
  }

  set(key: string, value: unknown): Promise<void> {
    return this.write(key, value);
  }

  remove(key: string): Promise<void> {
    return this.write(key, undefined);
  }

  private async trySyncWrite(key: string, value: unknown): Promise<boolean> {
    const sync = globalThis.chrome?.storage?.sync;
    if (!sync) {
      return false;
    }
    try {
      if (value === undefined) {
        await sync.remove(key);
      } else {
        // Do not discard the local value until sync can be read again.
        if (this.areaFor(key) === 'local') {
          await sync.get(key);
        }
        await sync.set({ [key]: value });
      }
      return true;
    } catch {
      return false;
    }
  }

  private async write(key: string, value: unknown): Promise<void> {
    const local = globalThis.chrome?.storage?.local;
    const pending = pendingKey(key);
    if (await this.trySyncWrite(key, value)) {
      this.areas.set(key, 'sync');
      // Cleaning up a previous fallback is independent of the successful sync write.
      await local?.remove([key, pending]);
      return;
    }

    this.areas.set(key, 'memory');
    if (!local) {
      return;
    }
    if (value === undefined) {
      await local.remove(key);
      // Keep only a deletion marker so an old synced filter cannot reappear.
      await local.set({ [pending]: 'remove' });
    } else {
      await local.set({ [key]: value, [pending]: 'set' });
    }
    this.areas.set(key, 'local');
  }

  onChange(listener: (changes: Record<string, { newValue?: unknown }>) => void): () => void {
    const storage = globalThis.chrome?.storage;
    const events = storage?.onChanged;
    if (!events) {
      return () => {};
    }
    let active = true;
    const resumeSync = async (key: string): Promise<void> => {
      // A failed read may have recovered, but an unsaved local edit still takes priority.
      const pending = pendingKey(key);
      const [data, local] = await Promise.all([
        readArea(storage.sync, key),
        readArea(storage.local, pending),
      ]);
      if (active && data && !local?.[pending] && this.areaFor(key) === 'local') {
        this.areas.set(key, 'sync');
        listener({ [key]: { newValue: data[key] } });
      }
    };
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName !== 'sync' && areaName !== 'local') {
        return;
      }
      const relevant: Record<string, chrome.storage.StorageChange> = {};
      for (const key of this.watchedKeys) {
        const change = changes[key];
        const marker = changes[pendingKey(key)];
        const usingLocal = this.areaFor(key) === 'local';
        // The marker can disappear without a sync event if the synced value didn't change.
        const resumed = areaName === 'sync' ? change : marker && !marker.newValue;
        if (usingLocal && resumed) {
          if (storage.sync) {
            void resumeSync(key);
          }
          continue;
        }
        if (areaName === 'local' && !usingLocal && !marker?.newValue) {
          continue;
        }
        if (change || (marker?.newValue === 'remove' && !usingLocal)) {
          this.areas.set(key, areaName);
          relevant[key] = change ?? {};
        }
      }
      if (Object.keys(relevant).length > 0) {
        listener(relevant);
      }
    };
    events.addListener(handler);
    return () => {
      active = false;
      events.removeListener(handler);
    };
  }
}

type SettingsListener = (settings: ExtensionSettings) => void;
type HiddenTagsListener = (tags: string[]) => void;

/**
 * Reactive settings store backed by Chrome sync storage with a local fallback.
 * Only stores lightweight UI preferences and optional hidden-tag filter names — never task content or tokens.
 */
export class SettingsStore {
  private current: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private pendingWrite: Promise<void> | null = null;
  private lastTabWrite: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<SettingsListener>();
  private readonly hiddenTagsListeners = new Set<HiddenTagsListener>();
  private stopExternalListener: (() => void) | null = null;

  constructor(private readonly storage: SettingsStorageAdapter = new ChromeSyncStorageAdapter()) {}

  get(): ExtensionSettings {
    return { ...this.current, tabs: this.current.tabs.map(tab => ({ ...tab })) };
  }

  get storageArea(): StorageAreaName {
    return this.storage.areaFor?.(SETTINGS_STORAGE_KEY) ?? 'memory';
  }

  async load(): Promise<ExtensionSettings> {
    const initial = this.current;
    try {
      const raw = await this.storage.get(SETTINGS_STORAGE_KEY);
      if (!this.pendingWrite && this.current === initial) {
        this.applyNext(sanitizeSettings(raw));
      }
    } catch {
      // Keep defaults if storage is temporarily unavailable
    }
    return this.get();
  }

  async update(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const next = sanitizeSettings({ ...this.current, ...patch });
    // Rapid drag and toggle operations must reach sync (or its fallback) in order.
    const write = (this.pendingWrite ?? Promise.resolve())
      .then(() => this.storage.set(SETTINGS_STORAGE_KEY, next))
      .catch(() => { /* Keep the current settings in memory. */ });
    this.pendingWrite = write;
    const clearingLastTab = patch.startupTab !== undefined && next.startupTab !== 'last'
      ? this.writeLastTab(null) : undefined;
    this.applyNext(next);
    await write;
    if (this.pendingWrite === write) this.pendingWrite = null;
    await clearingLastTab;
    if (patch.persistHiddenTags === false) {
      await this.clearHiddenTags();
    }
    return this.get();
  }

  async reset(): Promise<ExtensionSettings> {
    return this.update(DEFAULT_SETTINGS);
  }

  /** The startup preference can sync, but the last selection belongs to this device. */
  async loadLastTab(): Promise<TabId | null> {
    if (this.current.startupTab !== 'last') return null;
    await this.lastTabWrite;
    const local = await readArea(globalThis.chrome?.storage?.local, LAST_TAB_STORAGE_KEY);
    const id = local?.[LAST_TAB_STORAGE_KEY];
    return this.current.startupTab === 'last' && isTabId(id) ? id : null;
  }

  async saveLastTab(id: TabId): Promise<void> {
    if (this.current.startupTab !== 'last' ||
        !this.current.tabs.some(tab => tab.id === id && tab.visible)) return;
    await this.writeLastTab(id);
  }

  private writeLastTab(id: TabId | null): Promise<void> {
    this.lastTabWrite = this.lastTabWrite.then(async () => {
      const local = globalThis.chrome?.storage?.local;
      if (id === null) await local?.remove(LAST_TAB_STORAGE_KEY);
      else await local?.set({ [LAST_TAB_STORAGE_KEY]: id });
    }).catch(() => { /* Navigation still works without local storage. */ });
    return this.lastTabWrite;
  }

  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeHiddenTags(listener: HiddenTagsListener): () => void {
    this.hiddenTagsListeners.add(listener);
    return () => {
      this.hiddenTagsListeners.delete(listener);
    };
  }

  async loadHiddenTags(): Promise<string[]> {
    if (!this.current.persistHiddenTags) {
      return [];
    }
    try {
      const raw = await this.storage.get(HIDDEN_TAGS_STORAGE_KEY);
      return sanitizeHiddenTags(raw);
    } catch {
      return [];
    }
  }

  async saveHiddenTags(tags: Iterable<string>): Promise<void> {
    if (!this.current.persistHiddenTags) {
      return;
    }
    const sanitized = sanitizeHiddenTags(Array.from(tags));
    try {
      if (sanitized.length === 0) {
        await this.storage.remove(HIDDEN_TAGS_STORAGE_KEY);
      } else {
        await this.storage.set(HIDDEN_TAGS_STORAGE_KEY, sanitized);
      }
    } catch {
      // Non-fatal
    }
  }

  async clearHiddenTags(): Promise<void> {
    try {
      await this.storage.remove(HIDDEN_TAGS_STORAGE_KEY);
    } catch {
      // Non-fatal
    }
  }

  startSyncListener(): void {
    if (this.stopExternalListener || !this.storage.onChange) {
      return;
    }
    this.stopExternalListener = this.storage.onChange((changes) => {
      const settingsChange = changes[SETTINGS_STORAGE_KEY];
      if (settingsChange && !this.pendingWrite) {
        const next = sanitizeSettings(settingsChange.newValue);
        if (this.current.startupTab === 'last' && next.startupTab !== 'last') {
          void this.writeLastTab(null);
        }
        this.applyNext(next);
      }

      const hiddenTagsChange = changes[HIDDEN_TAGS_STORAGE_KEY];
      if (hiddenTagsChange && this.current.persistHiddenTags) {
        const nextHiddenTags = sanitizeHiddenTags(hiddenTagsChange.newValue);
        for (const listener of this.hiddenTagsListeners) {
          listener(nextHiddenTags);
        }
      }
    });
  }

  stopSyncListener(): void {
    this.stopExternalListener?.();
    this.stopExternalListener = null;
  }

  private applyNext(next: ExtensionSettings): void {
    if (areSettingsEqual(this.current, next)) {
      return;
    }
    this.current = next;
    const snapshot = this.get();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
