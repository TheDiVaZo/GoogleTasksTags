import {
  areSettingsEqual,
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  HIDDEN_TAGS_STORAGE_KEY,
  sanitizeHiddenTags,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from './settingsSchema';

export interface SettingsStorageAdapter {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  onChange?(listener: (changes: Record<string, { newValue?: unknown }>) => void): () => void;
}

export class ChromeSyncStorageAdapter implements SettingsStorageAdapter {
  async get(key: string): Promise<unknown> {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
      return undefined;
    }
    const data = await chrome.storage.sync.get(key);
    return data[key];
  }

  async set(key: string, value: unknown): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
      return;
    }
    await chrome.storage.sync.set({ [key]: value });
  }

  async remove(key: string): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
      return;
    }
    await chrome.storage.sync.remove(key);
  }

  onChange(listener: (changes: Record<string, { newValue?: unknown }>) => void): () => void {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
      return () => {};
    }
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (areaName !== 'sync') {
        return;
      }
      listener(changes);
    };
    chrome.storage.onChanged.addListener(handler);
    return () => {
      chrome.storage.onChanged.removeListener(handler);
    };
  }
}

type SettingsListener = (settings: ExtensionSettings) => void;
type HiddenTagsListener = (tags: string[]) => void;

/**
 * Reactive settings store backed by `chrome.storage.sync` (via SettingsStorageAdapter).
 * Only stores lightweight UI preferences and optional hidden-tag filter names — never task content or tokens.
 */
export class SettingsStore {
  private current: ExtensionSettings = { ...DEFAULT_SETTINGS };
  private readonly listeners = new Set<SettingsListener>();
  private readonly hiddenTagsListeners = new Set<HiddenTagsListener>();
  private stopExternalListener: (() => void) | null = null;

  constructor(private readonly storage: SettingsStorageAdapter = new ChromeSyncStorageAdapter()) {}

  get(): ExtensionSettings {
    return { ...this.current };
  }

  async load(): Promise<ExtensionSettings> {
    try {
      const raw = await this.storage.get(SETTINGS_STORAGE_KEY);
      const next = sanitizeSettings(raw);
      this.applyNext(next);
    } catch {
      // Keep defaults if storage is temporarily unavailable
    }
    return this.get();
  }

  async update(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
    const next = sanitizeSettings({ ...this.current, ...patch });
    this.applyNext(next);
    try {
      await this.storage.set(SETTINGS_STORAGE_KEY, next);
    } catch {
      // Non-fatal: keep optimistic in-memory settings
    }
    return this.get();
  }

  async reset(): Promise<ExtensionSettings> {
    const next: ExtensionSettings = { ...DEFAULT_SETTINGS };
    this.applyNext(next);
    try {
      await this.storage.set(SETTINGS_STORAGE_KEY, next);
    } catch {
      // Non-fatal
    }
    return this.get();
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
    try {
      const raw = await this.storage.get(HIDDEN_TAGS_STORAGE_KEY);
      return sanitizeHiddenTags(raw);
    } catch {
      return [];
    }
  }

  async saveHiddenTags(tags: Iterable<string>): Promise<void> {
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
      if (settingsChange) {
        const next = sanitizeSettings(settingsChange.newValue);
        this.applyNext(next);
      }

      const hiddenTagsChange = changes[HIDDEN_TAGS_STORAGE_KEY];
      if (hiddenTagsChange) {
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
