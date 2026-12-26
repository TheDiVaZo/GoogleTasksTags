import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOARD_STORAGE_KEYS as boards } from '../settings/BoardStore';
import { CACHE_KEY, type SettingsCache, type SettingsValues } from '../settings/SettingsRepository';
import {
  HIDDEN_TAGS_STORAGE_KEY as hidden, LAST_TAB_STORAGE_KEY as lastTab, SETTINGS_STORAGE_KEY as general,
} from '../settings/settingsSchema';
import { TAG_METADATA_KEY as metadata, TAG_NAMES_KEY as catalog } from '../settings/TagMetadata';
import { TAG_ORDER_KEY as order } from '../settings/tagOrder';
import { LocalSettingsBackend } from './SettingsBackend';
import { exchangeSettings } from './SettingsSync';
import { initialDocument, parseDocument, preferences } from './settingsDocument';

function area(data: SettingsValues) {
  return {
    data,
    get: vi.fn(async (keys: string | string[]) =>
      structuredClone(Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]])))),
    set: vi.fn(async (items: SettingsValues) => { Object.assign(data, structuredClone(items)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const key of [keys].flat()) delete data[key]; }),
  };
}

function device(legacy: SettingsValues = {}, backup: SettingsValues = {}) {
  const local = area(backup);
  const sync = area(legacy);
  const use = () => vi.stubGlobal('chrome', { storage: { local, sync } });
  const changed = vi.fn();
  const restart = () => new LocalSettingsBackend(vi.fn(), changed);
  const cache = () => local.data[CACHE_KEY] as SettingsCache;
  use();
  return { use, restart, local, sync, store: restart(), cache, changed };
}

function drive() {
  const files = new Map<string, unknown>();
  let seq = 0;
  return {
    files,
    accountId: vi.fn(async () => 'user1'),
    list: vi.fn(async () => [...files.keys()]),
    read: vi.fn(async (id: string) => structuredClone(files.get(id))),
    create: vi.fn(async (doc: unknown) => {
      const id = String(++seq);
      files.set(id, structuredClone(doc));
      return id;
    }),
    remove: vi.fn(async (id: string) => { files.delete(id); }),
    latest: () => preferences(parseDocument([...files.values()].at(-1))),
  };
}

const check = () => {};
const red = ['work', { color: '#FF0000' }];
const blue = ['home', { color: '#0000FF' }];
const gray = ['test', { color: '#888888' }];

afterEach(() => vi.unstubAllGlobals());

describe('settings migration', () => {
  it('updates legacy board snapshots in place only after a visibility choice and restores it on reinstall', async () => {
    const cloud = drive();
    const first = device({ [boards.search]: { hideEmpty: false }, [metadata]: [red] });
    await exchangeSettings(first.store, cloud, check);
    expect(first.cache().values[boards.search]).toMatchObject({ showHiddenTasks: true, hideEmpty: false });
    expect(JSON.stringify([...cloud.files.values()])).not.toContain('showHiddenTasks');
    const worker = first.restart();
    await exchangeSettings(worker, cloud, check);
    expect(cloud.create).toHaveBeenCalledOnce();
    await worker.write({ owner: 'user1', key: boards.search, value: { hideEmpty: false, showHiddenTasks: false } });
    await worker.write({ owner: 'user1', key: boards.native, value: { showHiddenTasks: true } });
    await exchangeSettings(first.restart(), cloud, check);
    const fresh = device();
    await exchangeSettings(fresh.store, cloud, check);
    expect(fresh.cache().values[boards.search]).toMatchObject({ showHiddenTasks: false, hideEmpty: false });
    expect(fresh.cache().values[boards.native]).toMatchObject({ showHiddenTasks: true });
    expect(fresh.cache().values[boards.lists]).toMatchObject({ showHiddenTasks: false });
    expect(fresh.cache().values[metadata]).toEqual([red]);
  });

  it('imports pending local edits/removals exactly once without updating the rollback copy', async () => {
    const { store, sync, cache, restart, local } = device({
      [general]: { language: 'en', persistHiddenTags: true }, [order]: ['a', 'b'], [metadata]: [red], [hidden]: ['a'],
    }, {
      [metadata]: [blue], [metadata + '_pending']: 'set', [order + '_pending']: 'remove',
      [lastTab]: 'search', [catalog]: ['private'],
    });
    const cloud = drive();
    await exchangeSettings(store, cloud, check);
    expect(cache().values).toMatchObject({ [metadata]: [blue], [hidden]: ['a'] });
    expect(cloud.latest()).toEqual(cache().values);
    expect(cache().values[order]).toBeUndefined();
    expect(local.data[lastTab]).toBeUndefined();
    expect(JSON.stringify([...cloud.files.values()])).not.toContain('private');
    expect(sync.set).not.toHaveBeenCalled();
    expect(sync.remove).not.toHaveBeenCalled();
    await exchangeSettings(restart(), cloud, check);
    expect(sync.get).toHaveBeenCalledOnce();
    expect(cloud.create).toHaveBeenCalledOnce();
  });

  it('restores from Drive on a fresh install even with a conflicting Chrome Sync copy and a pending edit', async () => {
    const cloud = drive();
    const first = device({ [general]: { startupTab: 'last' }, [metadata]: [red] }, { [lastTab]: 'tags' });
    await exchangeSettings(first.store, cloud, check);
    expect(first.local.data[lastTab]).toBe('tags');
    const fresh = device({ [general]: { language: 'ru' }, [order]: ['unused'] },
      { [metadata]: [blue], [metadata + '_pending']: 'set' });
    await exchangeSettings(fresh.store, cloud, check);
    expect(fresh.cache().values).toEqual(first.cache().values);
    expect(fresh.cache().values[metadata]).toEqual([red]);
    expect(fresh.local.data[lastTab]).toBeUndefined();
    expect(cloud.create).toHaveBeenCalledOnce();
  });

  it('does not publish defaults when Sync is temporarily unreadable, recovers local edits on restart', async () => {
    const { store, cache, sync, restart } = device({ [metadata]: [blue] });
    const cloud = drive();
    const read = sync.get.getMockImplementation()!;
    sync.get.mockRejectedValue(new Error('offline'));
    await store.ready();
    await store.write({ key: metadata, owner: null, value: [red] });
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow();
    expect(cloud.create).not.toHaveBeenCalled();
    sync.get.mockImplementation(read);
    const worker = restart();
    await worker.ready();
    expect(cache().values[metadata]).toEqual([blue, red]);
    await exchangeSettings(worker, cloud, check);
    expect(cloud.latest()[metadata]).toEqual([blue, red]);
  });

  it('keeps preferences intact when Drive returns a malformed or partial snapshot', async () => {
    const { store, cache } = device({ [metadata]: [red] });
    const cloud = drive();
    cloud.files.set('bad', { schema: 1, fields: {} });
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow();
    expect(cache().values[metadata]).toEqual([red]);
    expect(cloud.create).not.toHaveBeenCalled();
    expect(cloud.remove).not.toHaveBeenCalled();
    cloud.files.set('bad', initialDocument({ [metadata]: [blue] }, 'other'));
    await exchangeSettings(store, cloud, check);
    expect(cache().values[metadata]).toEqual([blue]);
  });
});

describe('durable settings synchronization', () => {
  it('does not acknowledge an edit made during upload and retries after a worker restart', async () => {
    const { store, restart } = device({ [metadata]: [red] });
    const cloud = drive();
    const upload = cloud.create.getMockImplementation()!;
    cloud.create.mockImplementationOnce(async doc => {
      await store.write({ key: metadata, owner: 'user1', value: [blue] });
      return upload(doc);
    });
    expect(await exchangeSettings(store, cloud, check)).toBe(true);
    expect(cloud.latest()[metadata]).toEqual([red]);
    await exchangeSettings(restart(), cloud, check);
    expect(cloud.latest()[metadata]).toEqual([blue]);
    expect(cloud.files.size).toBe(1);
  });

  it('recovers a lost first upload response and keeps newer changes', async () => {
    const { store, restart } = device({ [metadata]: [red] });
    const cloud = drive();
    cloud.read.mockRejectedValueOnce(new Error('timeout'));
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow();
    await store.write({ owner: 'user1', key: metadata, value: [red, blue] });
    await exchangeSettings(restart(), cloud, check);
    expect(cloud.latest()[metadata]).toEqual([red, blue]);
  });

  it('merges two offline devices and concurrent uploads, including a color deletion', async () => {
    const cloud = drive();
    const a = device({ [metadata]: [red] });
    await exchangeSettings(a.store, cloud, check);
    const b = device();
    await exchangeSettings(b.store, cloud, check);
    await b.store.write({ owner: 'user1', key: metadata, value: [red, blue] });
    const old = [...cloud.files];
    a.use();
    await a.store.write({ owner: 'user1', key: metadata, value: [gray] });
    await exchangeSettings(a.store, cloud, check);
    b.use();
    // B had already listed the old snapshot while A was publishing its own.
    cloud.list.mockResolvedValueOnce(old.map(([id]) => id));
    cloud.read.mockResolvedValueOnce(old[0]![1]);
    await exchangeSettings(b.store, cloud, check);
    expect(cloud.files.size).toBe(2);
    a.use();
    await exchangeSettings(a.store, cloud, check);
    expect(cloud.files.size).toBe(1);
    expect(cloud.latest()[metadata]).toEqual(expect.arrayContaining([gray, blue]));
    expect(cloud.latest()[metadata]).not.toContainEqual(red);
    b.use();
    await exchangeSettings(b.store, cloud, check);
    expect(b.cache().values).toEqual(a.cache().values);
  });

  it('only removes merged snapshots after verifying a newly created file', async () => {
    const { store } = device();
    const cloud = drive();
    await exchangeSettings(store, cloud, check);
    await store.write({ owner: 'user1', key: metadata, value: [red] });
    const read = cloud.read.getMockImplementation()!;
    cloud.read.mockImplementation(async id => id === '2' ? initialDocument({}, 'other') : read(id));
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow('verification');
    expect(cloud.remove).not.toHaveBeenCalled();
    expect(cloud.files.has('1')).toBe(true);
  });

  it('parks pending changes when switching accounts and rejects stale writes', async () => {
    const { store, restart, cache, local, changed } = device({ [metadata]: [red] }, { [catalog]: ['work'] });
    const first = drive();
    const second = drive();
    second.accountId.mockResolvedValue('user2');
    await exchangeSettings(store, first, check);
    await store.write({ owner: 'user1', key: metadata, value: [blue] });
    await exchangeSettings(store, second, check);
    expect(changed).toHaveBeenCalledOnce();
    expect(local.data[catalog]).toBeUndefined();
    expect(second.latest()[metadata]).toBeUndefined();
    await expect(store.write({ owner: 'user1', key: metadata, value: [gray] })).rejects.toThrow();
    await exchangeSettings(restart(), first, check);
    expect(cache().values[metadata]).toEqual([blue]);
    expect(first.latest()[metadata]).toEqual([blue]);
  });
});
