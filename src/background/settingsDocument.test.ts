import { describe, expect, it } from 'vitest';
import { defaultBoardSettings, type FilterGroup, type SortRule } from '../domain/BoardView';
import { BOARD_STORAGE_KEYS as boards } from '../settings/BoardStore';
import {
  DEFAULT_SETTINGS, HIDDEN_TAGS_STORAGE_KEY as hidden, LAST_TAB_STORAGE_KEY,
  SETTINGS_STORAGE_KEY as settings,
} from '../settings/settingsSchema';
import { TAG_METADATA_KEY as metadata, TAG_NAMES_KEY } from '../settings/TagMetadata';
import { TAG_ORDER_KEY as order } from '../settings/tagOrder';
import {
  editDocument, initialDocument, mergeDocuments, parseDocument, preferences, sameDocument, type SettingsDocument,
} from './settingsDocument';

const filters: FilterGroup = {
  operator: 'and',
  children: [
    { field: 'tags', operator: 'any', value: ['Дом', 'work'] },
    { operator: 'or', negated: true, children: [
      { field: 'title', operator: 'contains', value: 'due soon' },
      { field: 'due', operator: 'between', value: ['2026-03-19', '2026-05-01'] },
    ] },
  ],
};
const sorting: SortRule[] = [{ field: 'tags', direction: 'asc' }, { field: 'due', direction: 'desc' }];
const color = (tag: string, value: string) => [tag, { color: value }];
const roundTrip = (doc: SettingsDocument) => parseDocument(JSON.parse(JSON.stringify(doc)));

function edit(doc: SettingsDocument, device: string, key: string, value: unknown, base?: unknown) {
  return editDocument(doc, { owner: 'account', key, value, base }, device);
}

describe('settings snapshots', () => {
  it('keeps manually created names independently from colors and respects tag deletion across devices', () => {
    const empty = ['Новый', { keepEmpty: true }];
    const colored = ['Новый', { keepEmpty: true, color: '#123456' }];
    const initial = initialDocument({ [metadata]: [empty], [boards.tags]: {
      sorting: [{ field: 'status', direction: 'desc' }], groupBySort: true,
    } }, 'pc');
    const restored = preferences(roundTrip(initial));
    expect(restored[metadata]).toEqual([empty]);
    expect(restored[boards.tags]).toMatchObject({
      sorting: [{ field: 'status', direction: 'desc' }], groupBySort: true,
    });
    expect(initial.fields['color/Новый']).toBeUndefined();
    const painted = edit(initial, 'pc', metadata, [colored]);
    const cleared = edit(painted, 'phone', metadata, [empty]);
    expect(cleared.fields['keepEmpty/Новый']).toEqual(initial.fields['keepEmpty/Новый']);
    expect(preferences(roundTrip(mergeDocuments(cleared, painted)))[metadata]).toEqual([empty]);
    const removed = edit(cleared, 'pc', metadata, []);
    expect(removed.fields['keepEmpty/Новый']?.value).toBeNull();
    expect(preferences(roundTrip(mergeDocuments(removed, painted)))[metadata]).toBeUndefined();
    for (const [key, value] of [['keepEmpty/Новый', false], ['keepEmpty/bad name', null]] as const) {
      const bad = structuredClone(initial);
      bad.fields[key] = { revision: 1, device: 'pc', value };
      expect(() => roundTrip(bad)).toThrow();
    }
  });

  it('round-trips preferences and all five boards without caching tasks, search or navigation history', () => {
    const board = { filters, sorting, groupBySort: true, hideEmpty: false, showHiddenTasks: true };
    const doc = initialDocument({
      [settings]: {
        language: 'ru', defaultListId: 'target', startupTab: 'last', persistHiddenTags: true,
        tabs: [{ id: 'tags', visible: true }, { id: 'search', visible: false }],
        tabActions: { lists: { showQuickDelete: false } }, extra: 'private-value',
      },
      [hidden]: ['Дом'], [order]: ['work', 'Дом'],
      [metadata]: [color('Дом', '#0102AB'), color('work', '#abcdef')],
      [boards.lists]: { ...board, query: 'private-value' }, [boards.native]: board,
      [boards.tags]: { hideEmpty: false }, [boards.search]: { sorting, showHiddenTasks: false },
      [boards.starred]: { filters, sorting: [{ field: 'starred', direction: 'asc' }] },
      [LAST_TAB_STORAGE_KEY]: 'private-value', [TAG_NAMES_KEY]: ['private-value'],
      tasks: [{ notes: 'private-value' }], token: 'private-value',
    }, 'pc');
    expect(JSON.stringify(doc)).not.toContain('private-value');
    const restored = preferences(roundTrip(doc));
    expect(restored[settings]).toMatchObject({
      language: 'ru', defaultListId: 'target', startupTab: 'last',
      tabActions: { lists: { showQuickDelete: false, showColumnActions: true } },
    });
    expect(restored[hidden]).toEqual(['Дом']);
    expect(restored[order]).toEqual(['work', 'Дом']);
    expect(restored[metadata]).toEqual([color('Дом', '#0102AB'), color('work', '#abcdef')]);
    expect(restored[boards.native]).toEqual({ filters, hideEmpty: false, showHiddenTasks: true });
    expect(restored[boards.lists]).toEqual(board);
    expect(restored[boards.tags]).toEqual({ ...defaultBoardSettings(), hideEmpty: false });
    expect(restored[boards.search]).toEqual({ ...defaultBoardSettings('search'), sorting, showHiddenTasks: false });
    expect(restored[boards.starred]).toEqual({ ...defaultBoardSettings(), filters });
    expect(() => edit(doc, 'pc', LAST_TAB_STORAGE_KEY, 'tags')).toThrow();
  });

  it('accepts earlier snapshots without assigning revisions to implicit visibility defaults', () => {
    const old = initialDocument({ [boards.search]: { filters }, [boards.lists]: { sorting } }, 'old');
    expect(Object.keys(old.fields).some(key => key.endsWith('/showHiddenTasks'))).toBe(false);
    const doc = roundTrip(old);
    const result = preferences(doc);
    expect(result[boards.search]).toEqual({ ...defaultBoardSettings('search'), filters, showHiddenTasks: true });
    expect(result[boards.native]).toMatchObject({ showHiddenTasks: false });
    expect(result[boards.tags]).toMatchObject({ showHiddenTasks: false });
    expect(result[boards.lists]).toMatchObject({ showHiddenTasks: false, sorting });
    expect(result[boards.starred]).toMatchObject({ showHiddenTasks: false });
    expect(sameDocument(doc, mergeDocuments(doc))).toBe(true);
    const after = edit(doc, 'new', boards.search, { ...defaultBoardSettings('search'), filters, sorting });
    expect(after.fields['board/search/showHiddenTasks']).toBeUndefined();
  });

  it('ignores object property order across Chrome storage and Drive but preserves array priority', () => {
    const doc = initialDocument({ [boards.lists]: { filters, sorting } }, 'pc');
    const reordered = structuredClone(doc);
    reordered.fields = Object.fromEntries(Object.entries(reordered.fields).reverse().map(([key, field]) =>
      [key, { value: field.value, device: field.device, revision: field.revision }]));
    reordered.fields['board/lists/filters']!.value = { children: filters.children, operator: filters.operator };
    reordered.fields['board/lists/sorting']!.value = sorting.map(({ direction, field }) => ({ direction, field }));
    expect(sameDocument(doc, roundTrip(reordered))).toBe(true);
    const flipped = edit(reordered, 'pc', boards.lists, { filters, sorting: [...sorting].reverse() });
    expect(flipped.fields['board/lists/sorting']?.revision).toBe(2);
    expect(flipped.fields['board/lists/filters']?.revision).toBe(1);
    reordered.fields['board/lists/sorting']!.value = [...sorting].reverse();
    expect(sameDocument(doc, reordered)).toBe(false);
  });

  it('sanitizes legacy inputs before import but refuses partial or newer remote snapshots', () => {
    const doc = initialDocument({
      [metadata]: [color('invalid tag', '#ffffff'), color('Дом', 'red')],
      [order]: ['Дом', 'Дом', 'bad tag'], [settings]: { language: 'unknown' },
    }, 'pc');
    expect(preferences(roundTrip(doc))[settings]).toEqual(DEFAULT_SETTINGS);
    expect(preferences(doc)[order]).toEqual(['Дом']);
    expect(preferences(doc)[metadata]).toBeUndefined();
    for (const raw of [null, {}, { ...doc, schema: 2 }, { schema: 1, fields: [] }, { schema: 1, fields: {} }]) {
      expect(() => parseDocument(raw)).toThrow();
    }
    delete doc.fields['board/tags/filters'];
    expect(() => parseDocument(doc)).toThrow();
  });

  it('rejects invalid revisions, writers and unrecognized payloads without silently repairing them', () => {
    const doc = initialDocument({}, 'pc');
    const field = doc.fields['setting/language']!;
    const replace = (key: string, value: unknown) =>
      parseDocument({ ...doc, fields: { ...doc.fields, [key]: value } });
    for (const revision of [-1, 0, 1.5, '2', Number.MAX_SAFE_INTEGER]) {
      expect(() => replace('setting/language', { ...field, revision })).toThrow();
    }
    for (const invalid of [null, { ...field, device: '' }, { ...field, value: 'de' }, { ...field, extra: true }]) {
      expect(() => replace('setting/language', invalid)).toThrow();
    }
    for (const [key, value] of Object.entries({
      'setting/unknown': true, 'color/ok': '#fff', 'color/bad tag': null,
      'board/native/sorting': [], 'board/starred/sorting': [{ field: 'starred', direction: 'asc' }],
      'board/native/showHiddenTasks': 1, 'board/search/showHiddenTasks': 'false',
      'board/lists/filters': { operator: 'and', children: [{ field: 'search', operator: 'contains', value: 'q' }] },
      hidden: ['unexpected'],
    })) {
      expect(() => replace(key, { ...field, value })).toThrow();
    }
  });
});

describe('field-level synchronization', () => {
  it('merges visibility independently from board rules and preserves explicit resets', () => {
    const original = initialDocument({}, 'old');
    const changed = edit(original, 'a', boards.search, { showHiddenTasks: false });
    const other = edit(edit(original, 'b', boards.search, { filters, sorting }), 'b', boards.starred, { showHiddenTasks: true });
    const merged = roundTrip(mergeDocuments(other, changed, original));
    expect(preferences(merged)[boards.search]).toMatchObject({ showHiddenTasks: false, filters, sorting });
    expect(preferences(merged)[boards.starred]).toMatchObject({ showHiddenTasks: true });
    expect(preferences(merged)[boards.tags]).toMatchObject({ showHiddenTasks: false });
    const reset = edit(merged, 'b', boards.search, { filters, sorting, showHiddenTasks: true });
    const key = 'board/search/showHiddenTasks';
    expect(reset.fields[key]!.revision).toBeGreaterThan(changed.fields[key]!.revision);
    expect(preferences(roundTrip(mergeDocuments(reset, changed)))[boards.search])
      .toMatchObject({ showHiddenTasks: true, filters, sorting });
  });

  it('advances only changed settings and merges independent actions on the same tab', () => {
    const doc = initialDocument({}, 'origin');
    const left = edit(doc, 'a', settings, { language: 'ru', tabActions: { lists: { showQuickDelete: false } } });
    const right = edit(doc, 'b', settings, { showListBadge: false, tabActions: { lists: { showColumnActions: false } } });
    const merged = mergeDocuments(left, right);
    expect(preferences(roundTrip(merged))[settings]).toMatchObject({
      language: 'ru', showListBadge: false,
      tabActions: { lists: { showQuickDelete: false, showColumnActions: false } },
    });
    expect(merged.fields['setting/language']).toEqual({ value: 'ru', device: 'a', revision: 2 });
    expect(merged.fields['setting/showListBadgeIcon']).toEqual(doc.fields['setting/showListBadgeIcon']);
    expect(edit(merged, 'b', settings, preferences(merged)[settings])).toBe(merged);
    const stale = edit(right, 'a', settings, preferences(left)[settings], DEFAULT_SETTINGS);
    expect(stale.fields['setting/language']?.revision).toBe(3);
    expect(preferences(stale)).toEqual(preferences(merged));
    expect(preferences(doc)[settings]).toEqual(DEFAULT_SETTINGS);
  });

  it('merges filters and sorting on one board separately and keeps sort priority intact', () => {
    const doc = initialDocument({}, 'origin');
    const left = edit(doc, 'a', boards.tags, { filters, hideEmpty: false });
    const right = edit(doc, 'b', boards.tags, { sorting, groupBySort: true });
    const merged = mergeDocuments(left, right);
    expect(preferences(roundTrip(merged))[boards.tags]).toEqual({
      filters, hideEmpty: false, sorting, groupBySort: true, showHiddenTasks: false,
    });
    expect(preferences(merged)[boards.lists]).toEqual(defaultBoardSettings());
    const stale = edit(left, 'b', boards.tags, { sorting, groupBySort: true }, defaultBoardSettings());
    expect(preferences(stale)).toEqual(preferences(merged));
    expect(sameDocument(merged, mergeDocuments(right, left, doc, right))).toBe(true);
  });

  it('resolves concurrent edits by revision then installation ID, including case-sensitive tag names', () => {
    const doc = initialDocument({}, 'origin');
    const left = edit(doc, 'a', metadata, [color('work', '#aaaaaa'), color('Work', '#101010')]);
    const right = edit(doc, 'b', metadata, [color('work', '#bbbbbb'), color('Дом', '#202020')]);
    const merged = mergeDocuments(left, right);
    expect(sameDocument(merged, mergeDocuments(right, left))).toBe(true);
    expect(preferences(roundTrip(merged))[metadata]).toEqual(expect.arrayContaining([
      color('work', '#bbbbbb'), color('Work', '#101010'), color('Дом', '#202020'),
    ]));
    const newer = edit(left, 'a', metadata, [color('work', '#cccccc'), color('Work', '#101010')]);
    expect(mergeDocuments(right, newer).fields['color/work']).toEqual({ value: '#cccccc', revision: 3, device: 'a' });
  });

  it('converges when two snapshots from one installation carry the same revision', () => {
    const origin = initialDocument({}, 'pc');
    const a = edit(origin, 'pc', metadata, [color('work', '#111111')]);
    const b = edit(origin, 'pc', metadata, [color('work', '#abcdef')]);
    const merged = mergeDocuments(a, b);
    expect(sameDocument(merged, mergeDocuments(b, a))).toBe(true);
    expect(sameDocument(merged, mergeDocuments(a, b, merged))).toBe(true);
  });

  it('keeps deletion markers through reinstall and stale edits, and allows explicit recoloring', () => {
    const old = [color('work', '#112233'), color('Дом', '#445566')];
    const doc = initialDocument({ [metadata]: old, [order]: ['Дом', 'work'] }, 'origin');
    const removed = edit(edit(doc, 'a', metadata, undefined), 'a', order, undefined);
    const restored = mergeDocuments(doc, roundTrip(removed));
    expect(preferences(restored)[metadata]).toBeUndefined();
    expect(preferences(restored)[order]).toBeUndefined();
    expect(restored.fields['color/work']?.value).toBeNull();
    const stale = edit(restored, 'b', metadata, [...old, color('new', '#abcdef')], old);
    expect(preferences(roundTrip(stale))[metadata]).toEqual([color('new', '#abcdef')]);
    const recolored = edit(stale, 'b', metadata, [color('work', '#112233')]);
    expect(preferences(mergeDocuments(restored, recolored))[metadata]).toEqual([color('work', '#112233')]);
  });

  it('keeps hidden selections out of snapshots by default and prevents revival after disabling persistence', () => {
    const off = initialDocument({ [hidden]: ['private-tag'] }, 'x');
    expect(JSON.stringify(off)).not.toContain('private-tag');
    expect(edit(off, 'x', hidden, ['private-tag'])).toBe(off);
    const enabled = { persistHiddenTags: true };
    const doc = initialDocument({ [settings]: enabled, [hidden]: ['previous'] }, 'origin');
    const disabled = edit(doc, 'a', settings, DEFAULT_SETTINGS);
    const concurrent = edit(doc, 'b', hidden, ['private-tag']);
    const merged = roundTrip(mergeDocuments(concurrent, disabled));
    expect(JSON.stringify(merged)).not.toContain('private-tag');
    expect(preferences(merged)[hidden]).toBeUndefined();
    const again = edit(merged, 'a', settings, enabled);
    expect(preferences(mergeDocuments(concurrent, again))[hidden]).toBeUndefined();
    expect(sameDocument(mergeDocuments(again, concurrent), mergeDocuments(concurrent, again))).toBe(true);
  });

  it('keeps the startup tab visible after a concurrent tab visibility change', () => {
    const doc = initialDocument({}, 'origin');
    const startup = edit(doc, 'a', settings, { startupTab: 'tags' });
    const visibility = edit(doc, 'b', settings, { tabs: [{ id: 'tags', visible: false }] });
    const merged = mergeDocuments(startup, visibility);
    expect(preferences(roundTrip(merged))[settings]).toMatchObject({ startupTab: 'all' });
    expect(sameDocument(merged, mergeDocuments(visibility, startup))).toBe(true);
  });
});
