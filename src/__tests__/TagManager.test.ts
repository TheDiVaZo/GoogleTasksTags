import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagManager } from '../background/TagManager';
import { GoogleTasksApiClient } from '../background/googleTasksApi';
import { HIDDEN_TAGS_STORAGE_KEY, SETTINGS_STORAGE_KEY } from '../settings/settingsSchema';
import {
  changeHiddenTags, loadMetadata, TagMetadata, TagProperty, TAG_METADATA_KEY, TAG_NAMES_KEY,
} from '../settings/TagMetadata';
import type { GoogleTaskRaw } from '../shared/types';
import { tagForeground } from '../ui/tagColors';

function area(data: Record<string, unknown> = {}) {
  return {
    data,
    get: async (keys: string | string[]) => Object.fromEntries(
      [keys].flat().filter(key => key in data).map(key => [key, data[key]]),
    ),
    set: vi.fn(async (changes: Record<string, unknown>) => { Object.assign(data, changes); }),
    remove: async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete data[key];
    },
  };
}

function fixture() {
  const local = area({ [TAG_NAMES_KEY]: ['unused'] });
  const sync = area({
    [SETTINGS_STORAGE_KEY]: { persistHiddenTags: true },
    [HIDDEN_TAGS_STORAGE_KEY]: ['a', 'hidden'],
    [TAG_METADATA_KEY]: [['a', { color: '#000000' }], ['b', { color: '#FFFFFF' }]],
  });
  vi.stubGlobal('chrome', {
    storage: { sync, local },
    runtime: { getManifest: () => ({ oauth2: { client_id: 'test' } }) },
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
  const fetchAllTasks = vi.fn(async () => ({ lists: [], tasksByList }));
  const patchTask = vi.fn(async (list: string, id: string, patch: { notes?: string }) => {
    const task = tasksByList[list]!.find(item => item.id === id)!;
    Object.assign(task, patch);
    return task;
  });
  const notify = vi.fn();
  const manager = new TagManager({ fetchAllTasks, patchTask }, notify);
  return { manager, local, sync, fetchAllTasks, patchTask, notify, tasksByList };
}

afterEach(() => vi.unstubAllGlobals());

describe('tag catalog and metadata', () => {
  it('preserves unused names, filters children/deleted tasks and avoids repeated scans', async () => {
    const { manager, local, fetchAllTasks } = fixture();
    expect((await manager.list()).sort()).toEqual(['a', 'archived', 'b', 'unused']);
    await manager.list();
    expect(fetchAllTasks).toHaveBeenCalledExactlyOnceWith(true);
    expect(local.data).toEqual({
      [TAG_NAMES_KEY]: expect.arrayContaining(['a', 'archived', 'b', 'unused']),
      gtt_tag_scan_v1: expect.any(Number),
    });
    await manager.list(true);
    expect(fetchAllTasks).toHaveBeenCalledTimes(2);
  });

  it('validates colors, handles arbitrary valid names and falls back on quota errors', async () => {
    const { manager, sync, local, patchTask } = fixture();
    const metadata = new TagMetadata();
    expect(() => metadata.setProperty(TagProperty.COLOR, 'url(test)')).toThrow();
    sync.set.mockRejectedValueOnce(new Error('quota'));
    await manager.setColor('__proto__', '#12abef');
    expect((await loadMetadata()).get('__proto__')?.getProperty(TagProperty.COLOR)).toBe('#12ABEF');
    expect(local.data[TAG_METADATA_KEY]).toBeDefined();
    await manager.setColor('__proto__', null);
    expect((await loadMetadata()).has('__proto__')).toBe(false);
    expect(local.data[TAG_METADATA_KEY]).toBeUndefined();
    expect(patchTask).not.toHaveBeenCalled();
    expect(tagForeground('#102040')).toBe('#ffffff');
    expect(tagForeground('#FFEB3B')).toBe('#000000');
  });
});

describe('global tag changes', () => {
  it('renames immediately across lists, transferring metadata and visibility', async () => {
    const { manager, patchTask, local, sync, notify } = fixture();
    expect(await manager.change('a', 'Учёба')).toEqual({ kind: 'done', count: 3, failed: 0 });
    expect(patchTask).toHaveBeenCalledTimes(3);
    expect(patchTask).toHaveBeenCalledWith('first', '1', { notes: 'a\n:tags:Учёба,b' }, '"v1"');
    expect(patchTask).toHaveBeenCalledWith('second', '4', { notes: ':tags:Учёба,archived' }, undefined);
    expect(sync.data[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden', 'Учёба']);
    const map = await loadMetadata();
    expect(map.get('Учёба')?.getProperty(TagProperty.COLOR)).toBe('#000000');
    expect(map.has('a')).toBe(false);
    expect(local.data[TAG_NAMES_KEY]).not.toContain('a');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ complete: true, merged: false }));
  });

  it('requires merge confirmation and retains the destination color and filter', async () => {
    const { manager, patchTask, sync } = fixture();
    const preview = await manager.change('a', 'b');
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    expect(preview.count).toBe(3);
    expect(patchTask).not.toHaveBeenCalled();
    await manager.change('a', 'b', preview.confirmation);
    expect(patchTask).toHaveBeenCalledWith('first', '1', { notes: 'a\n:tags:b' }, '"v1"');
    expect(sync.data[TAG_METADATA_KEY]).toEqual([['b', { color: '#FFFFFF' }]]);
    expect(changeHiddenTags(['a', 'b'], 'a', 'b', true)).toEqual(['b']);
    expect(sync.data[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden']);
  });

  it('rechecks the actual set of targets before deletion even if the count is unchanged', async () => {
    const { manager, tasksByList, patchTask, sync, local } = fixture();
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
    expect(sync.data[HIDDEN_TAGS_STORAGE_KEY]).toEqual(['hidden']);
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
    const { manager, patchTask, local, sync, notify } = fixture();
    const preview = await manager.change('a', null);
    if (preview.kind !== 'confirm') throw new Error('Missing confirmation');
    patchTask.mockRejectedValueOnce(new Error('412'));
    const result = await manager.change('a', null, preview.confirmation);
    expect(result).toEqual({ kind: 'done', count: 2, failed: 1 });
    expect(local.data[TAG_NAMES_KEY]).toContain('a');
    expect(sync.data[HIDDEN_TAGS_STORAGE_KEY]).toContain('a');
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
    const api = new GoogleTasksApiClient();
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
