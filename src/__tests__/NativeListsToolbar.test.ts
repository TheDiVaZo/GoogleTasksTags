import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { t } from '../i18n/i18n';
import { NativeTagRenderer } from '../integration/NativeTagRenderer';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import type { BoardToolbarOptions } from '../ui/BoardToolbar';

vi.mock('../ui/BoardToolbar', () => ({
  BoardToolbar: class {
    readonly root = { parentElement: null, dispose: vi.fn(), update: vi.fn() };
    constructor(options: BoardToolbarOptions) { Object.assign(this.root, { options }); }
    getElement() { return this.root; }
    isMountedIn(parent: object) { return this.root.parentElement === parent; }
    dispose() { this.root.dispose(); }
    update() { this.root.update(); }
  },
}));

function column(host: object, taskListId: string, visible = true) {
  return {
    dataset: { taskListId },
    closest: (selector: string) => (selector === '.ieAuaf' ? host : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    toggleAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    checkVisibility: () => visible,
  };
}

function toolbar(parentElement: object, scroller = false) {
  const status = { textContent: '' };
  const hint = { textContent: '', toggleAttribute: vi.fn() };
  const after = vi.fn((controls) => { controls.parentElement = bar; });
  const bar = {
    parentElement,
    status,
    after,
    dataset: { gttNativeListsToolbar: 'true' },
    classList: { toggle: vi.fn(), remove: vi.fn() },
    matches: (selector: string) => scroller && selector.includes('.Hm4iQb'),
    querySelector(selector: string) {
      if (selector.includes('gtt-tags-toolbar-status')) return status;
      if (selector.includes('gtt-tags-toolbar-left')) return { after, toggleAttribute: vi.fn() };
      if (selector === '.gtt-native-board-empty') return hint;
      return null;
    },
    querySelectorAll: () => [],
    isConnected: true,
    remove() {
      this.isConnected = false;
    },
  };
  return bar;
}

function setup(columns: ReturnType<typeof column>[], mounted: () => ReturnType<typeof toolbar>[]) {
  vi.stubGlobal('document', {
    querySelectorAll(selector: string) {
      if (selector === '.bRcSk[data-task-list-id]') return columns;
      if (selector === '[data-gtt-native-lists-toolbar]') return mounted();
      return [];
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('CSS', {});
  vi.stubGlobal('MutationObserver', class { disconnect() {} });
  const theme = new ThemeAdapter();
  vi.spyOn(theme, 'subscribe').mockReturnValue(() => {});
  return theme;
}

describe('native lists toolbar', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('retains the lists toolbar behind Create but drops it when the board itself is hidden', () => {
    const host = { querySelector: () => null };
    const list = column(host, 'a');
    const current = toolbar(host);
    const mounted = () => current.isConnected ? [current] : [];
    const renderer = new NativeTagRenderer(setup([list], mounted));
    renderer.start();

    const dialog = { matches: () => true, checkVisibility: () => true };
    const page = { parentElement: { children: [dialog] }, querySelector: () => ({}) };
    const closest = list.closest;
    list.closest = selector => selector.includes('[aria-hidden="true"]') ? page : closest(selector);
    renderer.refreshLocale();
    expect(mounted()).toEqual([current]);
    expect(current.status.textContent).toBe(t('column.list.count_title', { number: 1 }));

    list.closest = selector => selector.includes('[aria-hidden="true"]') ? host : closest(selector);
    renderer.refreshLocale();
    expect(mounted()).toHaveLength(0);
    renderer.stop();
  });

  it('keeps one counter on the visible board and counts its distinct lists during a switch', () => {
    const previous = {};
    const active = {};
    const columns = [
      column(previous, 'hidden', false),
      column(active, 'a'),
      column(active, 'b'),
      column(active, 'b'),
      column({}, 'another-board'),
    ];
    const stale = toolbar(previous);
    const current = toolbar(active);
    const clone = toolbar(active);
    const recycled = toolbar(active, true);
    const mounted = () => [stale, recycled, current, clone].filter(
      (bar) => bar.isConnected && bar.dataset.gttNativeListsToolbar,
    );

    const renderer = new NativeTagRenderer(setup(columns, mounted));

    renderer.start();
    renderer.refreshLocale();
    expect(mounted()).toEqual([current]);
    expect(recycled.isConnected).toBe(true);
    expect(recycled.dataset.gttNativeListsToolbar).toBeUndefined();
    expect(current.status.textContent).toBe(t('column.list.count_title', { number: 2 }));

    columns.length = 0;
    renderer.refreshLocale();
    expect(mounted()).toHaveLength(0);
    renderer.stop();
    expect(recycled.isConnected).toBe(true);
  });

  it('never moves recycled controls out of the Google scroller when a toolbar is replaced', () => {
    const host = {};
    let current = toolbar(host);
    const theme = setup([column(host, 'a')], () => [current]);
    const renderer = new NativeTagRenderer(theme, {
      board: {
        id: 'native',
        getSettings: defaultBoardSettings, getQuery: () => '', getTags: () => [], getLists: () => [],
        onQueryChange: vi.fn(), onApply: vi.fn(),
      },
    });
    renderer.start();
    const controls = current.after.mock.calls[0]![0];
    expect(controls.options.allowSorting).toBe(false);
    const scroller = current;
    current = toolbar(host);
    renderer.refreshLocale();
    renderer.refreshLocale();
    expect(controls.parentElement).toBe(scroller);
    expect(controls.update).not.toHaveBeenCalled();
    expect(controls.dispose).toHaveBeenCalledOnce();
    expect(current.after).toHaveBeenCalledOnce();
    expect(current.after.mock.calls[0]![0]).not.toBe(controls);
    expect(current.after.mock.calls[0]![0].options.allowSorting).toBe(false);
    renderer.stop();
  });
});
