import { afterEach, describe, expect, it, vi } from 'vitest';
import { simulateUserClick } from '../integration/DomBridge';
import { Navigation } from '../integration/Navigation';
import { DEFAULT_SETTINGS } from '../settings/settingsSchema';

vi.mock('../integration/DomBridge', () => ({ simulateUserClick: vi.fn() }));

describe('custom tab visibility', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the lists board open when other tabs are hidden and exits it when disabled', () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const onChange = vi.fn();
    const nav = new Navigation(onChange);
    nav.setActiveTab('lists');
    const listsOnly = { ...DEFAULT_SETTINGS, showSearchTab: false, showTagsTab: false };
    nav.setVisibilitySettings(listsOnly);
    expect(nav.getActiveTab()).toBe('lists');
    nav.setVisibilitySettings({ ...listsOnly, showListsTab: false });
    expect(nav.getActiveTab()).toBeNull();
    expect(onChange.mock.calls).toEqual([['lists'], [null]]);
  });
});

describe('custom tab entry through All Tasks', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function setup() {
    vi.useFakeTimers();
    const observers = new Set<() => void>();
    vi.stubGlobal('MutationObserver', class {
      constructor(private readonly check: () => void) {}
      observe() { observers.add(this.check); }
      disconnect() { observers.delete(this.check); }
    });
    const state = { current: false, selected: true, mounted: false, loading: true };
    const button = { matches: () => state.current };
    const sidebar = {
      isConnected: true,
      closest: () => null,
      getBoundingClientRect: () => ({ width: 200, height: 500 }),
      querySelector: (selector: string) => selector.includes('zTETae') ? button : null,
      querySelectorAll: () => [],
    };
    const board = {
      closest: () => null,
      checkVisibility: () => true,
      querySelectorAll: () => state.selected ? [{
        querySelector: (selector: string) => selector.includes('rymPhb') && !state.loading ? null : {},
      }] : [],
    };
    const classList = { add: vi.fn(), remove: vi.fn() };
    const doc = {
      documentElement: { classList },
      createTreeWalker: () => ({ nextNode: () => null }),
      querySelectorAll: vi.fn((_selector: string): unknown[] => []),
    };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
    vi.stubGlobal('window', {
      getComputedStyle: () => ({}), setTimeout, clearTimeout,
      requestAnimationFrame: () => 1, cancelAnimationFrame: vi.fn(),
    });
    const changed = vi.fn();
    const failed = vi.fn();
    const nav = new Navigation(changed, undefined, undefined, undefined, undefined, failed);
    vi.spyOn(nav, 'getSidebarListVisibility').mockImplementation(() => [
      { domListId: 'work', title: 'Office', visible: state.selected },
    ]);
    nav.start();
    // Model the native sidebar appearing after startup. Advance only the transition observer.
    const initial = new Set(observers);
    doc.querySelectorAll.mockImplementation(selector => {
      if (selector.startsWith('nav,')) return [sidebar];
      if (selector.includes('.Hm4iQb') && state.mounted) return [board];
      return [];
    });
    const update = () => { for (const check of observers) if (!initial.has(check)) check(); };
    return { nav, state, changed, failed, classList, update };
  }

  it('leaves Starred alone at startup and opens the latest request only after the rows arrive', () => {
    const { nav, state, changed, update, classList } = setup();
    expect(simulateUserClick).not.toHaveBeenCalled();
    nav.setActiveTab('search');
    state.current = true;
    update();
    nav.setActiveTab('lists');
    state.mounted = true;
    update();
    expect(simulateUserClick).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    state.loading = false;
    update();
    expect(changed.mock.calls).toEqual([['lists']]);
    expect(classList.remove).toHaveBeenCalledWith('gtt-opening-custom');
    expect(vi.getTimerCount()).toBe(0);
    nav.setActiveTab('tags');
    expect(nav.getActiveTab()).toBe('tags');
    expect(simulateUserClick).toHaveBeenCalledTimes(1);
  });

  it('opens directly from All Tasks without clicking or waiting for a new DOM mutation', () => {
    const { nav, state } = setup();
    state.current = true;
    nav.setActiveTab('search');
    expect(nav.getActiveTab()).toBe('search');
    expect(simulateUserClick).not.toHaveBeenCalled();
  });

  it('accepts an empty board when all lists are unchecked, after Google confirms the switch', () => {
    const { nav, state, update } = setup();
    state.selected = false;
    state.mounted = true;
    nav.setActiveTab('tags');
    update();
    expect(nav.getActiveTab()).toBeNull();
    state.current = true;
    update();
    expect(nav.getActiveTab()).toBe('tags');
  });

  it.each(['native', 'disabled', 'stop', 'timeout'])('cleans up a pending switch on %s', reason => {
    const { nav, state, changed, failed, classList, update } = setup();
    nav.setActiveTab('lists');
    if (reason === 'native') nav.setActiveTab(null);
    if (reason === 'disabled') nav.setVisibilitySettings({ ...DEFAULT_SETTINGS, showListsTab: false });
    if (reason === 'stop') nav.stop();
    vi.advanceTimersByTime(6000);
    state.current = state.mounted = true;
    state.loading = false;
    update();
    expect(classList.remove).toHaveBeenCalledWith('gtt-opening-custom');
    expect(changed).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0);
  });
});
