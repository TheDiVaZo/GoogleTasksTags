import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsStore } from '../settings/SettingsStore';
import { DEFAULT_SETTINGS, HIDDEN_TAGS_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../settings/settingsSchema';

type Changes = Record<string, chrome.storage.StorageChange>;
type Listener = (changes: Changes, area: string) => void;

function mockStorage(withSync = true) {
  const listeners = new Set<Listener>();
  function emit(changes: Changes, area: string) {
    for (const listener of listeners) {
      listener(changes, area);
    }
  }

  function createArea(name: string) {
    const data: Record<string, unknown> = {};
    return {
      data,
      get: vi.fn(async (keys: string | string[]) =>
        Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, data[k]]))),
      set: vi.fn(async (items: Record<string, unknown>) => {
        const changes: Changes = {};
        for (const [key, value] of Object.entries(items)) {
          if (JSON.stringify(data[key]) !== JSON.stringify(value)) {
            changes[key] = { oldValue: data[key], newValue: value };
            data[key] = value;
          }
        }
        emit(changes, name);
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        const changes: Changes = {};
        for (const key of [keys].flat()) {
          if (key in data) {
            changes[key] = { oldValue: data[key] };
            delete data[key];
          }
        }
        emit(changes, name);
      }),
    };
  }

  const local = createArea('local');
  const sync = createArea('sync');
  const onChanged = {
    addListener: (listener: Listener) => listeners.add(listener),
    removeListener: (listener: Listener) => listeners.delete(listener),
  };
  vi.stubGlobal('chrome', { storage: { local, sync: withSync ? sync : undefined, onChanged } });
  return { local, sync, emit, listeners };
}

afterEach(() => vi.unstubAllGlobals());

describe('ChromeSyncStorageAdapter', () => {
  it('prefers sync and ignores unrelated storage events', async () => {
    const { local, sync, emit } = mockStorage();
    sync.data[SETTINGS_STORAGE_KEY] = { language: 'en' };
    local.data[SETTINGS_STORAGE_KEY] = { language: 'ru' };
    const store = new SettingsStore();
    store.startSyncListener();
    expect((await store.load()).language).toBe('en');
    expect(store.storageArea).toBe('sync');
    for (const area of ['local', 'session', 'managed']) {
      emit({ [SETTINGS_STORAGE_KEY]: { newValue: { language: 'ru' } } }, area);
    }
    expect(store.get().language).toBe('en');
    await store.update({ showListBadge: false });
    expect(sync.data[SETTINGS_STORAGE_KEY]).toEqual(store.get());
    expect(local.set).not.toHaveBeenCalled();
  });

  it('persists settings and opted-in tags locally and notifies open tabs without sync', async () => {
    const { local, listeners } = mockStorage(false);
    const popup = new SettingsStore();
    const tab = new SettingsStore();
    const tagsChanged = vi.fn();
    tab.subscribeHiddenTags(tagsChanged);
    tab.startSyncListener();
    await popup.update({ persistHiddenTags: true, language: 'ru' });
    expect(tab.get()).toEqual(popup.get());
    expect(tab.storageArea).toBe('local');
    await tab.saveHiddenTags(['alpha', 'beta', 'alpha']);
    expect(tagsChanged).toHaveBeenCalledWith(['alpha', 'beta']);

    const reopened = new SettingsStore();
    expect(await reopened.load()).toEqual(popup.get());
    expect(await reopened.loadHiddenTags()).toEqual(['alpha', 'beta']);
    await popup.reset();
    expect(tab.get()).toEqual(DEFAULT_SETTINGS);
    expect(local.data).not.toHaveProperty(HIDDEN_TAGS_STORAGE_KEY);
    tab.stopSyncListener();
    expect(listeners.size).toBe(0);
  });

  it('uses local if sync is present but reading it fails', async () => {
    const { local, sync } = mockStorage();
    sync.get.mockRejectedValue(new Error('Unavailable'));
    local.data[SETTINGS_STORAGE_KEY] = { language: 'ru', persistHiddenTags: true };
    local.data[HIDDEN_TAGS_STORAGE_KEY] = ['one'];
    const store = new SettingsStore();
    expect((await store.load()).language).toBe('ru');
    expect(await store.loadHiddenTags()).toEqual(['one']);
    expect(store.storageArea).toBe('local');
    await store.update({ language: 'en' });
    expect((await new SettingsStore().load()).language).toBe('en');
    sync.get.mockReset();
    await store.update({ showListBadge: false });
    expect(store.storageArea).toBe('sync');
    expect(sync.data[SETTINGS_STORAGE_KEY]).toEqual(store.get());
  });

  it('can still use sync when local storage is blocked', async () => {
    const { local, sync } = mockStorage();
    local.get.mockRejectedValue(new Error('Unavailable'));
    local.remove.mockRejectedValue(new Error('Unavailable'));
    const store = new SettingsStore();
    await store.load();
    await store.update({ language: 'ru' });
    expect(store.storageArea).toBe('sync');
    expect(local.set).not.toHaveBeenCalled();
    expect(sync.data[SETTINGS_STORAGE_KEY]).toEqual(store.get());
  });

  it('resumes live sync updates after a failed read when there are no pending edits', async () => {
    const { sync } = mockStorage();
    sync.get.mockRejectedValueOnce(new Error('Unavailable'));
    const tab = new SettingsStore();
    tab.startSyncListener();
    await tab.load();
    expect(tab.storageArea).toBe('local');
    await new SettingsStore().update({ language: 'ru' });
    await vi.waitFor(() => expect(tab.get().language).toBe('ru'));
    expect(tab.storageArea).toBe('sync');
  });

  it('keeps a rejected write across popup reloads until a successful sync save', async () => {
    const { local, sync } = mockStorage();
    sync.data[SETTINGS_STORAGE_KEY] = { language: 'en' };
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    const tab = new SettingsStore();
    tab.startSyncListener();
    await tab.load();
    await new SettingsStore().update({ language: 'ru' });
    expect(tab.get().language).toBe('ru');
    expect(tab.storageArea).toBe('local');
    const popup = new SettingsStore();
    expect((await popup.load()).language).toBe('ru');
    await popup.update({ showSearchTab: false });
    await vi.waitFor(() => expect(tab.get()).toEqual(popup.get()));
    expect(tab.storageArea).toBe('sync');
    expect(local.data).not.toHaveProperty(SETTINGS_STORAGE_KEY);
    expect(sync.data[SETTINGS_STORAGE_KEY]).toEqual(popup.get());
  });

  it('refreshes other tabs if switching back to an unchanged sync value', async () => {
    const { sync } = mockStorage();
    sync.data[SETTINGS_STORAGE_KEY] = DEFAULT_SETTINGS;
    const tab = new SettingsStore();
    tab.startSyncListener();
    const popup = new SettingsStore();
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    await popup.update({ language: 'ru' });
    expect(tab.get().language).toBe('ru');
    await popup.update({ language: 'auto' });
    await vi.waitFor(() => expect(tab.get()).toEqual(DEFAULT_SETTINGS));
    expect(tab.storageArea).toBe('sync');
  });

  it('erases local tag names even if sync removal fails and never restores the stale filter', async () => {
    const { local, sync } = mockStorage();
    const store = new SettingsStore();
    await store.update({ persistHiddenTags: true });
    await store.saveHiddenTags(['old']);
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    await store.saveHiddenTags(['new']);
    expect(await store.loadHiddenTags()).toEqual(['new']);
    sync.remove.mockRejectedValueOnce(new Error('Unavailable'));
    await store.update({ persistHiddenTags: false });
    expect(local.data).not.toHaveProperty(HIDDEN_TAGS_STORAGE_KEY);
    const reopened = new SettingsStore();
    await reopened.load();
    expect(sync.data).not.toHaveProperty(HIDDEN_TAGS_STORAGE_KEY);
    await reopened.update({ persistHiddenTags: true });
    expect(await reopened.loadHiddenTags()).toEqual([]);
  });

  it('keeps changes in memory when neither area is writable', async () => {
    const { local, sync } = mockStorage();
    sync.set.mockRejectedValue(new Error('Unavailable'));
    local.set.mockRejectedValue(new Error('Unavailable'));
    const store = new SettingsStore();
    await store.update({ language: 'ru' });
    expect(store.get().language).toBe('ru');
    expect(store.storageArea).toBe('memory');
  });
});
