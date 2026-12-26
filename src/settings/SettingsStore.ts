import { currentAccountId, scopedKey } from '../shared/account';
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

import { SettingsRepository, type SettingsStorageAdapter, type StorageAreaName } from './SettingsRepository';
export type { SettingsStorageAdapter } from './SettingsRepository';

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

type SettingsListener = (settings: ExtensionSettings, restored?: boolean) => void;
type HiddenTagsListener = (tags: string[]) => void;

/**
 * Reactive settings store backed by the local repository.
 * Only stores lightweight UI preferences and optional hidden-tag filter names — never task content or tokens.
 */
export class SettingsStore {
  private current: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private accountEpoch = 0;
  private pendingWrite: Promise<void> | null = null;
  private lastTabWrite: Promise<void> = Promise.resolve();
  private readonly lastTabKey: string;
  private readonly listeners = new Set<SettingsListener>();
  private readonly hiddenTagsListeners = new Set<HiddenTagsListener>();
  private stopExternalListener: (() => void) | null = null;

  constructor(private readonly storage: SettingsStorageAdapter = new SettingsRepository()) {
    this.lastTabKey = scopedKey(LAST_TAB_STORAGE_KEY, storage.accountId ?? currentAccountId());
  }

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
    const account = this.accountEpoch;
    const base = this.current;
    const next = sanitizeSettings({ ...base, ...patch });
    // Rapid drag and toggle operations must reach the worker in order.
    const write = (this.pendingWrite ?? Promise.resolve())
      .then(() => {
        if (account === this.accountEpoch) return this.storage.set(SETTINGS_STORAGE_KEY, next, base);
      })
      .catch(() => { /* Keep the current settings in memory. */ });
    this.pendingWrite = write;
    const clearingLastTab = patch.startupTab !== undefined && next.startupTab !== 'last'
      ? this.writeLastTab(null) : undefined;
    this.applyNext(next);
    await write;
    if (this.pendingWrite === write) this.pendingWrite = null;
    await clearingLastTab;
    if (account === this.accountEpoch && patch.persistHiddenTags === false) {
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
    const local = await readArea(globalThis.chrome?.storage?.local, this.lastTabKey);
    const id = local?.[this.lastTabKey];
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
      if (id === null) await local?.remove(this.lastTabKey);
      else await local?.set({ [this.lastTabKey]: id });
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
      const restoringPersistence = settingsChange?.restored && !this.current.persistHiddenTags;
      if (settingsChange?.switched) this.accountEpoch++;
      if (settingsChange && (!this.pendingWrite || settingsChange.restored)) {
        const next = sanitizeSettings(settingsChange.newValue);
        if (this.current.startupTab === 'last' && next.startupTab !== 'last') {
          void this.writeLastTab(null);
        }
        this.applyNext(next, settingsChange.restored);
      }

      const hiddenTagsChange = changes[HIDDEN_TAGS_STORAGE_KEY];
      if ((hiddenTagsChange || restoringPersistence) && this.current.persistHiddenTags) {
        const nextHiddenTags = sanitizeHiddenTags(hiddenTagsChange?.newValue);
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

  private applyNext(next: ExtensionSettings, restored = false): void {
    if (areSettingsEqual(this.current, next)) {
      return;
    }
    this.current = next;
    const snapshot = this.get();
    for (const listener of this.listeners) {
      if (restored) listener(snapshot, true);
      else listener(snapshot);
    }
  }
}
