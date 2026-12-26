import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { NativeBoard } from '../integration/NativeBoard';
import type { NativeRow } from '../integration/NativeBoardTasks';

const hidden = 'data-gtt-board-hidden';
const revealed = 'data-gtt-board-revealed';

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
  const state = { loading: '', query: '', more: false };
  column.dataset.taskListId = 'a';
  Object.assign(section, {
    querySelector: (selector: string) => state.more && selector.includes('[data-type="5"]') ? element() : null,
  });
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

  it('marks a revealed task and its children without muting ordinary tasks or active editors', () => {
    const { board, settings, column, sync } = fixture();
    settings.showHiddenTasks = true;
    const parent = row('Parent');
    parent.revealed = true;
    const child = row('Child', true);
    child.parentId = parent.id;
    const ordinary = row('Ordinary');
    sync([parent, child, ordinary]);
    expect(parent.element.hasAttribute(revealed)).toBe(true);
    expect(child.element.hasAttribute(revealed)).toBe(true);
    expect(ordinary.element.hasAttribute(revealed)).toBe(false);
    expect(column.hasAttribute(revealed)).toBe(false);
    expect(board.counts.get(column)).toBe(2);
    child.editing = true;
    sync([parent, child]);
    expect(child.element.hasAttribute(revealed)).toBe(false);
    expect(column.hasAttribute(revealed)).toBe(true);
    board.stop();
    expect(parent.element.hasAttribute(revealed)).toBe(false);
    expect(column.hasAttribute(revealed)).toBe(false);
  });

  it('marks a column only when its matching revealed rows keep it on the board', () => {
    const { settings, state, column, sync } = fixture();
    settings.showHiddenTasks = true;
    const task = row('Report');
    task.revealed = true;
    const other = row('Other');
    state.query = 'report';
    sync([task, other]);
    expect(column.hasAttribute(revealed)).toBe(true);
    expect(other.element.hasAttribute(hidden)).toBe(true);
    settings.hideEmpty = false;
    sync([task, other]);
    expect(column.hasAttribute(revealed)).toBe(false);
    expect(task.element.hasAttribute(revealed)).toBe(true);
    settings.hideEmpty = true;
    state.more = true;
    sync([task, other]);
    expect(column.hasAttribute(revealed)).toBe(false);
    state.more = false;
    sync([task], true);
    expect(column.hasAttribute(hidden)).toBe(true);
    expect(column.hasAttribute(revealed)).toBe(false);
    task.revealed = false;
    sync([task]);
    expect(column.hasAttribute(revealed)).toBe(false);
    expect(task.element.hasAttribute(revealed)).toBe(false);
  });

  it('keeps the last task and its column visible after completion unless explicitly filtered out', () => {
    const { board, settings, column, section, sync } = fixture();
    const task = row('Report');
    sync([task]);
    expect(section.hasAttribute(hidden)).toBe(true);

    task.completed = true;
    sync([task]);
    expect(task.element.hasAttribute(hidden)).toBe(false);
    expect(section.hasAttribute(hidden)).toBe(false);
    expect(column.hasAttribute(hidden)).toBe(false);
    expect(board.counts.get(column)).toBe(1);

    settings.filters.children.push({ field: 'status', operator: 'needsAction' });
    sync([task]);
    expect(task.element.hasAttribute(hidden)).toBe(true);
    expect(section.hasAttribute(hidden)).toBe(true);
    expect(column.hasAttribute(hidden)).toBe(true);
    expect(board.counts.get(column)).toBe(0);
  });

  it('keeps native pagination available before rows load and when no loaded row matches the search', () => {
    const { state, settings, column, section, board, sync } = fixture();
    state.more = true;
    sync();
    expect(section.hasAttribute(hidden)).toBe(false);

    state.query = 'report';
    const task = row('Other', true);
    sync([task]);
    expect(task.element.hasAttribute(hidden)).toBe(true);
    expect(board.counts.get(column)).toBe(0);
    expect(section.hasAttribute(hidden)).toBe(false);
    expect(column.hasAttribute(hidden)).toBe(false);

    settings.filters.children.push({ field: 'status', operator: 'needsAction' });
    sync([task]);
    expect(section.hasAttribute(hidden)).toBe(true);
    expect(column.hasAttribute(hidden)).toBe(true);
  });

  it('waits for completed search results unless the filter excludes completed tasks', () => {
    const { state, settings, column, sync } = fixture();
    state.query = 'report';
    state.loading = 'kjS44';
    sync();
    expect(column.hasAttribute(hidden)).toBe(false);
    settings.filters.children.push({ field: 'status', operator: 'needsAction' });
    sync();
    expect(column.hasAttribute(hidden)).toBe(true);
  });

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
