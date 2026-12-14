import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeTagRenderer } from '../integration/NativeTagRenderer';
import { ThemeAdapter } from '../integration/ThemeAdapter';

class TagRow {
  dataset: Record<string, string> = {};
  parentElement: object | null = null;
  get parentNode() { return this.parentElement; }
  classList = { toggle: vi.fn() };
  replaceChildren = vi.fn();
  matches(selector: string) { return selector.includes('[data-gtt-native-tags]'); }
  remove() { this.parentElement = null; }
}

function setup() {
  let notify!: (records: object[]) => void;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
  });
  vi.stubGlobal('Element', TagRow);
  vi.stubGlobal('HTMLElement', TagRow);
  const frame = vi.fn(() => 1);
  vi.stubGlobal('window', { requestAnimationFrame: frame });

  const parent = {};
  let row!: TagRow;
  const meta = {
    parentElement: parent,
    insertAdjacentElement: vi.fn((_position: string, node: TagRow) => {
      row = node;
      node.parentElement = parent;
    }),
  };
  const card = {
    isConnected: true,
    dataset: { taskId: 'a' },
    notes: ':tags:work',
    getAttribute: (key: string) => key === 'data-task-id' ? card.dataset.taskId : null,
    classList: { contains: () => false },
    closest: (selector: string) => selector.startsWith('.bRcSk') ? parent : null,
    querySelector(selector: string) {
      if (selector === '[jsname="o1L2mb"]') return meta;
      if (selector === '.lRTrVc') return { textContent: card.notes, querySelector: () => null };
      if (selector === '[data-gtt-native-tags]' && row?.parentNode) return row;
      return null;
    },
    querySelectorAll: (selector: string) => selector.includes('[data-gtt-native-tags]') && row?.parentNode ? [row] : [],
  };
  const query = vi.fn((selector: string) => selector === '[data-task-id]' ? [card] : []);
  vi.stubGlobal('document', {
    body: {}, addEventListener: vi.fn(), querySelectorAll: query,
    createDocumentFragment: () => ({ appendChild: vi.fn() }),
    createElement: (tag: string) => tag === 'div' ? new TagRow() : {
      dataset: {}, classList: { toggle: vi.fn() }, style: { removeProperty: vi.fn() }, appendChild: vi.fn(),
    },
  });
  const theme = new ThemeAdapter();
  vi.spyOn(theme, 'subscribe').mockReturnValue(() => {});
  const renderer = new NativeTagRenderer(theme);
  renderer.start();
  query.mockClear();
  const removed = { type: 'childList', target: parent, removedNodes: [row], addedNodes: [] };
  return { card, row, renderer, frame, notify, removed, query, mount: meta.insertAdjacentElement };
}

describe('native tag row recovery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('restores the same row before the next frame without rebuilding chips or scanning other cards', () => {
    const { row, notify, removed, frame, query, mount } = setup();
    for (let i = 0; i < 5; i++) {
      row.remove();
      notify([removed]);
      expect(mount).toHaveBeenLastCalledWith('afterend', row);
      expect(row.parentNode).toBe(removed.target);
      notify([{ ...removed, removedNodes: [], addedNodes: [row] }]);
    }
    expect(mount).toHaveBeenCalledTimes(6);
    expect(row.replaceChildren).toHaveBeenCalledOnce();
    expect(query).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
  });

  it('uses current notes even when a star change already queued a board sync in the same batch', () => {
    const { card, row, notify, removed, frame } = setup();
    card.notes = ':tags:updated';
    row.remove();
    notify([{ type: 'attributes', attributeName: 'aria-pressed', target: card }, removed]);
    expect(row.parentNode).toBe(removed.target);
    expect(row.dataset.gttTagsKey).toContain('updated');
    expect(frame).toHaveBeenCalledOnce();
  });

  it.each(['detached', 'recycled'])('leaves a %s card for the normal sync', state => {
    const { card, row, notify, removed, frame } = setup();
    row.remove();
    if (state === 'detached') card.isConnected = false;
    else card.dataset.taskId = 'b';
    notify([removed]);
    expect(row.parentNode).toBeNull();
    expect(frame).toHaveBeenCalledOnce();
  });

  it('does not undo a deliberate removal when the user turns off tags', () => {
    const { renderer, row, notify, removed, frame } = setup();
    renderer.setSettings({
      showNativeTags: false, showStarredTags: true, showNativeColumnCounts: true, showNativeListsToolbar: true,
    });
    notify([removed]);
    expect(row.parentNode).toBeNull();
    expect(frame).not.toHaveBeenCalled();
  });
});
