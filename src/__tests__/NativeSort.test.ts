import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { NativeBoard } from '../integration/NativeBoard';
import type { NativeRow } from '../integration/NativeBoardTasks';
import { GROUP_HEADER, isManualOrder } from '../integration/NativeSort';

const keyboard = 'data-enable-task-keyboard-reorder';
const drag = 'data-reorderable';
const hidden = 'data-gtt-board-hidden';
const sorted = 'data-gtt-board-sorted';
const combined = 'data-gtt-board-combined';
const rank = '--gtt-rank';

function element(parentElement?: HTMLElement) {
  const attrs = new Map<string, string>();
  const style = new Map<string, string>();
  return {
    parentElement, dataset: {},
    getAttribute: (key: string) => attrs.get(key) ?? null,
    setAttribute: (key: string, value: string) => attrs.set(key, value),
    hasAttribute: (key: string) => attrs.has(key),
    toggleAttribute: (key: string, force: boolean) => force ? attrs.set(key, '') : attrs.delete(key),
    removeAttribute: (key: string) => attrs.delete(key),
    matches: () => false,
    querySelector: () => null, closest: () => null,
    style: {
      getPropertyValue: (key: string) => style.get(key) ?? '',
      setProperty: (key: string, value: string) => style.set(key, value),
      removeProperty: (key: string) => style.delete(key),
    },
  } as unknown as HTMLElement;
}

function fixture(id: string, mode?: string) {
  const column = element();
  const menu = element();
  const container = element(column);
  const section = element(container);
  const list = element(container);
  const headers: HTMLElement[] = [];
  column.dataset.taskListId = id;
  if (mode) column.dataset.sortOrder = mode;
  list.setAttribute(keyboard, 'true');
  Object.assign(column, {
    querySelector: (selector: string) => selector === '[jsname="wRRJxb"]' ? section : null,
    querySelectorAll(selector: string) {
      if (selector === GROUP_HEADER) return headers;
      if (selector === '[data-gtt-board-sorted], [data-gtt-board-combined]') {
        return [list, section, container].filter(el => el.hasAttribute(sorted) || el.hasAttribute(combined));
      }
      if (selector === '[data-active-list-sort-order]' && menu.dataset.activeListSortOrder !== undefined) return [menu];
      if (selector === '[' + keyboard + ']') return [list];
      return [];
    },
  });
  function row(title: string, completed = false): NativeRow {
    const el = element(completed ? section : list);
    el.setAttribute(drag, String(!completed));
    return { element: el, id: title, title, notes: '', tags: [], completed, hidden: false, editing: false };
  }
  const first = row('Zulu');
  const second = row('Alpha');
  const done = row('Bravo', true);
  return {
    column, menu, container, section, list, headers, first: first.element, second: second.element,
    rows: [first, second, done],
  };
}

describe('per-column native sort', () => {
  const records: Partial<MutationRecord>[] = [];
  let query = '';
  let board: NativeBoard;

  beforeEach(() => {
    vi.stubGlobal('CSS', {});
    vi.stubGlobal('MutationObserver', class {
      observe() {}
      disconnect() {}
      takeRecords() { return records.splice(0); }
    });
    query = '';
    const settings = defaultBoardSettings();
    settings.sorting = [{ field: 'title', direction: 'asc' }];
    settings.filters = { operator: 'or', children: [
      { field: 'status', operator: 'needsAction' }, { field: 'status', operator: 'completed' },
    ] };
    board = new NativeBoard({
      getSettings: () => settings, getQuery: () => query, getTags: () => [], getLists: () => [],
      onQueryChange: vi.fn(), onApply: vi.fn(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('requires an explicit, consistent manual mode', () => {
    const { column, menu } = fixture('a');
    expect(isManualOrder(column)).toBe(false);
    menu.dataset.activeListSortOrder = '1';
    expect(isManualOrder(column)).toBe(true);
    for (const mode of ['2', '4', '5', '6', 'unknown', '']) {
      column.dataset.sortOrder = mode;
      expect(isManualOrder(column)).toBe(false);
    }
    column.dataset.sortOrder = '1';
    menu.dataset.activeListSortOrder = '2';
    expect(isManualOrder(column)).toBe(false);
  });

  it('waits for active and requested completed lists to load before hiding empty columns', () => {
    const { column, list, rows } = fixture('a', '2');
    const lookup = column.querySelector;
    let loading = 'dITKB';
    Object.assign(column, {
      querySelector: (selector: string) =>
        selector.includes(`[jsname="${loading}"]`) && selector.includes('[jsname="rymPhb"]')
          ? list : lookup(selector),
    });
    const sync = () => board.sync([column], new Map(), new Set());
    sync();
    expect(column.hasAttribute(hidden)).toBe(false);
    loading = 'kjS44';
    sync();
    expect(column.hasAttribute(hidden)).toBe(false);
    board.sync([column], new Map(), new Set(['a']));
    expect(column.hasAttribute(hidden)).toBe(true);
    loading = '';
    sync();
    expect(column.hasAttribute(hidden)).toBe(true);
    board.sync([column], new Map([[column, rows]]), new Set());
    expect(column.hasAttribute(hidden)).toBe(false);
  });

  it('hands order back to Google on the same nodes and keeps filtering date groups independently', () => {
    const a = fixture('a', '1');
    const b = fixture('b', '1');
    const sync = () => board.sync([a.column, b.column], new Map([[a.column, a.rows], [b.column, b.rows]]), new Set());
    sync();
    expect(a.list.hasAttribute(sorted)).toBe(true);
    expect(a.section.hasAttribute(sorted)).toBe(true);
    expect(a.container.hasAttribute(combined)).toBe(true);
    expect(a.first.style.getPropertyValue(rank)).toBe('3');
    expect(a.first.getAttribute(drag)).toBe('false');
    expect(a.list.getAttribute(keyboard)).toBe('false');

    a.column.dataset.sortOrder = '2';
    const today = Object.assign(element(a.list), { nextElementSibling: a.first });
    const later = Object.assign(element(a.list), {
      nextElementSibling: a.second,
      matches: (selector: string) => selector === GROUP_HEADER,
    });
    Object.assign(a.first, { nextElementSibling: later });
    a.headers.push(today, later);
    sync();
    expect(a.list.hasAttribute(sorted)).toBe(false);
    expect(a.section.hasAttribute(sorted)).toBe(false);
    expect(a.container.hasAttribute(combined)).toBe(false);
    expect(a.first.style.getPropertyValue(rank)).toBe('');
    expect(a.first.getAttribute(drag)).toBe('true');
    expect(a.list.getAttribute(keyboard)).toBe('true');
    expect(board.counts.get(a.column)).toBe(3);
    expect(b.list.hasAttribute(sorted)).toBe(true);
    expect(b.first.style.getPropertyValue(rank)).toBe('3');

    query = 'alpha';
    sync();
    expect(a.first.hasAttribute(hidden)).toBe(true);
    expect(today.hasAttribute(hidden)).toBe(true);
    expect(later.hasAttribute(hidden)).toBe(false);
    expect(board.counts.get(a.column)).toBe(1);
    query = '';
    a.column.dataset.sortOrder = '1';
    sync();
    expect(today.hasAttribute(hidden)).toBe(false);
    expect(a.list.hasAttribute(sorted)).toBe(false); // Google hasn't removed the group headings yet.
    a.headers.length = 0;
    sync();
    expect(a.list.hasAttribute(sorted)).toBe(true);
    expect(a.first.style.getPropertyValue(rank)).toBe('3');
  });

  it('does not re-enable flags Google disabled or rewrote on a reused node', () => {
    const a = fixture('a', '1');
    a.first.setAttribute(drag, 'false');
    const sync = () => board.sync([a.column], new Map([[a.column, a.rows]]), new Set());
    sync();
    a.second.setAttribute(drag, 'false');
    records.push({ target: a.second, attributeName: drag, oldValue: 'false' });
    a.column.dataset.sortOrder = '4';
    sync();
    expect(a.first.getAttribute(drag)).toBe('false');
    expect(a.second.getAttribute(drag)).toBe('false');
    expect(a.list.getAttribute(keyboard)).toBe('true');
  });

  it('releases removed lists without changing flags on recycled rows', () => {
    const a = fixture('a', '1');
    board.sync([a.column], new Map([[a.column, a.rows]]), new Set());
    a.first.setAttribute('data-task-id', 'different');
    records.push({ target: a.first, attributeName: 'data-task-id', oldValue: 'original' });
    board.sync([], new Map(), new Set());
    expect(a.first.getAttribute(drag)).toBe('false');
    expect(a.second.getAttribute(drag)).toBe('true');
    expect(a.list.getAttribute(keyboard)).toBe('true');
    expect(a.list.hasAttribute(sorted)).toBe(false);
    expect(a.container.hasAttribute(combined)).toBe(false);
    expect(a.second.style.getPropertyValue(rank)).toBe('');
  });
});
