import { afterEach, describe, expect, it, vi } from 'vitest';
import { scopedKey } from '../shared/account';
import { BOARD_STORAGE_KEYS as boards } from '../settings/BoardStore';
import { CACHE_KEY, type SettingsCache, type SettingsValues } from '../settings/SettingsRepository';
import {
  HIDDEN_TAGS_STORAGE_KEY as hidden, LAST_TAB_STORAGE_KEY as lastTab, SETTINGS_STORAGE_KEY as general,
} from '../settings/settingsSchema';
import { TAG_METADATA_KEY as metadata, TAG_NAMES_KEY as catalog } from '../settings/TagMetadata';
import { TAG_ORDER_KEY as order } from '../settings/tagOrder';
import { LocalSettingsBackend, STATE_KEY } from './SettingsBackend';
import { exchangeSettings } from './SettingsSync';
import { editDocument, initialDocument, parseDocument, preferences } from './settingsDocument';

function area(data: SettingsValues) {
  return {
    data,
    get: vi.fn(async (keys: string | string[]) =>
      structuredClone(Object.fromEntries([keys].flat().filter(key => key in data).map(key => [key, data[key]])))),
    set: vi.fn(async (items: SettingsValues) => { Object.assign(data, structuredClone(items)); }),
    remove: vi.fn(async (keys: string | string[]) => { for (const key of [keys].flat()) delete data[key]; }),
  };
}

const profile = 'gaia';
const open = (id: string) => new LocalSettingsBackend(vi.fn(), id);

function device(initial: SettingsValues = {}, backup: SettingsValues = {}, legacySync: SettingsValues = {}) {
  const local = area(backup);
  if (Object.keys(initial).length) {
    const device = crypto.randomUUID();
    local.data[scopedKey(STATE_KEY, profile)] = {
      owner: 'user1', device, doc: initialDocument(initial, device), attached: true, dirty: true,
    };
  }
  const sync = area(legacySync);
  const use = () => vi.stubGlobal('chrome', { storage: { local, sync } });
  const restart = () => open(profile);
  const cache = () => local.data[scopedKey(CACHE_KEY, profile)] as SettingsCache;
  use();
  return { use, restart, local, sync, store: restart(), cache };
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

describe('settings scoped to a verified Tasks account', () => {
  it('keeps offline profiles distinct, including last tab, and rejects stale writes without reading legacy sync', async () => {
    const { local, sync } = device({}, {
      [catalog]: ['private'], [lastTab]: 'search', [CACHE_KEY]: { owner: null, values: { [metadata]: [gray] } },
      [scopedKey(lastTab, 'b')]: 'lists',
    }, { [metadata]: [gray] });
    const a = open('a');
    const b = open('b');
    await a.write({ key: metadata, owner: 'a', value: [red] });
    expect(local.data[scopedKey(lastTab, 'b')]).toBe('lists');
    await b.ready();
    expect(local.data[scopedKey(CACHE_KEY, 'b')]).toMatchObject({ owner: 'b' });
    expect(JSON.stringify(local.data[scopedKey(CACHE_KEY, 'b')])).not.toContain('color');
    await b.write({ key: metadata, owner: 'b', value: [blue] });
    await expect(a.write({ key: metadata, owner: 'b', value: [gray] })).rejects.toThrow('account changed');
    await open('a').ready();
    expect(local.data[scopedKey(CACHE_KEY, 'a')]).toMatchObject({ owner: 'a', values: { [metadata]: [red] } });
    expect(local.data[scopedKey(CACHE_KEY, 'b')]).toMatchObject({ owner: 'b', values: { [metadata]: [blue] } });
    expect(local.data[catalog]).toEqual(['private']);
    expect(local.data[lastTab]).toEqual('search');
    expect(sync.get).not.toHaveBeenCalled();
  });

  it.each(['active', 'parked'])('restores a matching %s Drive profile, its unsent edits and new offline changes once', async kind => {
    const cloud = drive();
    const remote = initialDocument({ [metadata]: [gray], [general]: { language: 'ru' } }, 'old-device');
    cloud.files.set('previous', remote);
    const doc = editDocument(remote, { owner: 'user1', key: metadata, value: [red] }, 'old-device');
    const previous = { owner: 'user1', device: 'old-device', doc, dirty: true, attached: true };
    const oldKey = kind === 'active' ? STATE_KEY : STATE_KEY + '/user1';
    const { local } = device({}, {
      [STATE_KEY]: { owner: 'other', doc: initialDocument({ [order]: ['private'] }, 'another-device') },
      [oldKey]: previous, [catalog]: ['private'],
    });
    const account = open('a');
    await account.write({ owner: 'a', key: metadata, value: [blue] });
    const cache = () => (local.data[scopedKey(CACHE_KEY, 'a')] as SettingsCache).values;
    expect(cache()[metadata]).toEqual([blue]);
    await exchangeSettings(account, cloud, check);
    expect(cache()[metadata]).toEqual(expect.arrayContaining([red, blue]));
    expect(cache()[metadata]).not.toContainEqual(gray);
    expect(cache()[general]).toMatchObject({ language: 'ru' });
    expect(cache()[order]).toBeUndefined();
    expect(cloud.latest()).toEqual(cache());
    expect(local.data[oldKey]).toEqual(previous);
    expect(local.data[scopedKey(catalog, 'a')]).toBeUndefined();
    await account.write({ owner: 'a', key: metadata, value: [gray] });
    await exchangeSettings(open('a'), cloud, check);
    expect(cloud.latest()[metadata]).toEqual([gray]);
  });

  it('never assigns a previous ownerless document or a different Drive profile to the next user', async () => {
    const { local } = device({}, {
      [STATE_KEY]: { owner: null, doc: initialDocument({ [metadata]: [red] }, 'old-device'), dirty: true },
      [STATE_KEY + '/user1']: { owner: 'other', doc: initialDocument({ [metadata]: [blue] }, 'another-device') },
      [catalog]: ['private'],
    });
    const cloud = drive();
    await exchangeSettings(open('recipient'), cloud, check);
    expect(cloud.latest()[metadata]).toBeUndefined();
    expect(local.data[STATE_KEY]).toMatchObject({ owner: null, dirty: true });
    expect(local.data[catalog]).toEqual(['private']);
    expect(local.data[scopedKey(catalog, 'recipient')]).toBeUndefined();
  });

  it('replays only explicit changes from an interrupted first connection over Drive settings', async () => {
    const cloud = drive();
    const initial = initialDocument({}, 'previous');
    const doc = editDocument(initial, { owner: 'user1', key: metadata, value: [red] }, 'previous');
    const { store, cache } = device({}, {
      [STATE_KEY]: { owner: 'user1', device: 'previous', doc, dirty: true, attached: false },
    });
    cloud.files.set('previous', initialDocument({
      [metadata]: [blue], [general]: { language: 'ru', persistHiddenTags: true }, [hidden]: ['home'],
    }, 'another-device'));
    await exchangeSettings(store, cloud, check);
    expect(cache().values).toMatchObject({
      [general]: { language: 'ru', persistHiddenTags: true },
      [hidden]: ['home'],
      [metadata]: expect.arrayContaining([red, blue]),
    });
    expect(cloud.latest()).toEqual(cache().values);
  });

  it('keeps changes made before granting Drive over an existing document, even across a lost upload response', async () => {
    device();
    const cloud = drive();
    const base = initialDocument({ [metadata]: [blue] }, 'remote');
    cloud.files.set('old', editDocument(base, { owner: 'user1', key: general, value: { language: 'ru' } }, 'remote'));
    await open('a').write({ owner: 'a', key: general, value: { language: 'en' } });
    const read = cloud.read.getMockImplementation()!;
    cloud.read.mockImplementationOnce(read).mockRejectedValueOnce(new Error('offline'));
    await expect(exchangeSettings(open('a'), cloud, check)).rejects.toThrow('offline');
    await exchangeSettings(open('a'), cloud, check);
    expect(cloud.latest()[metadata]).toEqual([blue]);
    expect(cloud.latest()[general]).toMatchObject({ language: 'en' });
    expect(cloud.files.size).toBe(1);
  });

  it('blocks a different Drive owner even after restart and retains the original user settings', async () => {
    const { local } = device();
    const account = open('a');
    await exchangeSettings(account, drive(), check);
    await account.write({ owner: 'a', key: metadata, value: [red] });
    const wrong = drive();
    wrong.accountId.mockResolvedValue('user2');
    await expect(exchangeSettings(open('a'), wrong, check)).rejects.toThrow('Drive account changed');
    expect(wrong.list).not.toHaveBeenCalled();
    expect(wrong.create).not.toHaveBeenCalled();
    expect(local.data[scopedKey(CACHE_KEY, 'a')]).toMatchObject({ values: { [metadata]: [red] } });
  });
});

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
    await worker.write({ owner: profile, key: boards.search, value: { hideEmpty: false, showHiddenTasks: false } });
    await worker.write({ owner: profile, key: boards.native, value: { showHiddenTasks: true } });
    await exchangeSettings(first.restart(), cloud, check);
    const fresh = device();
    await exchangeSettings(fresh.store, cloud, check);
    expect(fresh.cache().values[boards.search]).toMatchObject({ showHiddenTasks: false, hideEmpty: false });
    expect(fresh.cache().values[boards.native]).toMatchObject({ showHiddenTasks: true });
    expect(fresh.cache().values[boards.lists]).toMatchObject({ showHiddenTasks: false });
    expect(fresh.cache().values[metadata]).toEqual([red]);
  });

  it('leaves old Chrome Sync values and unowned pending edits untouched when restoring from Drive', async () => {
    const cloud = drive();
    const first = device({ [general]: { startupTab: 'last' }, [metadata]: [red] },
      { [scopedKey(lastTab, profile)]: 'tags' });
    await exchangeSettings(first.store, cloud, check);
    expect(first.local.data[scopedKey(lastTab, profile)]).toBe('tags');
    const fresh = device({}, {
      [metadata]: [blue], [metadata + '_pending']: 'set', [order + '_pending']: 'remove',
      [lastTab]: 'search', [catalog]: ['private'],
    }, {
      [general]: { language: 'en', persistHiddenTags: true }, [order]: ['a', 'b'], [metadata]: [blue], [hidden]: ['a'],
    });
    await exchangeSettings(fresh.store, cloud, check);
    expect(fresh.cache().values).toEqual(first.cache().values);
    expect(fresh.cache().values[metadata]).toEqual([red]);
    expect(fresh.local.data[lastTab]).toBe('search');
    expect(fresh.local.data[scopedKey(lastTab, profile)]).toBeUndefined();
    expect(fresh.local.data[metadata + '_pending']).toBe('set');
    expect(fresh.sync.get).not.toHaveBeenCalled();
    expect(fresh.sync.set).not.toHaveBeenCalled();
    expect(fresh.sync.remove).not.toHaveBeenCalled();
    expect(cloud.create).toHaveBeenCalledOnce();
  });

  it('does not publish defaults when the local migration read fails, then recovers on restart', async () => {
    const { store, cache, local, restart } = device({}, {
      [STATE_KEY]: { owner: 'user1', doc: initialDocument({ [metadata]: [blue] }, 'old-device'), attached: true },
    });
    const cloud = drive();
    await store.write({ key: metadata, owner: profile, value: [red] });
    local.get.mockRejectedValueOnce(new Error('offline'));
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow('offline');
    expect(cloud.create).not.toHaveBeenCalled();
    expect(cache().values[metadata]).toEqual([red]);
    await exchangeSettings(restart(), cloud, check);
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
    expect(cache().values[metadata]).toEqual(expect.arrayContaining([red, blue]));
    expect(cloud.latest()).toEqual(cache().values);
  });
});

describe('durable settings synchronization', () => {
  it('does not acknowledge an edit made during upload and retries after a worker restart', async () => {
    const { store, restart } = device({ [metadata]: [red] });
    const cloud = drive();
    const upload = cloud.create.getMockImplementation()!;
    cloud.create.mockImplementationOnce(async doc => {
      await store.write({ key: metadata, owner: profile, value: [blue] });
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
    await store.write({ owner: profile, key: metadata, value: [red, blue] });
    await exchangeSettings(restart(), cloud, check);
    expect(cloud.latest()[metadata]).toEqual([red, blue]);
  });

  it('merges two offline devices and concurrent uploads, including a color deletion', async () => {
    const cloud = drive();
    const a = device({ [metadata]: [red] });
    await exchangeSettings(a.store, cloud, check);
    const b = device();
    await exchangeSettings(b.store, cloud, check);
    await b.store.write({ owner: profile, key: metadata, value: [red, blue] });
    const old = [...cloud.files];
    a.use();
    await a.store.write({ owner: profile, key: metadata, value: [gray] });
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
    await store.write({ owner: profile, key: metadata, value: [red] });
    const read = cloud.read.getMockImplementation()!;
    cloud.read.mockImplementation(async id => id === '2' ? initialDocument({}, 'other') : read(id));
    await expect(exchangeSettings(store, cloud, check)).rejects.toThrow('verification');
    expect(cloud.remove).not.toHaveBeenCalled();
    expect(cloud.files.has('1')).toBe(true);
  });

  it('keeps pending changes until the previous account returns without revealing them to another profile', async () => {
    const catalogKey = scopedKey(catalog, profile);
    const { store, restart, cache, local } = device({ [metadata]: [red] }, { [catalogKey]: ['work'] });
    const first = drive();
    const second = drive();
    second.accountId.mockResolvedValue('user2');
    await exchangeSettings(store, first, check);
    await store.write({ owner: profile, key: metadata, value: [blue] });
    store.dispose();
    const other = open('other');
    await exchangeSettings(other, second, check);
    expect(local.data[catalogKey]).toEqual(['work']);
    expect(local.data[scopedKey(catalog, 'other')]).toBeUndefined();
    expect(second.latest()[metadata]).toBeUndefined();
    await expect(store.write({ owner: profile, key: metadata, value: [gray] })).rejects.toThrow();
    await expect(other.write({ owner: profile, key: metadata, value: [gray] })).rejects.toThrow();
    await exchangeSettings(restart(), first, check);
    expect(cache().values[metadata]).toEqual([blue]);
    expect(first.latest()[metadata]).toEqual([blue]);
  });
});
