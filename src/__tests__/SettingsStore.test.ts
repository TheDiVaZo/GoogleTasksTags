import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  HIDDEN_TAGS_STORAGE_KEY,
  sanitizeHiddenTags,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import { SettingsStore, type SettingsStorageAdapter } from '../settings/SettingsStore';

function createMemoryAdapter(): SettingsStorageAdapter & {
  data: Map<string, unknown>;
  triggerChange: (changes: Record<string, { newValue?: unknown }>) => void;
} {
  const data = new Map<string, unknown>();
  const listeners = new Set<(changes: Record<string, { newValue?: unknown }>) => void>();

  return {
    data,
    async get(key) {
      return data.get(key);
    },
    async set(key, value) {
      data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    triggerChange(changes) {
      for (const listener of listeners) {
        listener(changes);
      }
    },
  };
}

describe('settingsSchema', () => {
  it('requires opt-in for hidden tags and respects a previously saved choice', () => {
    expect(DEFAULT_SETTINGS.persistHiddenTags).toBe(false);
    expect(sanitizeSettings({ language: 'ru' }).persistHiddenTags).toBe(false);
    expect(sanitizeSettings({ persistHiddenTags: true }).persistHiddenTags).toBe(true);
  });

  it('merges partial and invalid values safely with defaults', () => {
    const merged = sanitizeSettings({
      language: 'ru',
      showNativeTags: false,
      tagsSortOrder: 'count_desc',
      showListBadge: 'invalid-bool',
      unknownKey: 123,
    });

    expect(merged).toEqual({
      ...DEFAULT_SETTINGS,
      language: 'ru',
      showNativeTags: false,
      tagsSortOrder: 'count_desc',
      showListBadge: true,
    });

    expect(sanitizeSettings({ language: 'de' }).language).toBe('auto');
    expect(sanitizeSettings({ tagsSortOrder: 'bad' }).tagsSortOrder).toBe('asc');
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('sanitizes and deduplicates hidden tags list', () => {
    expect(sanitizeHiddenTags([' work ', '', 42, 'work', 'home'])).toEqual(['work', 'home']);
    expect(sanitizeHiddenTags('not-an-array')).toEqual([]);
  });
});

describe('SettingsStore', () => {
  it('shows the list board by default and saves its visibility independently of other tabs', async () => {
    const adapter = createMemoryAdapter();
    adapter.data.set(SETTINGS_STORAGE_KEY, { showTagsTab: false });
    const store = new SettingsStore(adapter);
    expect((await store.load()).showListsTab).toBe(true);
    await store.update({ showListsTab: false });
    const reopened = new SettingsStore(adapter);
    expect(await reopened.load()).toMatchObject({
      showSearchTab: true, showListsTab: false, showTagsTab: false,
    });
    expect((await reopened.reset()).showListsTab).toBe(true);
  });

  it('loads, updates, resets, and persists settings via adapter', async () => {
    const adapter = createMemoryAdapter();
    adapter.data.set(SETTINGS_STORAGE_KEY, { showNativeListsToolbar: false });
    const store = new SettingsStore(adapter);

    const listener = vi.fn();
    store.subscribe(listener);

    const loaded = await store.load();
    expect(loaded.language).toBe('auto');
    expect(loaded.showNativeListsToolbar).toBe(false);
    expect(loaded.showNativeTags).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    const updated = await store.update({
      language: 'en',
      tagsSortOrder: 'desc',
      showListBadgeIcon: false,
    });
    expect(updated.language).toBe('en');
    expect(updated.tagsSortOrder).toBe('desc');
    expect(updated.showListBadgeIcon).toBe(false);
    expect(adapter.data.get(SETTINGS_STORAGE_KEY)).toEqual(updated);

    const reset = await store.reset();
    expect(reset).toEqual(DEFAULT_SETTINGS);
    expect(adapter.data.get(SETTINGS_STORAGE_KEY)).toEqual(DEFAULT_SETTINGS);
  });

  it('notifies subscribers on external sync storage changes', () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);
    const settingsListener = vi.fn();
    const hiddenTagsListener = vi.fn();

    store.subscribe(settingsListener);
    store.subscribeHiddenTags(hiddenTagsListener);
    store.startSyncListener();

    adapter.triggerChange({
      [SETTINGS_STORAGE_KEY]: { newValue: { showSearchTab: false, persistHiddenTags: true } },
      [HIDDEN_TAGS_STORAGE_KEY]: { newValue: ['urgent', 'work'] },
    });

    expect(store.get().showSearchTab).toBe(false);
    expect(settingsListener).toHaveBeenCalledTimes(1);
    expect(hiddenTagsListener).toHaveBeenCalledWith(['urgent', 'work']);

    store.stopSyncListener();
  });

  it('saves, loads, and clears persisted hidden tags', async () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);

    await store.saveHiddenTags(['private']);
    expect(adapter.data.has(HIDDEN_TAGS_STORAGE_KEY)).toBe(false);

    await store.update({ persistHiddenTags: true });
    await store.saveHiddenTags(['alpha', 'beta']);
    expect(await store.loadHiddenTags()).toEqual(['alpha', 'beta']);

    await store.saveHiddenTags([]);
    expect(adapter.data.has(HIDDEN_TAGS_STORAGE_KEY)).toBe(false);
  });

  it('clears hidden tags on opt-out and reset even with no open Tasks tab', async () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);
    await store.update({ persistHiddenTags: true });
    await store.saveHiddenTags(['one']);
    await store.update({ persistHiddenTags: false });
    expect(adapter.data.has(HIDDEN_TAGS_STORAGE_KEY)).toBe(false);

    await store.update({ persistHiddenTags: true });
    await store.saveHiddenTags(['two']);
    await store.reset();
    expect(adapter.data.has(HIDDEN_TAGS_STORAGE_KEY)).toBe(false);
    expect(store.get().persistHiddenTags).toBe(false);
  });
});
