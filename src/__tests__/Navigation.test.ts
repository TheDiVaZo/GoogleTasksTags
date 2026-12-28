import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAllTasksBoardReady } from '../integration/NativeBoard';
import { Navigation } from '../integration/Navigation';
import { TabController } from '../integration/TabController';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { DEFAULT_TABS, type NativeTabId, type StartupTab, type TabId, type TabPreference } from '../settings/tabs';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function except(...hidden: TabId[]) {
  return DEFAULT_TABS.map(({ id }) => ({ id, visible: !hidden.includes(id) }));
}

function setup(
  native: NativeTabId | null,
  startup: StartupTab = 'google',
  last: TabId | null = null,
  replaceStarredBoard = false,
  tabs: readonly TabPreference[] = DEFAULT_TABS,
) {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  const state = { native, ready: false };
  const host = {
    current: () => state.native,
    activate: vi.fn(() => true),
    ready: () => state.ready,
    highlight: vi.fn(), show: vi.fn(), remember: vi.fn(), failed: vi.fn(),
  };
  const nav = new TabController(host);
  nav.configure(tabs, startup, replaceStarredBoard);
  nav.start(last);
  return { host, state, nav };
}

describe('sidebar updates', () => {
  it('ignores task editor mutations and input changes but preserves mixed body updates', () => {
    class NodeStub {
      constructor(readonly editor: boolean) {}
      matches(selector: string) { return this.editor && selector === '.gtt-editor'; }
      closest(selector: string) { return this.matches(selector) ? this : null; }
    }
    let notify!: (records: object[]) => void;
    vi.stubGlobal('MutationObserver', class {
      constructor(callback: typeof notify) { notify = callback; }
      observe() {}
    });
    vi.stubGlobal('Element', NodeStub);
    const frame = vi.fn(() => 1);
    const listen = vi.fn();
    vi.stubGlobal('window', { addEventListener: vi.fn(), requestAnimationFrame: frame });
    vi.stubGlobal('document', { body: new NodeStub(false), addEventListener: listen, querySelectorAll: () => [] });
    const navigation = new Navigation(new ThemeAdapter(), {
      onTabChange: vi.fn(), onListVisibilityChange: vi.fn(), onWorkspaceCheck: vi.fn(),
      onTagToggle: vi.fn(), onTagAction: vi.fn(), onTagMove: vi.fn(), onError: vi.fn(), onReorder: vi.fn(), onRemember: vi.fn(),
    });
    navigation.start(null);
    const dialog = new NodeStub(true);
    const open = { type: 'childList', target: document.body, addedNodes: [dialog], removedNodes: [] };
    notify([open, { type: 'attributes', target: dialog, attributeName: 'style' }]);
    notify([{ ...open, addedNodes: [], removedNodes: [dialog] }]);
    const change = listen.mock.calls.find(([type]) => type === 'change')![1];
    change({ target: dialog });
    expect(frame).not.toHaveBeenCalled();

    notify([{ ...open, removedNodes: [new NodeStub(false)] }]);
    expect(frame).toHaveBeenCalledOnce();
  });
});

describe('sidebar tab selection', () => {
  it('preserves the initial Google tab and never highlights the intermediate All Tasks tab', () => {
    const { nav, host, state } = setup('starred');
    expect(host.activate).not.toHaveBeenCalled();
    expect(nav.selected).toBe('starred');
    nav.select('search');
    expect(host.highlight).toHaveBeenLastCalledWith('search', true);
    nav.sync();
    state.native = 'all';
    nav.sync();
    nav.select('lists');
    expect(host.show).not.toHaveBeenCalled();
    state.ready = true;
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['all']]);
    expect(host.show.mock.calls).toEqual([['lists']]);
    expect(host.highlight.mock.calls).toEqual([
      ['starred', false], ['search', true], ['lists', true], ['lists', false],
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(host.remember).not.toHaveBeenCalled();
  });

  it('opens directly on All Tasks and keeps the workspace until Google confirms Starred', () => {
    const { nav, host, state } = setup('all');
    nav.select('lists');
    nav.select('tags');
    expect(nav.customTab).toBe('tags');
    expect(host.activate).not.toHaveBeenCalled();
    nav.select('starred');
    expect(nav.selected).toBe('starred');
    expect(nav.customTab).toBe('tags');
    state.native = 'starred';
    nav.sync();
    expect(host.show.mock.calls).toEqual([['lists'], ['tags'], [null]]);
    expect(host.activate.mock.calls).toEqual([['starred']]);
  });

  it('serializes opposite Google clicks when the user changes their mind mid-transition', () => {
    const { nav, host, state } = setup('starred');
    nav.select('search');
    nav.select('starred');
    expect(host.activate.mock.calls).toEqual([['all']]);
    state.native = 'all';
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['all'], ['starred']]);
    state.native = 'starred';
    nav.sync();
    expect(nav.selected).toBe('starred');
    expect(host.show).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for fresh rows when a custom tab interrupts a pending switch to Starred', () => {
    const { nav, host, state } = setup('all');
    nav.select('lists');
    nav.select('starred');
    nav.select('tags');
    state.native = 'starred';
    nav.sync();
    state.native = 'all';
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['starred'], ['all']]);
    expect(nav.customTab).toBe('lists');
    expect(host.highlight).toHaveBeenLastCalledWith('tags', true);
    state.ready = true;
    nav.sync();
    expect(host.show.mock.calls).toEqual([['lists'], ['tags']]);
  });

  it('restores the last workspace only when the lists have loaded', () => {
    const { nav, host, state } = setup('all', 'last', 'tags');
    expect(nav.selected).toBe('tags');
    expect(host.remember).not.toHaveBeenCalled();
    state.ready = true;
    nav.sync();
    expect(nav.customTab).toBe('tags');
    expect(host.remember.mock.calls).toEqual([['tags']]);
    state.native = 'starred';
    nav.sync();
    expect(nav.customTab).toBeNull();
    expect(nav.selected).toBe('starred');
    expect(host.remember).toHaveBeenLastCalledWith('starred');
  });

  it('keeps other tabs active and picks the first visible tab when hiding the selected one', () => {
    const { nav, host } = setup('all');
    nav.select('lists');
    nav.configure(except('all', 'starred'), 'last', false);
    expect(nav.customTab).toBe('lists');
    nav.configure(except('all', 'starred', 'lists'), 'last', false);
    nav.select('lists');
    expect(nav.customTab).toBe('search');
    nav.showNativeWorkspace();
    nav.sync();
    expect(nav.customTab).toBeNull();
    expect(host.remember.mock.calls).toEqual([['lists'], ['search']]);
    expect(host.activate).not.toHaveBeenCalled();
  });

  it('cancels a pending custom tab when it is hidden', () => {
    const { nav, host, state } = setup('starred', 'tags');
    nav.configure(except('tags'), 'all', false);
    state.native = 'all';
    nav.sync();
    expect(nav.selected).toBe('all');
    expect(host.show).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stop', 'timeout'])('cleans up pending transitions on %s', reason => {
    const { nav, host } = setup('starred');
    nav.select('search');
    if (reason === 'stop') nav.stop();
    vi.advanceTimersByTime(6000);
    expect(host.highlight).toHaveBeenLastCalledWith(reason === 'stop' ? null : 'starred', false);
    expect(host.failed).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0);
    expect(host.show).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('custom Starred board', () => {
  it.each(['google', 'last', 'starred'] as const)('restores Starred on startup with %s', startup => {
    const { nav, host, state } = setup(startup === 'google' ? 'starred' : 'all', startup, 'starred', true);
    expect(nav.selected).toBe('starred');
    expect(nav.customTab).toBeNull();
    nav.sync();
    state.native = 'all';
    nav.sync();
    expect(host.show).not.toHaveBeenCalled();
    expect(host.remember).not.toHaveBeenCalled();
    state.ready = true;
    nav.sync();
    expect(nav.customTab).toBe('starred');
    expect(host.activate.mock.calls).toEqual(startup === 'google' ? [['all']] : []);
    expect(host.show.mock.calls).toEqual([['starred']]);
    expect(host.highlight.mock.calls).toEqual([['starred', true], ['starred', false]]);
    expect(host.remember.mock.calls).toEqual(startup === 'last' ? [['starred']] : []);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for Google to announce the initial native tab', () => {
    const { nav, host, state } = setup(null, 'google', null, true);
    expect(host.activate).not.toHaveBeenCalled();
    state.native = 'starred';
    nav.sync();
    expect(nav.selected).toBe('starred');
    expect(host.activate.mock.calls).toEqual([['all']]);
  });

  it('switches directly between custom tabs and keeps the previous board through history navigation', () => {
    const { nav, host, state } = setup('all', 'google', null, true);
    nav.select('starred');
    nav.select('lists');
    expect(host.activate).not.toHaveBeenCalled();
    state.native = 'starred';
    nav.sync();
    nav.sync();
    expect(nav.customTab).toBe('lists');
    expect(host.highlight).toHaveBeenLastCalledWith('starred', true);
    state.native = 'all';
    nav.sync();
    expect(nav.customTab).toBe('lists');
    state.ready = true;
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['all']]);
    expect(host.show.mock.calls).toEqual([['starred'], ['lists'], ['starred']]);
  });

  it('changes the active Starred implementation only once the destination is ready', () => {
    const { nav, host, state } = setup('all', 'google', null, true);
    nav.select('starred');
    nav.configure(DEFAULT_TABS, 'google', false);
    expect(nav.customTab).toBe('starred');
    state.native = 'starred';
    nav.sync();
    expect(nav.customTab).toBeNull();
    nav.configure(DEFAULT_TABS, 'google', true);
    state.native = 'all';
    nav.sync();
    expect(nav.customTab).toBeNull();
    state.ready = true;
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['starred'], ['all']]);
    expect(host.show.mock.calls).toEqual([['starred'], [null], ['starred']]);
    expect(nav.selected).toBe('starred');
  });

  it('covers All Tasks when disabling replacement during startup', () => {
    const { nav, host, state } = setup('starred', 'google', null, true);
    nav.configure(DEFAULT_TABS, 'google', false);
    expect(host.activate.mock.calls).toEqual([['all']]);
    state.native = 'all';
    nav.sync();
    nav.select('starred');
    expect(host.highlight).toHaveBeenLastCalledWith('starred', true);
    expect(host.activate.mock.calls).toEqual([['all'], ['starred']]);
    state.native = 'starred';
    nav.sync();
    expect(host.highlight).toHaveBeenLastCalledWith('starred', false);
    expect(host.show).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('serializes an in-flight native click with enabling replacement and a later user selection', () => {
    const { nav, host, state } = setup('all');
    nav.select('tags');
    nav.select('starred');
    nav.configure(DEFAULT_TABS, 'google', true);
    expect(nav.customTab).toBe('tags');
    state.native = 'starred';
    nav.sync();
    nav.select('search');
    state.native = 'all';
    nav.sync();
    expect(nav.customTab).toBe('tags');
    state.ready = true;
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['starred'], ['all']]);
    expect(host.show.mock.calls).toEqual([['tags'], ['search']]);
  });

  it('uses a hidden All Tasks in the background and skips hidden Starred even on history changes', () => {
    const { nav, host, state } = setup('all', 'google', null, true, except('all'));
    state.ready = true;
    nav.sync();
    expect(nav.customTab).toBe('starred');
    nav.configure(except('all', 'starred'), 'google', true);
    nav.select('starred');
    expect(nav.customTab).toBe('search');
    state.native = 'starred';
    nav.sync();
    state.native = 'all';
    nav.sync();
    expect(nav.selected).toBe('search');
    expect(host.activate.mock.calls).toEqual([['all']]);
    expect(host.show.mock.calls).toEqual([['starred'], ['search']]);
  });

  it('honors visibility before mode changes when hiding a pending Starred tab', () => {
    const { nav, host, state } = setup('starred', 'google', null, true);
    nav.configure(except('all', 'starred'), 'last', false);
    state.native = 'all';
    nav.sync();
    expect(nav.selected).toBe('search');
    expect(host.show).not.toHaveBeenCalled();
    state.ready = true;
    nav.sync();
    expect(host.activate.mock.calls).toEqual([['all']]);
    expect(host.show.mock.calls).toEqual([['search']]);
    expect(host.remember.mock.calls).toEqual([['search']]);
  });

  it('does not mistake native Starred for the requested workspace on timeout', () => {
    const { nav, host } = setup('starred', 'google', null, true);
    vi.advanceTimersByTime(6000);
    nav.sync();
    expect(nav.customTab).toBeNull();
    expect(host.show).not.toHaveBeenCalled();
    expect(host.highlight).toHaveBeenLastCalledWith('starred', false);
    expect(host.failed.mock.calls).toEqual([['all']]);
    expect(host.activate.mock.calls).toEqual([['all']]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('All Tasks readiness', () => {
  it('accepts zero selected lists only after a visible scroller has mounted', () => {
    const board = { closest: () => null, checkVisibility: () => true, querySelectorAll: () => [] };
    const boards = [{ ...board, checkVisibility: () => false }];
    vi.stubGlobal('document', { querySelectorAll: () => boards });
    expect(isAllTasksBoardReady(0)).toBe(false);
    boards.push(board);
    expect(isAllTasksBoardReady(0)).toBe(true);
    expect(isAllTasksBoardReady(undefined)).toBe(false);
  });

  it('waits for every selected column, its task container and the end of loading', () => {
    const loaded = { querySelector: (selector: string) => selector.includes('rymPhb') ? null : {} };
    const columns = [loaded];
    const board = { closest: () => null, checkVisibility: () => true, querySelectorAll: () => columns };
    vi.stubGlobal('document', { querySelectorAll: () => [board] });
    expect(isAllTasksBoardReady(2)).toBe(false);
    columns.push({ querySelector: () => null });
    expect(isAllTasksBoardReady(2)).toBe(false);
    columns[1] = { querySelector: () => ({}) };
    expect(isAllTasksBoardReady(2)).toBe(false);
    columns[1] = loaded;
    expect(isAllTasksBoardReady(2)).toBe(true);
  });
});
