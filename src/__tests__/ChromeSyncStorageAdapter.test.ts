import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { BoardStore, renameBoardFilterTags } from '../settings/BoardStore';
import { ChromeSyncStorageAdapter, SettingsStore } from '../settings/SettingsStore';
import {
  DEFAULT_SETTINGS, HIDDEN_TAGS_STORAGE_KEY, LAST_TAB_STORAGE_KEY, SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import { DEFAULT_TABS, reorderTabs } from '../settings/tabs';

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

describe('board preferences', () => {
  it('renames tags in the latest local filter, updating open boards and skipping unrelated boards', async () => {
    const { sync, local } = mockStorage();
    const page = new BoardStore(vi.fn());
    await page.start();
    const settings = defaultBoardSettings();
    settings.filters.children.push({ field: 'tags', operator: 'any', value: ['work'] });
    await page.apply('search', settings);
    await page.apply('tags', { ...defaultBoardSettings(), hideEmpty: false });
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    await page.apply('search', { ...settings, hideEmpty: false });
    expect(local.data.gtt_board_search_v1).toBeDefined();
    sync.set.mockClear();

    await renameBoardFilterTags(new ChromeSyncStorageAdapter(), 'work', 'office');
    const expected = defaultBoardSettings();
    expected.filters.children.push({ field: 'tags', operator: 'any', value: ['office'] });
    expected.hideEmpty = false;
    expect(sync.set).toHaveBeenCalledExactlyOnceWith({ gtt_board_search_v1: expected });
    expect(local.data).toEqual({});
    await vi.waitFor(() => expect(page.getSettings('search')).toEqual(expected));
    page.stop();
  });

  it('isolates all five views and never saves live search text or the system star rule', async () => {
    const { sync, local, listeners } = mockStorage();
    const page = new BoardStore(vi.fn());
    const otherPage = new BoardStore(vi.fn());
    await Promise.all([page.start(), otherPage.start()]);
    page.setQuery('native', 'native search');
    page.setQuery('lists', 'private task title');
    page.setQuery('tags', 'another query');
    page.setQuery('starred', 'private starred search');
    expect(sync.set).not.toHaveBeenCalled();
    const tags = defaultBoardSettings();
    tags.filters.children.push({ field: 'tags', operator: 'any', value: ['work'] });
    tags.hideEmpty = false;
    await page.apply('tags', tags);
    const search = defaultBoardSettings();
    search.sorting.push({ field: 'title', direction: 'asc' });
    await page.apply('search', search);
    const starred = defaultBoardSettings();
    starred.filters.children.push({ field: 'list', operator: 'any', value: ['list-1'] });
    starred.sorting.push({ field: 'due', direction: 'desc' });
    await page.apply('starred', starred);
    expect(page.getQuery('native')).toBe('native search');
    expect(page.getQuery('lists')).toBe('private task title');
    expect(page.getQuery('tags')).toBe('another query');
    expect(page.getQuery('starred')).toBe('private starred search');
    expect(otherPage.getQuery('starred')).toBe('');
    expect(otherPage.getQuery('lists')).toBe('');
    expect(otherPage.getSettings('native')).toEqual(defaultBoardSettings());
    expect(otherPage.getSettings('lists')).toEqual(defaultBoardSettings());
    expect(otherPage.getSettings('tags')).toEqual(tags);
    expect(otherPage.getSettings('search')).toEqual(search);
    expect(otherPage.getSettings('starred')).toEqual(starred);
    expect(sync.data.gtt_board_starred_v1).toEqual(starred);
    expect(Object.values(sync.data)).toEqual([tags, search, starred]);
    expect(local.data).toEqual({});
    page.stop();
    otherPage.stop();
    expect(listeners.size).toBe(0);
  });

  it('keeps All Tasks filters, drops its sorting and starts Tasks by List with independent defaults', async () => {
    const { sync } = mockStorage();
    const old = defaultBoardSettings();
    old.sorting.push({ field: 'due', direction: 'desc' });
    old.filters.children.push({ field: 'status', operator: 'needsAction' });
    old.hideEmpty = false;
    sync.data.gtt_board_lists_v1 = old;
    const page = new BoardStore(vi.fn());
    await page.start();
    expect(page.getSettings('native')).toEqual({ ...old, sorting: [] });
    expect(sync.data.gtt_board_lists_v1).toEqual({ filters: old.filters, hideEmpty: false });
    expect(page.getSettings('lists')).toEqual(defaultBoardSettings());

    const lists = defaultBoardSettings();
    lists.sorting.push({ field: 'title', direction: 'asc' });
    await page.apply('lists', lists);
    await sync.set({ gtt_board_lists_v1: { ...old, hideEmpty: true } });
    expect(page.getSettings('native')).toEqual({ ...old, sorting: [], hideEmpty: true });
    await page.apply('native', old);
    expect(sync.data.gtt_board_lists_v1).toEqual({ filters: old.filters, hideEmpty: false });
    expect(page.getSettings('lists')).toEqual(lists);
    expect(sync.data.gtt_board_by_list_v1).toEqual(lists);
    page.stop();
  });

  it('syncs tag sorting and grouping per board, remembering grouping after removing the last rule', async () => {
    const { sync } = mockStorage();
    sync.data.gtt_board_lists_v1 = { groupBySort: true, hideEmpty: false };
    const page = new BoardStore(vi.fn());
    const other = new BoardStore(vi.fn());
    await page.start();
    await other.start();
    expect(sync.data.gtt_board_lists_v1).toEqual({ filters: defaultBoardSettings().filters, hideEmpty: false });
    const settings = defaultBoardSettings();
    settings.sorting.push({ field: 'tags', direction: 'desc' });
    settings.groupBySort = true;
    await page.apply('tags', settings);
    expect(other.getSettings('tags')).toEqual(settings);
    expect(other.getSettings('lists').groupBySort).toBe(false);
    await page.apply('native', settings);
    expect(other.getSettings('native')).toEqual(defaultBoardSettings());
    expect(sync.data.gtt_board_lists_v1).toEqual({ filters: settings.filters, hideEmpty: true });
    await page.apply('tags', { ...settings, sorting: [] });
    expect(other.getSettings('tags')).toEqual({ ...settings, sorting: [] });
    await other.apply('tags', defaultBoardSettings());
    expect(page.getSettings('tags').groupBySort).toBe(false);
    page.stop();
    other.stop();
  });

  it('reopens locally saved filters when sync rejects a write, then resets on all pages', async () => {
    const { sync, local } = mockStorage();
    const page = new BoardStore(vi.fn());
    await page.start();
    const lists = defaultBoardSettings();
    lists.sorting.push({ field: 'due', direction: 'desc' });
    await page.apply('lists', lists);
    lists.filters.children.push({ field: 'due', operator: 'tomorrow' });
    lists.groupBySort = true;
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    await page.apply('lists', lists);
    const reopened = new BoardStore(vi.fn());
    await reopened.start();
    expect(reopened.getSettings('lists')).toEqual(lists);
    await reopened.apply('lists', lists);
    expect(Object.values(sync.data)).toEqual([lists]);
    expect(local.data).toEqual({});
    await reopened.apply('lists', defaultBoardSettings());
    await vi.waitFor(() => expect(page.getSettings('lists')).toEqual(defaultBoardSettings()));
    expect(local.data).toEqual({});
    page.stop();
    reopened.stop();
  });

  it('does not let an earlier read or delayed write undo a more recent Apply', async () => {
    const { sync } = mockStorage();
    const page = new BoardStore(vi.fn());
    const loading = page.start();
    const first = page.apply('search', { ...defaultBoardSettings(), hideEmpty: false });
    const last = page.apply('search', defaultBoardSettings());
    await Promise.all([loading, first, last]);
    expect(page.getSettings('search')).toEqual(defaultBoardSettings());
    expect(Object.values(sync.data)).toEqual([defaultBoardSettings()]);
    page.stop();
  });
});

describe('ChromeSyncStorageAdapter', () => {
  it('syncs tab settings but only stores the last visible tab locally when requested', async () => {
    const { sync, local } = mockStorage();
    const page = new SettingsStore();
    await page.saveLastTab('lists');
    expect(local.set).not.toHaveBeenCalled();
    const tabs = DEFAULT_TABS.map(({ id }) => ({ id, visible: id !== 'all' }));
    await page.update({ tabs, startupTab: 'last' });
    await page.saveLastTab('tags');
    await page.saveLastTab('all');
    expect(local.data).toEqual({ [LAST_TAB_STORAGE_KEY]: 'tags' });
    expect(sync.data).toEqual({ [SETTINGS_STORAGE_KEY]: { ...DEFAULT_SETTINGS, tabs, startupTab: 'last' } });
    const reopened = new SettingsStore();
    await reopened.load();
    expect(await reopened.loadLastTab()).toBe('tags');
    await reopened.update({ startupTab: 'search' });
    expect(local.data).not.toHaveProperty(LAST_TAB_STORAGE_KEY);
    await reopened.update({ startupTab: 'last' });
    await Promise.all([reopened.saveLastTab('search'), reopened.saveLastTab('lists'), reopened.reset()]);
    expect(local.data).not.toHaveProperty(LAST_TAB_STORAGE_KEY);
  });

  it('clears the local selection on external opt-out and ignores malformed values', async () => {
    const { sync, local } = mockStorage();
    const page = new SettingsStore();
    page.startSyncListener();
    await page.update({ startupTab: 'last' });
    local.data[LAST_TAB_STORAGE_KEY] = 'unknown';
    expect(await page.loadLastTab()).toBeNull();
    await page.saveLastTab('starred');
    await sync.set({ [SETTINGS_STORAGE_KEY]: DEFAULT_SETTINGS });
    await vi.waitFor(() => expect(local.data).not.toHaveProperty(LAST_TAB_STORAGE_KEY));
    page.stopSyncListener();
  });

  it('removes stale selections when sync changed the startup mode while the browser was closed', async () => {
    const { sync, local } = mockStorage();
    local.data[LAST_TAB_STORAGE_KEY] = 'tags';
    sync.data[SETTINGS_STORAGE_KEY] = { startupTab: 'all' };
    const page = new SettingsStore();
    expect((await page.load()).startupTab).toBe('all');
    expect(local.data).not.toHaveProperty(LAST_TAB_STORAGE_KEY);
  });

  it('keeps rapid sidebar and popup edits ordered across fallback and sync recovery', async () => {
    const { sync, local } = mockStorage();
    const page = new SettingsStore();
    page.startSyncListener();
    const tabs = reorderTabs(DEFAULT_TABS, 'tags', 'all');
    sync.set.mockRejectedValueOnce(new Error('Quota exceeded'));
    const listener = vi.fn();
    page.subscribe(listener);
    await Promise.all([
      page.update({ tabs }),
      page.update({ startupTab: 'tags' }),
      page.update({ showNativeTags: false }),
    ]);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(page.get()).toEqual({ ...DEFAULT_SETTINGS, tabs, startupTab: 'tags', showNativeTags: false });
    expect(sync.data[SETTINGS_STORAGE_KEY]).toEqual(page.get());
    expect(local.data).toEqual({});
    page.stopSyncListener();
  });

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
    await popup.update({ tabs: reorderTabs(DEFAULT_TABS, 'search', 'starred') });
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
