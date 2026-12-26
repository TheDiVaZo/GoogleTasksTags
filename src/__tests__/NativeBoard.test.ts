import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { NativeBoard } from '../integration/NativeBoard';
import type { NativeRow } from '../integration/NativeBoardTasks';

const hidden = 'data-gtt-board-hidden';

function element() {
  const attrs = new Set<string>();
  return {
    dataset: {},
    hasAttribute: (key: string) => attrs.has(key),
    toggleAttribute: (key: string, force: boolean) => force ? attrs.add(key) : attrs.delete(key),
    removeAttribute: (key: string) => attrs.delete(key),
    matches: () => false,
    querySelector: () => null,
    closest: () => null,
  } as unknown as HTMLElement;
}

function row(title: string, completed = false): NativeRow {
  return { element: element(), id: title, title, notes: '', tags: [], completed, hidden: false, editing: false };
}

function fixture() {
  const settings = defaultBoardSettings();
  const column = element();
  const section = element();
  const headers: HTMLElement[] = [];
  const state = { loading: '', query: '' };
  column.dataset.taskListId = 'a';
  Object.assign(column, {
    querySelector(selector: string) {
      if (selector === '[jsname="wRRJxb"]') return section;
      if (selector.includes(`[jsname="${state.loading}"]`) && selector.includes('[jsname="rymPhb"]')) {
        return element();
      }
      return null;
    },
    querySelectorAll: (selector: string) => selector.includes('[data-type="1"]') ? headers : [],
  });
  const board = new NativeBoard({
    id: 'native',
    getSettings: () => settings, getQuery: () => state.query, getTags: () => [], getLists: () => [],
    onQueryChange: vi.fn(), onApply: vi.fn(),
  });
  const sync = (rows: NativeRow[] = [], excluded = false) =>
    board.sync([column], new Map([[column, rows]]), new Set(excluded ? ['a'] : []));
  return { settings, state, column, section, headers, board, sync };
}

describe('native board filters', () => {
  beforeEach(() => { vi.stubGlobal('CSS', {}); });
  afterEach(() => vi.unstubAllGlobals());

  it('waits for active and requested completed lists to load before hiding empty columns', () => {
    const { settings, state, column, section, sync } = fixture();
    settings.filters.children.push({ field: 'status', operator: 'completed' });
    state.loading = 'dITKB';
    sync();
    expect(column.hasAttribute(hidden)).toBe(false);
    state.loading = 'kjS44';
    sync();
    expect(column.hasAttribute(hidden)).toBe(false);
    sync([], true);
    expect(column.hasAttribute(hidden)).toBe(true);
    state.loading = '';
    sync();
    expect(column.hasAttribute(hidden)).toBe(true);
    sync([row('Completed', true)]);
    expect(column.hasAttribute(hidden)).toBe(false);
    expect(section.hasAttribute(hidden)).toBe(false);
  });

  it('hides empty date groups up to the next heading and restores them after the search', () => {
    const { state, column, headers, board, sync } = fixture();
    const first = row('Zulu');
    const second = row('Alpha');
    const today = Object.assign(element(), { nextElementSibling: first.element });
    const later = Object.assign(element(), {
      nextElementSibling: second.element,
      matches: (selector: string) => selector.includes('[data-type="1"]'),
    });
    Object.assign(first.element, { nextElementSibling: later });
    headers.push(today, later);
    state.query = 'alpha';
    sync([first, second]);
    expect(first.element.hasAttribute(hidden)).toBe(true);
    expect(today.hasAttribute(hidden)).toBe(true);
    expect(later.hasAttribute(hidden)).toBe(false);
    expect(board.counts.get(column)).toBe(1);
    state.query = '';
    sync([first, second]);
    expect(today.hasAttribute(hidden)).toBe(false);
    expect(board.counts.get(column)).toBe(2);
  });

  it.each([false, true])('keeps search and list exclusions with showHiddenTasks=%s', showHiddenTasks => {
    const { state, settings, column, sync, board } = fixture();
    const task = row('Work');
    state.query = 'home';
    settings.showHiddenTasks = showHiddenTasks;
    settings.hideEmpty = false;
    sync([task]);
    expect(task.element.hasAttribute(hidden)).toBe(true);
    expect(column.hasAttribute(hidden)).toBe(false);
    sync([task], true);
    expect(column.hasAttribute(hidden)).toBe(true);
    board.stop();
    expect(task.element.hasAttribute(hidden)).toBe(false);
    expect(column.hasAttribute(hidden)).toBe(false);
  });
});
