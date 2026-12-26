import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindAccount, scopedKey } from '../shared/account';
import { defaultBoardSettings } from '../domain/BoardView';
import { BOARD_STORAGE_KEYS, BoardStore, renameBoardFilterTags } from '../settings/BoardStore';
import {
  CACHE_KEY, SettingsRepository, type SettingsCache, type SettingsValues, type SettingsWrite,
} from '../settings/SettingsRepository';
import { SettingsStore } from '../settings/SettingsStore';
import {
  DEFAULT_SETTINGS, HIDDEN_TAGS_STORAGE_KEY, LAST_TAB_STORAGE_KEY, SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import { DEFAULT_TABS, reorderTabs } from '../settings/tabs';

type Changes = Record<string, chrome.storage.StorageChange>;
type Listener = (changes: Changes, area: string) => void;

function mockStorage(initial: SettingsValues = {}) {
  const listeners = new Set<Listener>();
  function emit(changes: Changes, area: string) {
    for (const listener of listeners) listener(changes, area);
  }

  const data: Record<string, unknown> = {
    [CACHE_KEY]: { owner: null, source: 'local', values: initial },
  };
  const cache = () => data[CACHE_KEY] as SettingsCache;
  const values = () => cache().values;
  const local = {
    get: vi.fn(async (key: string) => key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Changes = {};
      for (const [key, value] of Object.entries(items)) {
        const oldValue = data[key];
        data[key] = structuredClone(value);
        changes[key] = { oldValue, newValue: data[key] };
      }
      emit(changes, 'local');
    }),
    remove: vi.fn(async (key: string) => {
      const oldValue = data[key];
      delete data[key];
      emit({ [key]: { oldValue } }, 'local');
    }),
  };
  const publish = (next: SettingsCache) => local.set({ [CACHE_KEY]: next });
  const restore = (next: SettingsValues, owner = 'account') =>
    publish({ owner, source: 'restore', values: next });
  const sendMessage = vi.fn(async (message: { type: 'SETTINGS_INIT' } | ({ type: 'SETTINGS_WRITE' } & SettingsWrite)) => {
    if (message.type === 'SETTINGS_INIT') {
      if (!cache()) await publish({ owner: null, source: 'local', values: initial });
    } else {
      if (message.owner !== cache().owner) return { ok: false };
      const next = { ...values() };
      if (message.value === undefined) delete next[message.key];
      else next[message.key] = message.value;
      await publish({ owner: message.owner, source: 'local', values: next });
    }
    return { ok: true };
  });
  const onChanged = {
    addListener: (listener: Listener) => listeners.add(listener),
    removeListener: (listener: Listener) => listeners.delete(listener),
  };
  vi.stubGlobal('chrome', { storage: { local, onChanged }, runtime: { sendMessage } });
  return { data, values, local, emit, restore, listeners, sendMessage };
}

afterEach(() => vi.unstubAllGlobals());

describe('settings scoped to one page account', () => {
  it('watches only its cache, validates ownership and keeps last tabs on the correct profile', async () => {
    const { local, data, listeners } = mockStorage({ [SETTINGS_STORAGE_KEY]: { language: 'ru' } });
    const keyA = scopedKey(CACHE_KEY, 'a');
    const keyB = scopedKey(CACHE_KEY, 'b');
    const cache = (owner: string, language: string) => ({
      owner, source: 'restore', values: { [SETTINGS_STORAGE_KEY]: { language, startupTab: 'last' } },
    });
    await local.set({ [keyA]: cache('a', 'en'), [keyB]: cache('b', 'ru') });
    const pageA = new SettingsStore(new SettingsRepository(undefined, undefined, 'a'));
    const pageB = new SettingsStore(new SettingsRepository(undefined, undefined, 'b'));
    expect((await pageA.load()).language).toBe('en');
    expect((await pageB.load()).language).toBe('ru');
    pageA.startSyncListener();
    await local.set({ [keyB]: cache('b', 'auto'), [CACHE_KEY]: cache('b', 'auto') });
    expect(pageA.get().language).toBe('en');
    await local.set({ [keyA]: cache('b', 'ru') });
    expect(pageA.get().language).toBe('en');
    await expect(new SettingsRepository([], undefined, 'a').get(SETTINGS_STORAGE_KEY)).rejects.toThrow();
    await local.set({ [keyA]: cache('a', 'auto') });
    expect(pageA.get().language).toBe('auto');
    await Promise.all([pageA.saveLastTab('tags'), pageB.saveLastTab('lists')]);
    expect(await pageA.loadLastTab()).toBe('tags');
    expect(await pageB.loadLastTab()).toBe('lists');
    expect(data[LAST_TAB_STORAGE_KEY]).toBeUndefined();
    pageA.stopSyncListener();
    expect(listeners.size).toBe(0);
  });

  it('cannot send a delayed edit from the previous page after a new session is bound', async () => {
    const { local, sendMessage } = mockStorage();
    const old = bindAccount({ accountId: 'old', sessionId: 'first' }, () => true, vi.fn());
    await local.set({ [scopedKey(CACHE_KEY, 'old')]: { owner: 'old', source: 'local', values: {} } });
    const repository = new SettingsRepository();
    await repository.get(SETTINGS_STORAGE_KEY, { forUpdate: true });
    old();
    const unbind = bindAccount({ accountId: 'new', sessionId: 'second' }, () => true, vi.fn());
    try {
      sendMessage.mockClear();
      await expect(repository.set(SETTINGS_STORAGE_KEY, { language: 'en' })).rejects.toThrow();
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      unbind();
    }
  });
});

describe('board preferences', () => {
  it('preserves saved date rules and restores distinct deadline rules without enabling native sorting', async () => {
    const existing = defaultBoardSettings('lists');
    existing.filters.children.push({ field: 'due', operator: 'today' });
    existing.sorting.push({ field: 'due', direction: 'desc' });
    mockStorage({ [BOARD_STORAGE_KEYS.lists]: existing });
    const page = new BoardStore(vi.fn());
    await page.start();
    expect(page.getSettings('lists')).toEqual(existing);
    const prefs = structuredClone(existing);
    prefs.filters.children.push({ field: 'deadline', operator: 'between', value: ['2026-12-25', '2027-01-01'] });
    prefs.sorting.push({ field: 'deadline', direction: 'asc' });
    prefs.groupBySort = true;
    await page.apply('lists', prefs);
    await page.apply('native', prefs);
    page.stop();
    const reopened = new BoardStore(vi.fn());
    await reopened.start();
    expect(reopened.getSettings('lists')).toEqual(prefs);
    expect(reopened.getSettings('native')).toEqual({ ...prefs, sorting: [], groupBySort: false });
    reopened.stop();
  });

  it('renames tags in the latest local filter, updating open boards and skipping unrelated boards', async () => {
    const { values, sendMessage } = mockStorage();
    const page = new BoardStore(vi.fn());
    await page.start();
    const settings = defaultBoardSettings();
    settings.filters.children.push({ field: 'tags', operator: 'any', value: ['work'] });
    await page.apply('search', settings);
    await page.apply('tags', { ...defaultBoardSettings(), hideEmpty: false });
    await page.apply('search', { ...settings, hideEmpty: false });
    const base = values()[BOARD_STORAGE_KEYS.search];
    sendMessage.mockClear();

    await renameBoardFilterTags(new SettingsRepository(), 'work', 'office');
    const expected = defaultBoardSettings();
    expected.filters.children.push({ field: 'tags', operator: 'any', value: ['office'] });
    expected.hideEmpty = false;
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'SETTINGS_WRITE', key: BOARD_STORAGE_KEYS.search, value: expected, owner: null, base,
    });
    await vi.waitFor(() => expect(page.getSettings('search')).toEqual(expected));
    page.stop();
  });

  it('isolates all five views and never saves live search text or the system star rule', async () => {
    const { values, sendMessage, listeners } = mockStorage();
    const page = new BoardStore(vi.fn());
    const otherPage = new BoardStore(vi.fn());
    await Promise.all([page.start(), otherPage.start()]);
    page.setQuery('native', 'native search');
    page.setQuery('lists', 'private task title');
    page.setQuery('tags', 'another query');
    page.setQuery('starred', 'private starred search');
    expect(sendMessage).not.toHaveBeenCalled();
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
    expect(values()).toEqual({
      [BOARD_STORAGE_KEYS.tags]: tags, [BOARD_STORAGE_KEYS.search]: search, [BOARD_STORAGE_KEYS.starred]: starred,
    });
    page.stop();
    otherPage.stop();
    expect(listeners.size).toBe(0);
  });

  it('keeps All Tasks filters, drops its sorting and starts Tasks by List with independent defaults', async () => {
    const old = defaultBoardSettings();
    old.sorting.push({ field: 'due', direction: 'desc' });
    old.filters.children.push({ field: 'status', operator: 'needsAction' });
    old.hideEmpty = false;
    const { restore, values } = mockStorage({ [BOARD_STORAGE_KEYS.native]: old });
    const page = new BoardStore(vi.fn());
    await page.start();
    expect(page.getSettings('native')).toEqual({ ...old, sorting: [] });
    expect(values()[BOARD_STORAGE_KEYS.native]).toEqual({ filters: old.filters, hideEmpty: false, showHiddenTasks: false });
    expect(page.getSettings('lists')).toEqual(defaultBoardSettings());

    const lists = defaultBoardSettings();
    lists.sorting.push({ field: 'title', direction: 'asc' });
    await page.apply('lists', lists);
    await restore({ ...values(), [BOARD_STORAGE_KEYS.native]: { ...old, hideEmpty: true } });
    expect(page.getSettings('native')).toEqual({ ...old, sorting: [], hideEmpty: true });
    await page.apply('native', old);
    expect(values()[BOARD_STORAGE_KEYS.native]).toEqual({ filters: old.filters, hideEmpty: false, showHiddenTasks: false });
    expect(page.getSettings('lists')).toEqual(lists);
    expect(values()[BOARD_STORAGE_KEYS.lists]).toEqual(lists);
    page.stop();
  });

  it('keeps hidden task preferences independent across tabs and reopened boards', async () => {
    const { values } = mockStorage({ [BOARD_STORAGE_KEYS.search]: { hideEmpty: false } });
    const page = new BoardStore(vi.fn());
    const other = new BoardStore(vi.fn());
    expect(page.getSettings('search').showHiddenTasks).toBe(true);
    await Promise.all([page.start(), other.start()]);
    expect(page.getSettings('search').showHiddenTasks).toBe(true);
    for (const id of ['native', 'lists', 'search'] as const) {
      const showHiddenTasks = id !== 'search';
      await page.apply(id, { ...page.getSettings(id), showHiddenTasks });
      expect(other.getSettings(id).showHiddenTasks).toBe(showHiddenTasks);
      expect(values()[BOARD_STORAGE_KEYS[id]]).toMatchObject({ showHiddenTasks });
    }
    const reopened = new BoardStore(vi.fn());
    await reopened.start();
    expect(reopened.getSettings('search')).toMatchObject({ showHiddenTasks: false, hideEmpty: false });
    expect(reopened.getSettings('native').showHiddenTasks).toBe(true);
    expect(reopened.getSettings('lists').showHiddenTasks).toBe(true);
    expect(reopened.getSettings('tags').showHiddenTasks).toBe(false);
    expect(reopened.getSettings('starred').showHiddenTasks).toBe(false);
    await reopened.apply('search', defaultBoardSettings('search'));
    expect(page.getSettings('search').showHiddenTasks).toBe(true);
    for (const board of [page, other, reopened]) board.stop();
  });

  it('syncs tag sorting and grouping per board, remembering grouping after removing the last rule', async () => {
    const { values } = mockStorage({ [BOARD_STORAGE_KEYS.native]: { groupBySort: true, hideEmpty: false } });
    const page = new BoardStore(vi.fn());
    const other = new BoardStore(vi.fn());
    await page.start();
    await other.start();
    expect(values()[BOARD_STORAGE_KEYS.native]).toEqual({ filters: defaultBoardSettings().filters, hideEmpty: false, showHiddenTasks: false });
    const settings = defaultBoardSettings();
    settings.sorting.push({ field: 'tags', direction: 'desc' });
    settings.groupBySort = true;
    await page.apply('tags', settings);
    expect(other.getSettings('tags')).toEqual(settings);
    expect(other.getSettings('lists').groupBySort).toBe(false);
    await page.apply('native', settings);
    expect(other.getSettings('native')).toEqual(defaultBoardSettings());
    expect(values()[BOARD_STORAGE_KEYS.native]).toEqual({ filters: settings.filters, hideEmpty: true, showHiddenTasks: false });
    await page.apply('tags', { ...settings, sorting: [] });
    expect(other.getSettings('tags')).toEqual({ ...settings, sorting: [] });
    await other.apply('tags', defaultBoardSettings());
    expect(page.getSettings('tags').groupBySort).toBe(false);
    page.stop();
    other.stop();
  });

  it('reopens cached filters, skips an unchanged Apply and resets on all pages', async () => {
    const { sendMessage, values } = mockStorage();
    const page = new BoardStore(vi.fn());
    await page.start();
    const lists = defaultBoardSettings();
    lists.sorting.push({ field: 'due', direction: 'desc' });
    await page.apply('lists', lists);
    lists.filters.children.push({ field: 'due', operator: 'tomorrow' });
    lists.groupBySort = true;
    await page.apply('lists', lists);
    const reopened = new BoardStore(vi.fn());
    await reopened.start();
    expect(reopened.getSettings('lists')).toEqual(lists);
    sendMessage.mockClear();
    await reopened.apply('lists', lists);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(values()[BOARD_STORAGE_KEYS.lists]).toEqual(lists);
    await reopened.apply('lists', defaultBoardSettings());
    await vi.waitFor(() => expect(page.getSettings('lists')).toEqual(defaultBoardSettings()));
    expect(values()[BOARD_STORAGE_KEYS.lists]).toEqual(defaultBoardSettings());
    page.stop();
    reopened.stop();
  });

  it('does not let an earlier read or delayed write undo a more recent Apply', async () => {
    const { values } = mockStorage();
    const page = new BoardStore(vi.fn());
    const loading = page.start();
    const first = page.apply('search', { ...defaultBoardSettings(), hideEmpty: false });
    const last = page.apply('search', defaultBoardSettings());
    await Promise.all([loading, first, last]);
    expect(page.getSettings('search')).toEqual(defaultBoardSettings());
    expect(values()[BOARD_STORAGE_KEYS.search]).toEqual(defaultBoardSettings());
    page.stop();
  });
});

describe('SettingsRepository', () => {
  it('initializes a missing cache through the worker and reads subsequent values directly', async () => {
    const { data, sendMessage } = mockStorage({ [SETTINGS_STORAGE_KEY]: { language: 'ru' } });
    delete data[CACHE_KEY];
    const page = new SettingsStore();
    expect((await page.load()).language).toBe('ru');
    expect((await new SettingsStore().load()).language).toBe('ru');
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ type: 'SETTINGS_INIT' });
  });

  it('uses the injected backend for worker reads and writes without messaging itself', async () => {
    const { data, restore, sendMessage } = mockStorage();
    delete data[CACHE_KEY];
    const original = { language: 'ru' };
    const backend = {
      ready: vi.fn(() => restore({ [SETTINGS_STORAGE_KEY]: original })),
      write: vi.fn(async () => {}),
    };
    const repository = new SettingsRepository(undefined, backend);
    const value = { language: 'en' };
    expect(await repository.get(SETTINGS_STORAGE_KEY, { forUpdate: true })).toEqual(original);
    await repository.set(SETTINGS_STORAGE_KEY, value);
    expect(backend.write).toHaveBeenCalledExactlyOnceWith({
      key: SETTINGS_STORAGE_KEY, value, base: original, owner: 'account',
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reports an outdated account instead of saving the previous account’s changes to another one', async () => {
    const { restore, values } = mockStorage();
    const repository = new SettingsRepository();
    await restore({ [HIDDEN_TAGS_STORAGE_KEY]: ['old'] }, 'old');
    await repository.get(HIDDEN_TAGS_STORAGE_KEY, { forUpdate: true });
    await restore({ [HIDDEN_TAGS_STORAGE_KEY]: ['other'] }, 'other');
    await expect(repository.set(HIDDEN_TAGS_STORAGE_KEY, ['private'])).rejects.toThrow();
    expect(values()[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['other']);
    expect(repository.areaFor(HIDDEN_TAGS_STORAGE_KEY)).toBe('memory');
  });

  it('ignores legacy storage, other areas and unrelated preference changes', async () => {
    const { data, emit, restore } = mockStorage({ [SETTINGS_STORAGE_KEY]: { language: 'en' } });
    data[SETTINGS_STORAGE_KEY] = { language: 'ru' };
    const store = new SettingsStore();
    store.startSyncListener();
    expect((await store.load()).language).toBe('en');
    const changed = vi.fn();
    store.subscribe(changed);
    for (const area of ['sync', 'session', 'managed']) {
      emit({ [CACHE_KEY]: { newValue: { owner: null, values: { [SETTINGS_STORAGE_KEY]: { language: 'ru' } } } } }, area);
    }
    emit({ [SETTINGS_STORAGE_KEY]: { newValue: { language: 'ru' } } }, 'local');
    await restore({ [SETTINGS_STORAGE_KEY]: { language: 'en' }, [BOARD_STORAGE_KEYS.tags]: defaultBoardSettings() });
    expect(changed).not.toHaveBeenCalled();
    expect(store.get().language).toBe('en');
    store.stopSyncListener();
  });

  it('keeps rapid sidebar and popup edits ordered with the base for each change', async () => {
    const { sendMessage, values } = mockStorage();
    const page = new SettingsStore();
    page.startSyncListener();
    const tabs = reorderTabs(DEFAULT_TABS, 'tags', 'all');
    const listener = vi.fn();
    page.subscribe(listener);
    await Promise.all([
      page.update({ tabs }),
      page.update({ startupTab: 'tags' }),
      page.update({ showNativeTags: false }),
    ]);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(page.get()).toEqual({ ...DEFAULT_SETTINGS, tabs, startupTab: 'tags', showNativeTags: false });
    expect(values()[SETTINGS_STORAGE_KEY]).toEqual(page.get());
    expect(sendMessage).toHaveBeenNthCalledWith(3, {
      type: 'SETTINGS_WRITE', key: SETTINGS_STORAGE_KEY, owner: null,
      base: { ...DEFAULT_SETTINGS, tabs, startupTab: 'tags' }, value: page.get(),
    });
    page.stopSyncListener();
  });

  it('marks a restore so pages can load the saved hidden tags without uploading temporary selections', async () => {
    const { restore, sendMessage } = mockStorage();
    const page = new SettingsStore();
    const changed = vi.fn();
    const hiddenChanged = vi.fn();
    page.subscribe(changed);
    page.subscribeHiddenTags(hiddenChanged);
    page.startSyncListener();
    const settings = { ...DEFAULT_SETTINGS, persistHiddenTags: true };
    await restore({ [SETTINGS_STORAGE_KEY]: settings, [HIDDEN_TAGS_STORAGE_KEY]: ['one', 'one', 'two'] });
    expect(changed).toHaveBeenCalledExactlyOnceWith(settings, true);
    expect(hiddenChanged).toHaveBeenCalledExactlyOnceWith(['one', 'two']);
    expect(sendMessage).not.toHaveBeenCalled();
    await restore({ [SETTINGS_STORAGE_KEY]: settings });
    expect(hiddenChanged).toHaveBeenLastCalledWith([]);
    expect(changed).toHaveBeenCalledOnce();
    page.stopSyncListener();
  });

  it('does not send queued local edits to a newly selected account', async () => {
    const { restore, sendMessage, values } = mockStorage();
    const store = new SettingsStore();
    store.startSyncListener();
    await store.load();
    const edit = store.update({ defaultListId: 'private' });
    await restore({ [SETTINGS_STORAGE_KEY]: { language: 'en' } }, 'other-account');
    await edit;
    expect(store.get().language).toBe('en');
    expect(store.get().defaultListId).toBe('');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(JSON.stringify(values())).not.toContain('private');
    store.stopSyncListener();
  });

  it('clears temporary choices when a remote account opts in with an empty filter', async () => {
    const { restore } = mockStorage();
    const store = new SettingsStore();
    const hidden = vi.fn();
    store.startSyncListener();
    store.subscribeHiddenTags(hidden);
    await restore({ [SETTINGS_STORAGE_KEY]: { persistHiddenTags: false } });
    await restore({ [SETTINGS_STORAGE_KEY]: { persistHiddenTags: true } });
    expect(hidden).toHaveBeenCalledExactlyOnceWith([]);
    store.stopSyncListener();
  });

  it('persists opted-in hidden tags and notifies other pages of changes and reset', async () => {
    const { values, listeners } = mockStorage();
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
    expect(values()).not.toHaveProperty(HIDDEN_TAGS_STORAGE_KEY);
    tab.stopSyncListener();
    expect(listeners.size).toBe(0);
  });

  it('keeps local edits in memory when the worker cannot persist them', async () => {
    const { sendMessage, values } = mockStorage();
    sendMessage.mockResolvedValueOnce({ ok: false });
    const store = new SettingsStore();
    await store.update({ language: 'ru' });
    expect(store.get().language).toBe('ru');
    expect(store.storageArea).toBe('memory');
    expect(values()).not.toHaveProperty(SETTINGS_STORAGE_KEY);
  });
});

describe('device-local last tab', () => {
  it('keeps only the startup mode in preferences and saves the last visible tab on this device', async () => {
    const { values, data, local } = mockStorage();
    const page = new SettingsStore();
    await page.saveLastTab('lists');
    expect(local.set).not.toHaveBeenCalled();
    const tabs = DEFAULT_TABS.map(({ id }) => ({ id, visible: id !== 'all' }));
    await page.update({ tabs, startupTab: 'last' });
    await page.saveLastTab('tags');
    await page.saveLastTab('all');
    expect(data[LAST_TAB_STORAGE_KEY]).toBe('tags');
    expect(values()).toEqual({ [SETTINGS_STORAGE_KEY]: { ...DEFAULT_SETTINGS, tabs, startupTab: 'last' } });
    const reopened = new SettingsStore();
    await reopened.load();
    expect(await reopened.loadLastTab()).toBe('tags');
    await reopened.update({ startupTab: 'search' });
    expect(data).not.toHaveProperty(LAST_TAB_STORAGE_KEY);
    await reopened.update({ startupTab: 'last' });
    await Promise.all([reopened.saveLastTab('search'), reopened.saveLastTab('lists'), reopened.reset()]);
    expect(data).not.toHaveProperty(LAST_TAB_STORAGE_KEY);
  });

  it('clears the local selection on external opt-out and ignores malformed values', async () => {
    const { restore, data } = mockStorage();
    const page = new SettingsStore();
    page.startSyncListener();
    await page.update({ startupTab: 'last' });
    data[LAST_TAB_STORAGE_KEY] = 'unknown';
    expect(await page.loadLastTab()).toBeNull();
    await page.saveLastTab('starred');
    await restore({ [SETTINGS_STORAGE_KEY]: DEFAULT_SETTINGS });
    await vi.waitFor(() => expect(data).not.toHaveProperty(LAST_TAB_STORAGE_KEY));
    page.stopSyncListener();
  });
});
