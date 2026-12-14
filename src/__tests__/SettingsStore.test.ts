import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  HIDDEN_TAGS_STORAGE_KEY,
  sanitizeHiddenTags,
  sanitizeSettings,
  SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import { SettingsStore, type SettingsStorageAdapter } from '../settings/SettingsStore';
import { DEFAULT_TABS, reorderTabs, resolveStartupTab, sanitizeTabs, TAB_IDS } from '../settings/tabs';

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
  it('starts Starred on the one-column replacement and rejects invalid grouping values', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ replaceStarredBoard: true, starredGrouping: 'single' });
    expect(sanitizeSettings({ replaceStarredBoard: 'false', starredGrouping: 'unknown' }))
      .toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ starredGrouping: 'lists' }).starredGrouping).toBe('lists');
    expect(sanitizeSettings({ starredGrouping: 'tags' }).starredGrouping).toBe('tags');
  });

  it('requires opt-in for hidden tags and respects a previously saved choice', () => {
    expect(DEFAULT_SETTINGS.persistHiddenTags).toBe(false);
    expect(sanitizeSettings({ language: 'ru' }).persistHiddenTags).toBe(false);
    expect(sanitizeSettings({ persistHiddenTags: true }).persistHiddenTags).toBe(true);
  });

  it('merges partial and invalid values safely with defaults', () => {
    const merged = sanitizeSettings({
      language: 'ru',
      showNativeTags: false,
      startupTab: 'lists',
      showListBadge: 'invalid-bool',
      unknownKey: 123,
    });

    expect(merged).toEqual({
      ...DEFAULT_SETTINGS,
      language: 'ru',
      showNativeTags: false,
      startupTab: 'lists',
      showListBadge: true,
    });

    expect(sanitizeSettings({ language: 'de' }).language).toBe('auto');
    expect(sanitizeSettings({ startupTab: 'bad' }).startupTab).toBe('google');
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('sanitizes and deduplicates hidden tags list', () => {
    expect(sanitizeHiddenTags([' work ', '', 42, 'work', 'home'])).toEqual(['work', 'home']);
    expect(sanitizeHiddenTags('not-an-array')).toEqual([]);
  });
});

describe('navigation settings', () => {
  it('defaults both actions to visible on every tab and ignores invalid or unknown values', () => {
    const defaults = sanitizeSettings({ tabs: DEFAULT_TABS, showNativeTaskEditor: false });
    for (const id of TAB_IDS) {
      expect(defaults.tabActions[id]).toEqual({ showQuickDelete: true, showColumnActions: true });
    }
    expect(defaults.showNativeTaskEditor).toBe(false);
    const partial = sanitizeSettings({
      tabActions: {
        all: { showColumnActions: false, showQuickDelete: 0 },
        lists: { showQuickDelete: false, showColumnActions: 'false' },
        tags: null,
        unknown: { showQuickDelete: false },
      },
    });
    expect(partial.tabActions).toEqual({
      ...DEFAULT_SETTINGS.tabActions,
      all: { showQuickDelete: true, showColumnActions: false },
      lists: { showQuickDelete: false, showColumnActions: true },
    });
  });

  it('ignores old visibility and column order keys while preserving unrelated choices', () => {
    expect(sanitizeSettings({
      showTagsTab: false, showSearchTab: false, showListsTab: false, tagsSortOrder: 'count_desc',
      showListBadge: false, language: 'ru', persistHiddenTags: true,
    })).toEqual({ ...DEFAULT_SETTINGS, showListBadge: false, language: 'ru', persistHiddenTags: true });
  });

  it('deduplicates known tabs, appends missing entries and always keeps one tab visible', () => {
    const tabs = sanitizeTabs([
      null, 'bad', { id: 'unknown' }, { id: 'lists', visible: false },
      { id: 'lists', visible: true }, { id: 'starred', visible: 'bad' },
    ]);
    expect(tabs).toEqual([
      { id: 'lists', visible: false }, { id: 'starred', visible: true },
      { id: 'all', visible: true }, { id: 'search', visible: true }, { id: 'tags', visible: true },
    ]);
    const hidden = sanitizeTabs(tabs.map(tab => ({ ...tab, visible: false })));
    expect(hidden.filter(tab => tab.visible)).toEqual([{ id: 'lists', visible: true }]);
  });

  it('moves native and custom tabs together without changing visibility or mutating the source', () => {
    const original = DEFAULT_TABS.map(({ id }) => ({ id, visible: id !== 'starred' }));
    const moved = reorderTabs(original, 'all', 'lists');
    expect(moved.map(tab => tab.id)).toEqual(['starred', 'search', 'lists', 'all', 'tags']);
    expect(moved[0]?.visible).toBe(false);
    expect(reorderTabs(moved, 'all', 'starred')).toEqual(original);
    expect(original.map(tab => tab.id)).toEqual(TAB_IDS);
  });

  it('resolves the requested startup mode and falls back to the first visible tab in user order', () => {
    const tabs = reorderTabs(DEFAULT_TABS, 'lists', 'all').map(({ id }) => ({
      id, visible: id !== 'starred' && id !== 'all',
    }));
    expect(resolveStartupTab(DEFAULT_TABS, 'google', 'starred', null)).toBe('starred');
    expect(resolveStartupTab(tabs, 'google', 'starred', 'search')).toBe('lists');
    expect(resolveStartupTab(tabs, 'last', 'all', 'search')).toBe('search');
    expect(resolveStartupTab(tabs, 'last', 'all', 'starred')).toBe('lists');
    expect(resolveStartupTab(tabs, 'last', 'all', null)).toBe('lists');
    expect(resolveStartupTab(tabs, 'tags', 'all', 'search')).toBe('tags');
    expect(sanitizeSettings({ tabs, startupTab: 'starred' }).startupTab).toBe('lists');
  });
});

describe('SettingsStore', () => {
  it('saves tab actions independently across reordering, hidden tabs and Starred grouping changes', async () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);
    const changed = vi.fn();
    store.subscribe(changed);
    const { tabActions } = store.get();
    const edited = {
      ...tabActions,
      all: { ...tabActions.all, showQuickDelete: false },
      starred: { ...tabActions.starred, showColumnActions: false },
    };
    await store.update({ tabActions: edited });
    expect(changed).toHaveBeenCalledOnce();
    await store.update({ tabActions: { ...edited } });
    expect(changed).toHaveBeenCalledOnce();
    const tabs = reorderTabs(DEFAULT_TABS, 'tags', 'all')
      .map(tab => ({ ...tab, visible: tab.id !== 'all' }));
    await store.update({ tabs, replaceStarredBoard: false, starredGrouping: 'lists' });
    const reopened = new SettingsStore(adapter);
    expect(await reopened.load()).toMatchObject({ tabs, tabActions: edited });
    expect((await reopened.update({ replaceStarredBoard: true, tabs: DEFAULT_TABS })).tabActions).toEqual(edited);
    expect((await reopened.reset()).tabActions).toEqual(DEFAULT_SETTINGS.tabActions);
  });

  it('preserves the selected list ID independently of display preferences and resets to automatic', async () => {
    expect(sanitizeSettings({ defaultListId: 42 }).defaultListId).toBe('');
    const adapter = createMemoryAdapter();
    adapter.data.set(SETTINGS_STORAGE_KEY, { showListBadge: false });
    const store = new SettingsStore(adapter);
    expect((await store.load()).defaultListId).toBe('');
    const changed = vi.fn();
    store.subscribe(changed);
    await store.update({ defaultListId: 'list-b' });
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ defaultListId: 'list-b' }));
    await store.update({ showListBadge: true });
    const reopened = new SettingsStore(adapter);
    expect((await reopened.load()).defaultListId).toBe('list-b');
    expect((await reopened.reset()).defaultListId).toBe('');
  });

  it('enables the All tasks editor by default and saves its visibility independently of tags', async () => {
    const adapter = createMemoryAdapter();
    adapter.data.set(SETTINGS_STORAGE_KEY, { showNativeTags: false });
    const store = new SettingsStore(adapter);
    expect(await store.load()).toMatchObject({ showNativeTaskEditor: true, showNativeTags: false });

    const changed = vi.fn();
    store.subscribe(changed);
    await store.update({ showNativeTaskEditor: false });
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ showNativeTaskEditor: false }));
    await store.update({ showNativeTags: true });
    const reopened = new SettingsStore(adapter);
    expect(await reopened.load()).toMatchObject({ showNativeTaskEditor: false, showNativeTags: true });
    expect((await reopened.reset()).showNativeTaskEditor).toBe(true);
  });

  it('preserves Starred grouping across board switches and manages tag visibility in either mode', async () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);
    const changed = vi.fn();
    store.subscribe(changed);
    await store.update({ starredGrouping: 'tags' });
    await store.update({ replaceStarredBoard: false });
    await store.update({ showStarredTags: false });
    expect(changed).toHaveBeenCalledTimes(3);

    const reopened = new SettingsStore(adapter);
    expect(await reopened.load()).toMatchObject({
      replaceStarredBoard: false, starredGrouping: 'tags', showStarredTags: false, showNativeTags: true,
    });
    expect(await reopened.update({ replaceStarredBoard: true })).toMatchObject({
      replaceStarredBoard: true, starredGrouping: 'tags', showStarredTags: false,
    });
    await reopened.update({ showStarredTags: true, starredGrouping: 'lists' });
    expect((await new SettingsStore(adapter).load()).starredGrouping).toBe('lists');
    expect(await reopened.reset()).toEqual(DEFAULT_SETTINGS);
  });

  it('saves independent tab order, visibility and native tag preferences until reset', async () => {
    const adapter = createMemoryAdapter();
    const store = new SettingsStore(adapter);
    const tabs = reorderTabs(DEFAULT_TABS, 'search', 'all')
      .map(({ id }) => ({ id, visible: id === 'search' || id === 'lists' }));
    await store.update({ tabs });
    await store.update({ showStarredTags: false });
    expect(store.get()).toMatchObject({ showNativeTags: true, showStarredTags: false, tabs });
    const reopened = new SettingsStore(adapter);
    expect(await reopened.load()).toEqual(store.get());
    expect(await reopened.reset()).toEqual(DEFAULT_SETTINGS);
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
      startupTab: 'tags',
      showListBadgeIcon: false,
    });
    expect(updated.language).toBe('en');
    expect(updated.startupTab).toBe('tags');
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
      [SETTINGS_STORAGE_KEY]: { newValue: { startupTab: 'search', persistHiddenTags: true } },
      [HIDDEN_TAGS_STORAGE_KEY]: { newValue: ['urgent', 'work'] },
    });

    expect(store.get().startupTab).toBe('search');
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
