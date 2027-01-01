import { createAccountServices } from '../background/AccountServices';
import { STATE_KEY } from '../background/SettingsBackend';
import { scopedKey } from '../shared/account';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalSettingsBackend } from '../background/SettingsBackend';
import { editDocument, initialDocument } from '../background/settingsDocument';
import { TagManager } from '../background/TagManager';
import { GoogleTasksApiClient } from '../background/googleTasksApi';
import { mapRawTask } from '../data/taskUpdates';
import { BOARDS } from '../domain/BoardDefinitions';
import { compileBoardView, defaultBoardSettings, type BoardSettings } from '../domain/BoardView';
import { BoardStore } from '../settings/BoardStore';
import { CACHE_KEY, SettingsRepository, type SettingsCache, type SettingsWrite } from '../settings/SettingsRepository';
import { HIDDEN_TAGS_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../settings/settingsSchema';
import {
  changeHiddenTags, loadMetadata, TagMetadata, TagProperty, TAG_METADATA_KEY, TAG_NAMES_KEY,
} from '../settings/TagMetadata';
import { TAG_ORDER_KEY } from '../settings/tagOrder';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';
import { tagForeground } from '../ui/tagColors';

function area(data: Record<string, unknown> = {}) {
  return {
    data,
    get: async (keys?: string | string[] | null) => structuredClone(keys ? Object.fromEntries(
      [keys].flat().filter(key => key in data).map(key => [key, data[key]]),
    ) : data),
    set: vi.fn(async (changes: Record<string, unknown>) => { Object.assign(data, changes); }),
    remove: async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete data[key];
    },
  };
}

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function initialValues(): Record<string, unknown> {
  return {
    [SETTINGS_STORAGE_KEY]: { persistHiddenTags: true },
    [HIDDEN_TAGS_STORAGE_KEY]: ['a', 'hidden'],
    [TAG_METADATA_KEY]: [['a', { color: '#000000' }], ['b', { color: '#FFFFFF' }]],
  };
}

function fixture() {
  const values = initialValues();
  const cache: SettingsCache = { values, owner: null, source: 'local' };
  const local = area({ [TAG_NAMES_KEY]: ['unused'], [CACHE_KEY]: cache });
  const write = vi.fn(async ({ type, key, value, owner }: SettingsWrite & { type: 'SETTINGS_WRITE' }) => {
    if (type !== 'SETTINGS_WRITE' || owner !== cache.owner) throw new Error('Unexpected settings request');
    if (value === undefined) delete values[key];
    else values[key] = structuredClone(value);
    return { ok: true, data: null };
  });
  vi.stubGlobal('chrome', {
    storage: { local },
    runtime: { getManifest: () => ({ oauth2: { client_id: 'test' } }), sendMessage: write },
    identity: { getAuthToken: async () => ({ token: 'test' }) },
  });
  const tasksByList: Record<string, GoogleTaskRaw[]> = {
    first: [
      { id: '1', status: 'needsAction', notes: 'a\n:tags:a,a,b', etag: '"v1"' },
      { id: '2', status: 'needsAction', notes: ':tags:a,child', parent: '1' },
      { id: '3', status: 'completed', notes: ':tags:a,gone', deleted: true },
    ],
    second: [
      { id: '4', status: 'completed', notes: ':tags:a,archived', hidden: true },
      { id: '5', status: 'completed', notes: ':tags:a' },
    ],
  };
  const fetchAllTasks = vi.fn<GoogleTasksApiClient['fetchAllTasks']>(async () => ({ lists: [], tasksByList }));
  const patchTask = vi.fn(async (list: string, id: string, patch: { notes?: string }) => {
    const task = tasksByList[list]!.find(item => item.id === id)!;
    Object.assign(task, patch);
    return task;
  });
  const notify = vi.fn();
  const storage = new SettingsRepository();
  const manager = new TagManager({ fetchAllTasks, patchTask }, notify, storage);
  return { manager, local, values, write, storage, fetchAllTasks, patchTask, notify, tasksByList };
}

afterEach(() => vi.unstubAllGlobals());

describe('tags created in the sidebar', () => {
  it('creates a durable tag without touching Google Tasks, keeps it after a color reset and appends it to a custom order', async () => {
    const { manager, storage, values, fetchAllTasks, patchTask } = fixture();
    values[TAG_ORDER_KEY] = ['b', 'a', 'unused'];
    await manager.create('  Дела  ', '#abc123');
    expect((await loadMetadata(storage)).get('Дела')?.toJSON()).toEqual({ keepEmpty: true, color: '#ABC123' });
    expect(values[TAG_ORDER_KEY]).toEqual(['b', 'a', 'unused', 'Дела']);
    await manager.setColor('Дела', null);
    expect((await loadMetadata(storage)).get('Дела')?.toJSON()).toEqual({ keepEmpty: true });
    expect(fetchAllTasks).not.toHaveBeenCalled();
    expect(patchTask).not.toHaveBeenCalled();
    const restarted = new TagManager({ fetchAllTasks, patchTask }, vi.fn(), storage);
    expect(await restarted.list()).toContain('Дела');
  });

  it('rejects invalid input and duplicates without replacing the existing color', async () => {
    const { manager, storage, write } = fixture();
    await expect(manager.create('bad name', null)).rejects.toThrow();
    await expect(manager.create('new', '#abc')).rejects.toThrow();
    await expect(manager.create('a', '#123456')).rejects.toThrow();
    await expect(manager.create('unused', null)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    const first = manager.create('new', null);
    const duplicate = manager.create('new', '#AA4455');
    await first;
    await expect(duplicate).rejects.toThrow();
    const metadata = await loadMetadata(storage);
    expect(metadata.get('a')?.toJSON()).toEqual({ color: '#000000' });
    expect(metadata.get('new')?.toJSON()).toEqual({ keepEmpty: true });
  });

  it('renames an empty tag and asks for confirmation to remove it with a count of zero', async () => {
    const { manager, storage, patchTask } = fixture();
    await manager.create('new', '#123456');
    expect(await manager.change('new', 'test')).toEqual({ kind: 'done', count: 0, failed: 0 });
    const metadata = await loadMetadata(storage);
    expect(metadata.has('new')).toBe(false);
    expect(metadata.get('test')?.toJSON()).toEqual({ color: '#123456', keepEmpty: true });
    const preview = await manager.change('test', null);
    if (preview.kind !== 'confirm') throw new Error('Missing deletion confirmation');
    expect(preview.count).toBe(0);
    expect(await manager.list()).toContain('test');
    await manager.change('test', null, preview.confirmation);
    expect(await manager.list()).not.toContain('test');
    expect((await loadMetadata(storage)).has('test')).toBe(false);
    expect(patchTask).not.toHaveBeenCalled();
  });

  it('keeps a manually created tag visible after merging, preserving the destination color', async () => {
    const { manager, storage } = fixture();
    await manager.create('new', '#123456');
    const preview = await manager.change('new', 'b');
    if (preview.kind !== 'confirm') throw new Error('Missing merge confirmation');
    await manager.change('new', 'b', preview.confirmation);
    expect((await loadMetadata(storage)).get('b')?.toJSON()).toEqual({ keepEmpty: true, color: '#FFFFFF' });
  });

  it('prevents a queued creation after the account changes', async () => {
    const { manager, write } = fixture();
    const creation = manager.create('new', '#ABC123');
    manager.invalidateAccount();
    await expect(creation).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('shared tag order', () => {
  it('handles move and reset messages without Google access and includes names outside the current view', async () => {
    const id = '100000000000000000001';
    const sync = area(initialValues());
    const names = scopedKey(TAG_NAMES_KEY, id);
    const local = area({
      [names]: ['unused'],
      [scopedKey(STATE_KEY, id)]: {
        owner: null, device: 'test', doc: initialDocument(initialValues(), 'test'), attached: false, dirty: false,
      },
    });
    const saved = () => (local.data[scopedKey(CACHE_KEY, id)] as SettingsCache).values;
    vi.stubGlobal('chrome', { storage: { sync, local } });
    const context = createAccountServices(id, async () => {});
    const send = context.handleRequest;
    const move: BackgroundRequest = { type: 'MOVE_TAG', from: 'visible', to: 'a', names: ['a', 'visible', 'bad tag'] };
    const order = ['visible', 'a', 'b', 'unused'];
    expect(await send(move)).toEqual({ ok: true, data: order });
    expect(saved()[TAG_ORDER_KEY]).toEqual(order);
    expect(await send({ type: 'MOVE_TAG', from: 'missing', to: 'a', names: [] })).toMatchObject({ ok: false });
    expect(saved()[TAG_ORDER_KEY]).toEqual(order);
    expect(await send({ type: 'RESET_TAG_ORDER' })).toEqual({ ok: true, data: [] });
    expect(saved()[TAG_ORDER_KEY]).toBeUndefined();
    expect(saved()[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['a', 'hidden']);
    expect(sync.data).toEqual(initialValues());
    expect(sync.set).not.toHaveBeenCalled();
    expect(local.data[names]).toEqual(['unused']);
    context.sync.dispose();
  });

  it('uses the alphabet until a manual move and after reset, including newly discovered names', async () => {
    const { manager, values, write } = fixture();
    expect(await manager.list()).toEqual(['a', 'archived', 'b', 'unused']);
    await manager.recordTask('first', { id: 'new', status: 'needsAction', notes: ':tags:aa' });
    expect(write).not.toHaveBeenCalled();
    await manager.move('unused', 'a', ['unused', 'a']);
    expect(await manager.list()).toEqual(['unused', 'a', 'aa', 'archived', 'b']);
    await manager.resetOrder();
    await manager.recordTask('first', { id: 'next', status: 'needsAction', notes: ':tags:ab' });
    expect(await manager.list(true)).toEqual(['a', 'aa', 'ab', 'archived', 'b', 'unused']);
    expect(write.mock.calls.map(([message]) => message.key)).toEqual([TAG_ORDER_KEY, TAG_ORDER_KEY]);
    expect(values[TAG_ORDER_KEY]).toBeUndefined();
  });

  it('appends discoveries once, preserving hidden, unused and other-device positions across scans', async () => {
    const { manager, values, write, fetchAllTasks } = fixture();
    const start = ['unused', 'elsewhere', 'b', 'a'];
    values[TAG_ORDER_KEY] = start;
    fetchAllTasks.mockResolvedValueOnce({ lists: [], tasksByList: {
      first: [{ id: 'visible', status: 'needsAction', notes: ':tags:visible,a' }],
    } });
    await manager.fetchVisibleTasks();
    await manager.recordTask('first', { id: '2', status: 'needsAction', notes: ':tags:aa' });
    expect(await manager.list()).toEqual(['unused', 'b', 'a', 'visible', 'aa', 'archived']);
    expect(values[TAG_ORDER_KEY]).toEqual([...start, 'visible', 'aa', 'archived']);
    await manager.list(true);
    await manager.fetchVisibleTasks();
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('serializes moves against the latest cached order and retains it on a failed reset', async () => {
    const { manager, values, write } = fixture();
    await manager.list();
    values[TAG_ORDER_KEY] = ['unused', 'archived', 'b', 'a'];
    const first = await manager.move('a', 'b', ['a', 'b']);
    expect(first).toEqual(['unused', 'archived', 'a', 'b']);
    expect(values[TAG_ORDER_KEY]).toEqual(first);
    expect(await manager.list()).toEqual(first);
    expect(write).toHaveBeenCalledOnce();
    await Promise.all([manager.move('b', 'unused', []), manager.move('a', 'unused', [])]);
    const moved = ['b', 'a', 'unused', 'archived'];
    expect(values[TAG_ORDER_KEY]).toEqual(moved);
    write.mockRejectedValueOnce(new Error('worker unavailable'));
    await expect(manager.resetOrder()).rejects.toThrow();
    expect(await manager.list()).toEqual(moved);
    await manager.resetOrder();
    expect(await manager.list()).toEqual(['a', 'archived', 'b', 'unused']);
    expect(values[TAG_ORDER_KEY]).toBeUndefined();
  });

  it('reads the saved order and reset across restarts without issuing duplicate writes', async () => {
    const { manager, write, fetchAllTasks, patchTask } = fixture();
    const restart = () => new TagManager({ fetchAllTasks, patchTask }, vi.fn());
    await manager.list();
    const order = await manager.move('unused', 'a', []);
    const recovered = restart();
    expect(await recovered.list()).toEqual(order);
    expect(write).toHaveBeenCalledOnce();
    await recovered.resetOrder();
    expect(await restart().list()).toEqual(['a', 'archived', 'b', 'unused']);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('does not overwrite an unreadable order when moving or refreshing tags', async () => {
    const { manager, storage, values, write } = fixture();
    const saved = ['otherDevice', 'b', 'a'];
    values[TAG_ORDER_KEY] = saved;
    const get = storage.get.bind(storage);
    vi.spyOn(storage, 'get').mockImplementation(async (key, options) => {
      if (key === TAG_ORDER_KEY) throw new Error('unavailable');
      return get(key, options);
    });
    await expect(manager.move('b', 'a', [])).rejects.toThrow();
    expect(await manager.list()).toContain('archived');
    expect(write).not.toHaveBeenCalled();
    expect(values[TAG_ORDER_KEY]).toEqual(saved);
  });

  it('can move, extend and reset a local-only order after restarting the worker', async () => {
    const { manager, values, fetchAllTasks, patchTask } = fixture();
    delete values[TAG_METADATA_KEY];
    await manager.move('unused', 'a', ['a', 'unused']);
    const restarted = new TagManager({ fetchAllTasks, patchTask }, vi.fn());
    await restarted.setColor('colorOnly', '#ABCDEF');
    expect(await restarted.list()).toEqual(['unused', 'a', 'colorOnly', 'archived', 'b']);
    expect(values[TAG_ORDER_KEY]).toEqual(['unused', 'a', 'colorOnly', 'archived', 'b']);
    await restarted.resetOrder();
    expect(await restarted.list()).toEqual(['a', 'archived', 'b', 'colorOnly', 'unused']);
    expect(values[TAG_ORDER_KEY]).toBeUndefined();
  });

  it('applies rename, merge and deletion to the most recent order, even during a slow PATCH', async () => {
    const { manager, values, patchTask, tasksByList } = fixture();
    values[TAG_ORDER_KEY] = ['a', 'unused', 'archived', 'b', 'elsewhere'];
    const started = signal();
    const release = signal();
    patchTask.mockImplementationOnce(async (_list, _id, patch) => {
      started.resolve();
      await release.promise;
      return Object.assign(tasksByList.first![0]!, patch);
    });
    const rename = manager.change('a', 'office');
    await started.promise;
    await manager.move('unused', 'a', []);
    release.resolve();
    await rename;
    expect(values[TAG_ORDER_KEY]).toEqual(['unused', 'office', 'archived', 'b', 'elsewhere']);
    const merge = await manager.change('office', 'b');
    if (merge.kind !== 'confirm') throw new Error('Missing merge confirmation');
    await manager.change('office', 'b', merge.confirmation);
    expect(values[TAG_ORDER_KEY]).toEqual(['unused', 'archived', 'b', 'elsewhere']);
    const deletion = await manager.change('b', null);
    if (deletion.kind !== 'confirm') throw new Error('Missing deletion confirmation');
    await manager.change('b', null, deletion.confirmation);
    expect(values[TAG_ORDER_KEY]).toEqual(['unused', 'archived', 'elsewhere']);
  });

  it('discards the catalog commit when the account changes during a bulk rename', async () => {
    const { manager, notify, values, patchTask, tasksByList } = fixture();
    const started = signal();
    const release = signal();
    patchTask.mockImplementationOnce(async (_list, _id, patch) => {
      started.resolve();
      await release.promise;
      return Object.assign(tasksByList.first![0]!, patch);
    });
    const rename = manager.change('a', 'office');
    await started.promise;
    manager.invalidateAccount();
    release.resolve();
    await expect(rename).rejects.toThrow();
    expect(notify).not.toHaveBeenCalled();
    expect(values).toEqual(initialValues());
  });

  it('retains the source position after a partial rename and appends the newly used target', async () => {
    const { manager, values, patchTask } = fixture();
    const start = ['b', 'a', 'unused', 'archived'];
    values[TAG_ORDER_KEY] = start;
    patchTask.mockRejectedValueOnce(new Error('412'));
    expect(await manager.change('a', 'office')).toMatchObject({ kind: 'done', failed: 1 });
    expect(values[TAG_ORDER_KEY]).toEqual([...start, 'office']);
  });
});

describe('tag catalog and metadata', () => {
  it('submits the exact metadata baseline when adding a color to a restored cache', async () => {
    const { manager, local, values, write } = fixture();
    (local.data[CACHE_KEY] as SettingsCache).source = 'restore';
    const original = values[TAG_METADATA_KEY];
    await manager.setColor('new', '#abcdef');
    expect(values[TAG_METADATA_KEY]).toEqual([
      ['a', { color: '#000000' }], ['b', { color: '#FFFFFF' }], ['new', { color: '#ABCDEF' }],
    ]);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({
      type: 'SETTINGS_WRITE', key: TAG_METADATA_KEY, base: original, value: values[TAG_METADATA_KEY],
    }));
    expect(local.set).not.toHaveBeenCalled();
  });

  it('does not save a partial color map when the cache is unreadable', async () => {
    const { manager, local, values, write } = fixture();
    const read = vi.spyOn(local, 'get').mockRejectedValue(new Error('unavailable'));
    await expect(manager.setColor('a', null)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(local.set).not.toHaveBeenCalled();
    read.mockRestore();
    await manager.setColor('a', null);
    expect(values[TAG_METADATA_KEY]).toEqual([['b', { color: '#FFFFFF' }]]);
  });

  it('retains the last confirmed state after a failed color change and allows retries', async () => {
    const { manager, values, write } = fixture();
    await manager.setColor('a', '#112233');
    write.mockResolvedValueOnce({ ok: false, data: null });
    await expect(manager.setColor('b', '#445566')).rejects.toThrow();
    expect(values[TAG_METADATA_KEY]).toEqual([
      ['a', { color: '#112233' }], ['b', { color: '#FFFFFF' }],
    ]);
    await manager.setColor('b', '#445566');
    expect(values[TAG_METADATA_KEY]).toEqual([
      ['a', { color: '#112233' }], ['b', { color: '#445566' }],
    ]);
  });

  it('can set the first color in a local-only profile', async () => {
    const { manager, values } = fixture();
    delete values[TAG_METADATA_KEY];
    await manager.setColor('a', '#112233');
    expect(values[TAG_METADATA_KEY]).toEqual([['a', { color: '#112233' }]]);
  });

  it('preserves a concurrent Drive color edit arriving between a local read and write', async () => {
    const { fetchAllTasks, patchTask } = fixture();
    const backend = new LocalSettingsBackend(vi.fn(), 'profile');
    const storage = new SettingsRepository([], backend, 'profile');
    const manager = new TagManager({ fetchAllTasks, patchTask }, vi.fn(), storage);
    const original = initialDocument(initialValues(), 'other-device');
    await backend.selectAccount('account');
    await backend.prepare('account', [original]);
    const changed = editDocument(original, {
      owner: 'account', key: TAG_METADATA_KEY,
      value: [['a', { color: '#112233' }], ['b', { color: '#FFFFFF' }], ['new', { color: '#778899' }]],
    }, 'other-device');
    const write = backend.write.bind(backend);
    vi.spyOn(backend, 'write').mockImplementationOnce(async change => {
      await backend.prepare('account', [changed]);
      return write(change);
    });
    await manager.setColor('b', '#AABBCC');
    const colors = await loadMetadata(storage);
    expect(colors.get('a')?.getProperty(TagProperty.COLOR)).toBe('#112233');
    expect(colors.get('b')?.getProperty(TagProperty.COLOR)).toBe('#AABBCC');
    expect(colors.get('new')?.getProperty(TagProperty.COLOR)).toBe('#778899');
  });

  it('saves colors in order during a full scan and shares concurrent scans', async () => {
    const { manager, fetchAllTasks, tasksByList } = fixture();
    const started = signal();
    const release = signal();
    fetchAllTasks.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { lists: [], tasksByList };
    });
    const loading = manager.list();
    await started.promise;
    const duplicate = manager.list(true);
    await Promise.all([
      manager.setColor('a', '#112233'), manager.setColor('b', '#abcdef'), manager.setColor('a', '#445566'),
    ]);
    const colors = await loadMetadata();
    expect(colors.get('a')?.getProperty(TagProperty.COLOR)).toBe('#445566');
    expect(colors.get('b')?.getProperty(TagProperty.COLOR)).toBe('#ABCDEF');
    release.resolve();
    expect(await loading).toEqual(await duplicate);
    expect(fetchAllTasks).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('shares visible reads across tabs, allows force reloads and forgets failed reads', async () => {
    const { manager, fetchAllTasks } = fixture();
    fetchAllTasks.mockRejectedValueOnce(new Error('offline'));
    await expect(Promise.all([manager.fetchVisibleTasks(), manager.fetchVisibleTasks()]))
      .rejects.toThrow('offline');
    expect(fetchAllTasks).toHaveBeenCalledTimes(1);
    await Promise.all([manager.fetchVisibleTasks(), manager.fetchVisibleTasks(true)]);
    expect(fetchAllTasks).toHaveBeenCalledTimes(3);
  });

  it('reports list progress only for the initiating tab of a shared visible read', async () => {
    const { manager, fetchAllTasks } = fixture();
    const list = { id: 'list', title: 'Work' };
    const rows = [{ id: 'task', status: 'needsAction' } as const];
    const result = { lists: [list], tasksByList: { list: rows } };
    const first = vi.fn();
    const other = vi.fn();
    fetchAllTasks.mockImplementationOnce(async (archive, onList) => {
      expect(archive).toBe(false);
      onList?.(list, rows, result.lists);
      return result;
    });
    expect(await Promise.all([manager.fetchVisibleTasks(false, first), manager.fetchVisibleTasks(false, other)]))
      .toEqual([result, result]);
    expect(fetchAllTasks).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledExactlyOnceWith(list, rows, result.lists);
    expect(other).not.toHaveBeenCalled();
  });

  it.each(['write', 'force'])('ignores late progress from a read superseded by %s', async reason => {
    const { manager, fetchAllTasks } = fixture();
    const started = signal();
    const release = signal();
    const list = { id: 'list', title: 'Work' };
    const progress = vi.fn();
    fetchAllTasks.mockImplementationOnce(async (_, onList) => {
      started.resolve();
      await release.promise;
      onList?.(list, [], [list]);
      return { lists: [list], tasksByList: { list: [] } };
    });
    const pending = manager.fetchVisibleTasks(false, progress);
    await started.promise;
    if (reason === 'write') manager.recordDeletion(list.id, 'task');
    else await manager.fetchVisibleTasks(true);
    release.resolve();
    await pending;
    expect(progress).not.toHaveBeenCalled();
    expect(fetchAllTasks.mock.calls[1]).toEqual([]);
  });

  it('preserves unused names, filters children/deleted tasks and avoids repeated scans', async () => {
    const { manager, local, fetchAllTasks } = fixture();
    expect((await manager.list()).sort()).toEqual(['a', 'archived', 'b', 'unused']);
    await manager.list();
    expect(fetchAllTasks).toHaveBeenCalledExactlyOnceWith(true);
    expect(local.data).toMatchObject({
      [TAG_NAMES_KEY]: expect.arrayContaining(['a', 'archived', 'b', 'unused']),
      gtt_tag_scan_v1: expect.any(Number),
    });
    await manager.list(true);
    expect(fetchAllTasks).toHaveBeenCalledTimes(2);
  });

  it('validates colors and handles arbitrary valid names without modifying tasks', async () => {
    const { manager, values, patchTask } = fixture();
    const metadata = new TagMetadata();
    expect(() => metadata.setProperty(TagProperty.COLOR, 'url(test)')).toThrow();
    await manager.setColor('__proto__', '#12abef');
    expect((await loadMetadata()).get('__proto__')?.getProperty(TagProperty.COLOR)).toBe('#12ABEF');
    await manager.setColor('__proto__', null);
    expect((await loadMetadata()).has('__proto__')).toBe(false);
    expect(values[TAG_METADATA_KEY]).toEqual(initialValues()[TAG_METADATA_KEY]);
    expect(patchTask).not.toHaveBeenCalled();
    expect(tagForeground('#102040')).toBe('#ffffff');
    expect(tagForeground('#FFEB3B')).toBe('#000000');
  });
});

describe('global tag changes', () => {
  it('keeps matching tasks on all five boards after renaming a tag and reopening the page', async () => {
    const { manager, values, tasksByList } = fixture();
    values[SETTINGS_STORAGE_KEY] = { persistHiddenTags: false };
    const page = new BoardStore(vi.fn());
    const ids = ['native', 'lists', 'tags', 'search', 'starred'] as const;
    const rules = (tag: string): BoardSettings => ({
      filters: {
        operator: 'and', children: [
          { field: 'tags', operator: 'any', value: [tag, 'A', 'a2'] },
          {
            operator: 'or', negated: true, children: [
              { field: 'tags', operator: 'all', value: [tag, 'b'], negated: true },
              { field: 'list', operator: 'any', value: ['a'] },
              { field: 'title', operator: 'equals', value: 'a' },
            ],
          },
        ],
      },
      hideEmpty: false, showHiddenTasks: true, groupBySort: true, sorting: [{ field: 'tags', direction: 'desc' }],
    });
    for (const id of ids) await page.apply(id, rules('a'));

    expect(await manager.change('a', 'office')).toEqual({ kind: 'done', count: 3, failed: 0 });
    const reloaded = new BoardStore(vi.fn());
    await reloaded.start();
    const task = mapRawTask(tasksByList.first![0]!, 'first', 'Inbox', true);
    for (const id of ids) {
      const saved = reloaded.getSettings(id);
      const expected = rules('office');
      expect(saved).toEqual(id === 'native' ? { ...expected, sorting: [], groupBySort: false } : expected);
      expect(compileBoardView(saved, BOARDS[id].systemFilters('')).matches({ task, subtasks: [] })).toBe(true);
    }
    reloaded.stop();
  });

  it('rechecks colors before changing tasks if the merge destination only exists in metadata', async () => {
    const { manager, storage, values, patchTask } = fixture();
    values[TAG_METADATA_KEY] = [['office', { color: '#123456' }]];
    vi.spyOn(storage, 'get').mockRejectedValueOnce(new Error('temporarily unavailable'));
    await expect(manager.change('a', 'office')).rejects.toThrow();
    expect(patchTask).not.toHaveBeenCalled();
    expect(await manager.change('a', 'office')).toMatchObject({ kind: 'confirm', count: 3 });
    expect(patchTask).not.toHaveBeenCalled();
  });

  it('deduplicates merged tags only after confirmation and leaves partial changes alone', async () => {
    const { manager, values, patchTask } = fixture();
    const settings = defaultBoardSettings();
    settings.filters.children.push({ field: 'tags', operator: 'all', value: ['a', 'b', 'c'] });
    await new BoardStore(vi.fn()).apply('tags', settings);
    const preview = await manager.change('a', 'b');
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(values.gtt_board_tags_v1).toEqual(settings);

    patchTask.mockRejectedValueOnce(new Error('412'));
    expect(await manager.change('a', 'b', preview.confirmation)).toEqual({ kind: 'done', count: 2, failed: 1 });
    expect(values.gtt_board_tags_v1).toEqual(settings);
    const retry = await manager.change('a', 'b');
    if (retry.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(await manager.change('a', 'b', retry.confirmation)).toEqual({ kind: 'done', count: 1, failed: 0 });
    expect(values.gtt_board_tags_v1).toMatchObject({
      filters: { children: [{ field: 'tags', operator: 'all', value: ['b', 'c'] }] },
    });
  });

  it('previews from a warm index, rechecks before writing, and sends only visible task bodies', async () => {
    const { manager, fetchAllTasks, tasksByList, notify, local } = fixture();
    await manager.list();
    const catalogReads = vi.spyOn(local, 'get');
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(preview.count).toBe(3);
    expect(await manager.change('a', 'b')).toMatchObject({ kind: 'confirm', count: 3 });
    expect(fetchAllTasks).toHaveBeenCalledExactlyOnceWith(true);
    expect(catalogReads).not.toHaveBeenCalled();
    expect(await manager.change('a', null, preview.confirmation)).toEqual({ kind: 'done', count: 3, failed: 0 });
    expect(fetchAllTasks).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[0]?.[0].changed).toContainEqual({
      listId: 'first', taskId: '1', task: tasksByList.first![0],
    });
    expect(notify.mock.calls[0]?.[0].changed).toContainEqual({ listId: 'second', taskId: '4' });
    expect(Object.keys(local.data).sort()).toEqual([CACHE_KEY, TAG_NAMES_KEY, 'gtt_tag_scan_v1'].sort());
    expect(await manager.change('b', null)).toMatchObject({ kind: 'confirm', count: 1 });
    expect(fetchAllTasks).toHaveBeenCalledTimes(2);
  });

  it('updates the index for inserts, moves, edits and deletions, and expires it after five minutes', async () => {
    const { manager, fetchAllTasks } = fixture();
    await manager.list();
    const task = { id: '1', notes: ':tags:a', status: 'needsAction' } as const;
    await manager.recordTask('second', task);
    await manager.recordTask('second', { ...task, id: 'child', parent: '1' });
    expect(await manager.change('a', null)).toMatchObject({ count: 4 });
    await manager.recordTask('first', { ...task, id: 'moved' }, { listId: 'second', taskId: '1' });
    await manager.recordTask('first', { ...task, notes: ':tags:new' });
    manager.recordDeletion('first', 'moved');
    expect(await manager.change('a', null)).toMatchObject({ count: 2 });
    expect(await manager.change('new', null)).toMatchObject({ count: 1 });
    expect(fetchAllTasks).toHaveBeenCalledTimes(1);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_001);
    try {
      expect(await manager.change('a', null)).toMatchObject({ count: 3 });
      expect(fetchAllTasks).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('uses a new scan if an individual edit changes membership while confirming', async () => {
    const { manager, tasksByList, patchTask, local } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    const started = signal();
    const release = signal();
    const read = local.get;
    vi.spyOn(local, 'get').mockImplementationOnce(async keys => {
      started.resolve();
      await release.promise;
      return read(keys);
    });
    const pending = manager.change('a', null, preview.confirmation);
    await started.promise;
    const task = { id: 'late', status: 'needsAction', notes: ':tags:a' } as const;
    tasksByList.first!.push(task);
    const edited = manager.recordTask('first', task);
    release.resolve();
    await edited;
    expect(await pending).toMatchObject({ kind: 'confirm', count: 4 });
    expect(patchTask).not.toHaveBeenCalled();
  });

  it('preserves concurrent colors and names while a rename is waiting for Google', async () => {
    const { manager, patchTask, tasksByList, local } = fixture();
    const started = signal();
    const release = signal();
    patchTask.mockImplementationOnce(async (_list, _id, patch) => {
      started.resolve();
      await release.promise;
      return Object.assign(tasksByList.first![0]!, patch);
    });
    const rename = manager.change('a', 'work');
    await started.promise;
    await manager.setColor('a', '#123456');
    await manager.setColor('b', '#654321');
    await manager.recordTask('first', { id: 'new', status: 'needsAction', notes: ':tags:another' });
    release.resolve();
    expect(await rename).toEqual({ kind: 'done', count: 3, failed: 0 });
    const saved = await loadMetadata();
    expect(saved.get('work')?.getProperty(TagProperty.COLOR)).toBe('#123456');
    expect(saved.get('b')?.getProperty(TagProperty.COLOR)).toBe('#654321');
    expect(saved.has('a')).toBe(false);
    expect(local.data[TAG_NAMES_KEY]).toContain('another');
  });

  it('discards an older visible response that overlaps a confirmed deletion', async () => {
    const { manager, tasksByList, fetchAllTasks, local } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    const started = signal();
    const release = signal();
    const stale = structuredClone(tasksByList);
    fetchAllTasks.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { lists: [], tasksByList: stale };
    });
    const reading = manager.fetchVisibleTasks();
    await started.promise;
    await manager.change('a', null, preview.confirmation);
    release.resolve();
    expect((await reading).tasksByList.first![0]!.notes).toBe('a\n:tags:b');
    expect(local.data[TAG_NAMES_KEY]).not.toContain('a');
    expect(await manager.list()).not.toContain('a');
  });

  it('does not re-index stale visible notes between two bulk PATCH responses', async () => {
    const { manager, tasksByList, fetchAllTasks, patchTask, local } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    const readStarted = signal();
    const finishRead = signal();
    const patchStarted = signal();
    const finishPatch = signal();
    const stale = structuredClone(tasksByList);
    fetchAllTasks.mockImplementationOnce(async () => {
      readStarted.resolve();
      await finishRead.promise;
      return { lists: [], tasksByList: stale };
    });
    patchTask.mockImplementationOnce(async (_list, _id, patch) => {
      patchStarted.resolve();
      await finishPatch.promise;
      return Object.assign(tasksByList.first![0]!, patch);
    });
    const reading = manager.fetchVisibleTasks();
    await readStarted.promise;
    const deleting = manager.change('a', null, preview.confirmation);
    await patchStarted.promise;
    finishRead.resolve();
    await reading;
    finishPatch.resolve();
    expect(await deleting).toEqual({ kind: 'done', count: 3, failed: 0 });
    expect(await manager.list()).not.toContain('a');
    expect(local.data[TAG_NAMES_KEY]).not.toContain('a');
  });

  it('retains a source tag independently added to a new task while the batch is running', async () => {
    const { manager, tasksByList, patchTask, local, notify } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    patchTask.mockImplementationOnce(async (_list, _id, patch) => {
      const added = { id: 'extra', status: 'needsAction', notes: ':tags:a' } as const;
      tasksByList.second!.push(added);
      await manager.recordTask('second', added);
      return Object.assign(tasksByList.first![0]!, patch);
    });
    expect(await manager.change('a', null, preview.confirmation)).toEqual({ kind: 'done', count: 3, failed: 1 });
    expect(notify.mock.calls[0]?.[0].complete).toBe(false);
    expect(local.data[TAG_NAMES_KEY]).toContain('a');
    expect((await loadMetadata()).has('a')).toBe(true);
    expect(await manager.change('a', null)).toMatchObject({ kind: 'confirm', count: 1 });
  });

  it('renames immediately across lists, transferring metadata and visibility', async () => {
    const { manager, patchTask, local, values, notify } = fixture();
    expect(await manager.change('a', 'Учёба')).toEqual({ kind: 'done', count: 3, failed: 0 });
    expect(patchTask).toHaveBeenCalledTimes(3);
    expect(patchTask).toHaveBeenCalledWith('first', '1', { notes: 'a\n:tags:Учёба,b' }, '"v1"');
    expect(patchTask).toHaveBeenCalledWith('second', '4', { notes: ':tags:Учёба,archived' }, undefined);
    expect(values[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden', 'Учёба']);
    const map = await loadMetadata();
    expect(map.get('Учёба')?.getProperty(TagProperty.COLOR)).toBe('#000000');
    expect(map.has('a')).toBe(false);
    expect(local.data[TAG_NAMES_KEY]).not.toContain('a');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ complete: true, merged: false }));
  });

  it('requires merge confirmation and retains the destination color and filter', async () => {
    const { manager, patchTask, values } = fixture();
    const preview = await manager.change('a', 'b');
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(preview.count).toBe(3);
    expect(patchTask).not.toHaveBeenCalled();
    await manager.change('a', 'b', preview.confirmation);
    expect(patchTask).toHaveBeenCalledWith('first', '1', { notes: 'a\n:tags:b' }, '"v1"');
    expect(values[TAG_METADATA_KEY]).toEqual([['b', { color: '#FFFFFF' }]]);
    expect(changeHiddenTags(['a', 'b'], 'a', 'b', true)).toEqual(['b']);
    expect(values[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden']);
  });

  it('rechecks the actual set of targets before deletion even if the count is unchanged', async () => {
    const { manager, tasksByList, patchTask, values, local } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(preview.count).toBe(3);
    tasksByList.second![1]!.id = 'another';
    const fresh = await manager.change('a', null, preview.confirmation);
    if (fresh.kind !== 'confirm') throw new Error('Stale confirmation was accepted');
    expect(fresh.confirmation).not.toBe(preview.confirmation);
    expect(patchTask).not.toHaveBeenCalled();
    await manager.change('a', null, fresh.confirmation);
    expect(patchTask).toHaveBeenCalledTimes(3);
    expect(tasksByList.first!.map(task => task.notes)).toEqual(['a\n:tags:b', ':tags:a,child', ':tags:a,gone']);
    expect(tasksByList.second!.map(task => task.notes)).toEqual([':tags:archived', '']);
    expect(local.data[TAG_NAMES_KEY]).not.toContain('a');
    expect(values[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden']);
    expect((await loadMetadata()).has('a')).toBe(false);
  });

  it('allows deletion of a saved tag used by zero tasks only after confirmation', async () => {
    const { manager, patchTask, local } = fixture();
    const preview = await manager.change('unused', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(preview.count).toBe(0);
    await manager.change('unused', null, preview.confirmation);
    expect(patchTask).not.toHaveBeenCalled();
    expect(local.data[TAG_NAMES_KEY]).not.toContain('unused');
  });

  it('keeps the source on conflicts and retries only unfinished deletions', async () => {
    const { manager, patchTask, local, values, notify } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    patchTask.mockRejectedValueOnce(new Error('412'));
    const result = await manager.change('a', null, preview.confirmation);
    expect(result).toEqual({ kind: 'done', count: 2, failed: 1 });
    expect(local.data[TAG_NAMES_KEY]).toContain('a');
    expect(values[HIDDEN_TAGS_STORAGE_KEY]).toContain('a');
    expect((await loadMetadata()).has('a')).toBe(true);
    expect(notify.mock.calls[0]?.[0].changed).toHaveLength(2);
    const retry = await manager.change('a', null);
    expect(retry).toMatchObject({ kind: 'confirm', count: 1 });
  });

  it('rejects invalid destinations without accessing Google Tasks', async () => {
    const { manager, fetchAllTasks } = fixture();
    await expect(manager.change('a', 'two words')).rejects.toThrow();
    expect(fetchAllTasks).not.toHaveBeenCalled();
  });
});

describe('tag management API requests', () => {
  it('paginates archived tasks only for management and conditionally updates only notes', async () => {
    fixture();
    const api = new GoogleTasksApiClient({ getAuthToken: async () => 'test-token', invalidateAuthToken: vi.fn() });
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'visible' }], nextPageToken: 'p2' }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'archived', hidden: true }] }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'archived', hidden: true }] }))
      .mockResolvedValueOnce(Response.json({ id: 'visible' }));
    vi.stubGlobal('fetch', fetch);
    expect((await api.listTasks('L', true)).map(item => item.id)).toEqual(['visible', 'archived']);
    expect(fetch.mock.calls[0]?.[0]).toContain('showCompleted=true&showHidden=true&showDeleted=false');
    expect(fetch.mock.calls[1]?.[0]).toContain('pageToken=p2');
    expect(await api.listTasks('L')).toEqual([]);
    await api.patchTask('L', 'visible', { notes: ':tags:b' }, '"abc"');
    expect(fetch.mock.calls[3]?.[1]).toMatchObject({
      method: 'PATCH', headers: { 'If-Match': '"abc"' }, body: '{"notes":":tags:b"}',
    });
  });
});
