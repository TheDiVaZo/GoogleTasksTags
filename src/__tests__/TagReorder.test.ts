import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/i18n';
import { bindSubtaskReorder, bindTabReorder, bindTagColumnReorder, bindTagReorder, createGrip, createTagGrip } from '../ui/tabReorder';

class Part extends EventTarget {
  static readonly DOCUMENT_POSITION_FOLLOWING = 4;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  disabled = false;
  hidden = false;
  parent?: Part;
  position = 0;
  focus = vi.fn();
  scrollIntoView = vi.fn();
  append() {}
  appendChild() {}
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name); }
  removeAttribute(name: string) {
    if (name === 'data-gtt-dragging') delete this.dataset.gttDragging;
    if (name === 'data-gtt-drop') delete this.dataset.gttDrop;
  }
  matches(selector: string) {
    if (selector === ':disabled') return this.disabled;
    return selector.split(', ').some(item => this.attributes.has(item.slice(1, -1)));
  }
  closest(selector: string): Part | undefined {
    return this.matches(selector) ? this : this.parent?.closest(selector);
  }
  compareDocumentPosition(other: Part) {
    return this.position < other.position ? Part.DOCUMENT_POSITION_FOLLOWING : 2;
  }
}

function setup(kind: 'tag' | 'subtask' | 'column' = 'tag') {
  vi.stubGlobal('getComputedStyle', () => ({ direction: 'ltr' }));
  vi.stubGlobal('Element', Part);
  vi.stubGlobal('Node', Part);
  vi.stubGlobal('CSS', { escape: (name: string) => name });
  vi.stubGlobal('document', { createElement: () => new Part(), createElementNS: () => new Part() });
  const rows = ['Работа', 'a', 'tags'].map((tag, index) => {
    const row = new Part();
    row.setAttribute(kind === 'column' ? 'data-gtt-tag-column' : 'data-gtt-' + kind, tag);
    row.position = index;
    const grip = (kind === 'tag' ? createTagGrip(tag) : createGrip(kind, tag)) as unknown as Part;
    grip.parent = row;
    return { row, grip };
  });
  const refocused = new Part();
  refocused.parent = rows[0]!.row;
  const container = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    contains: (part: Part) => rows.some(({ row }) => row === part),
    querySelectorAll: (selector: string) => rows.map(item => item.row).filter(row => row.matches(selector)),
    querySelector: vi.fn(() => refocused),
  });
  const onMove = vi.fn();
  const onTabMove = vi.fn();
  const bind = { tag: bindTagReorder, subtask: bindSubtaskReorder, column: bindTagColumnReorder }[kind];
  bind(container as unknown as HTMLElement, onMove);
  bindTabReorder(container as unknown as HTMLElement, onTabMove);
  const dataTransfer = { setData: vi.fn(), setDragImage: vi.fn() };
  function send(type: string, target: Part, key?: string) {
    const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer, key });
    Object.defineProperty(event, 'target', { value: target });
    container.dispatchEvent(event);
    return event;
  }
  return { first: rows[0]!, middle: rows[1]!, last: rows[2]!, container, send, onMove, onTabMove, dataTransfer, refocused };
}

afterEach(() => vi.unstubAllGlobals());

describe('tag column reordering', () => {
  it('moves only via the horizontal grip, skips hidden columns and restores focus after rendering', () => {
    const { first, middle, last, container, send, onMove, onTabMove, refocused } = setup('column');
    expect(first.grip.getAttribute('aria-keyshortcuts')).toBe('ArrowLeft ArrowRight');
    expect(send('keydown', first.row, 'ArrowRight').defaultPrevented).toBe(false);
    expect(send('keydown', first.grip, 'ArrowDown').defaultPrevented).toBe(false);
    send('keydown', first.grip, 'ArrowLeft');
    send('keydown', last.grip, 'ArrowRight');
    expect(onMove).not.toHaveBeenCalled();
    middle.row.hidden = true;
    expect(send('keydown', first.grip, 'ArrowRight').defaultPrevented).toBe(true);
    expect(onMove).toHaveBeenCalledExactlyOnceWith('Работа', 'tags');
    expect(container.querySelector).toHaveBeenCalledWith('[data-gtt-tag-column="Работа"] [data-gtt-column-grip]');
    expect(refocused.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(first.row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(onTabMove).not.toHaveBeenCalled();
  });

  it('ignores keyboard moves during pointer dragging and follows the visual direction in RTL', () => {
    const { first, middle, container, send, onMove } = setup('column');
    container.dataset.gttReordering = '';
    send('keydown', middle.grip, 'ArrowRight');
    expect(onMove).not.toHaveBeenCalled();
    delete container.dataset.gttReordering;
    vi.stubGlobal('getComputedStyle', () => ({ direction: 'rtl' }));
    send('keydown', first.grip, 'ArrowLeft');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('Работа', 'a');
  });
});

describe('subtask reordering', () => {
  it('only accepts drops within the same status group and clears the insertion line on invalid targets', () => {
    const { first, middle, last, send, onMove, dataTransfer } = setup('subtask');
    first.row.dataset.gttReorderGroup = middle.row.dataset.gttReorderGroup = 'needsAction';
    last.row.dataset.gttReorderGroup = 'completed';
    send('dragstart', first.grip);
    expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-tasktags-subtask', 'subtask');
    send('dragover', middle.row);
    expect(middle.row.dataset.gttDrop).toBe('after');
    expect(send('dragover', last.row).defaultPrevented).toBe(false);
    expect(middle.row.dataset.gttDrop).toBeUndefined();
    send('drop', last.row);
    expect(onMove).not.toHaveBeenCalled();
    send('dragstart', middle.grip);
    send('drop', first.row);
    expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 'Работа');
  });

  it('skips rows pending deletion, restores keyboard focus and stops at the group boundary', () => {
    const { first, middle, last, send, onMove, refocused } = setup('subtask');
    middle.row.attributes.delete('data-gtt-subtask');
    first.row.dataset.gttReorderGroup = last.row.dataset.gttReorderGroup = 'needsAction';
    send('keydown', first.grip, 'ArrowDown');
    expect(onMove).toHaveBeenCalledExactlyOnceWith('Работа', 'tags');
    expect(refocused.focus).toHaveBeenCalledOnce();
    last.row.dataset.gttReorderGroup = 'completed';
    send('keydown', first.grip, 'ArrowDown');
    expect(onMove).toHaveBeenCalledOnce();
  });
});

describe('tag reordering', () => {
  it('moves from the grip with arrow keys, skips hidden rows and focuses the new grip after rendering', () => {
    const { first, middle, last, container, send, onMove, onTabMove, refocused } = setup();
    middle.row.hidden = true;
    expect(first.grip.getAttribute('aria-label')).toBe(t('tags.move', { tag: 'Работа' }));
    expect(send('keydown', first.row, 'ArrowDown').defaultPrevented).toBe(false);
    send('keydown', first.grip, 'ArrowUp');
    send('keydown', last.grip, 'ArrowDown');
    expect(onMove).not.toHaveBeenCalled();
    const event = send('keydown', first.grip, 'ArrowDown');
    expect(event.cancelBubble && event.defaultPrevented).toBe(true);
    expect(onMove).toHaveBeenCalledExactlyOnceWith('Работа', 'tags');
    expect(container.querySelector).toHaveBeenCalledWith('[data-gtt-tag="Работа"] [data-gtt-tag-grip]');
    expect(refocused.focus).toHaveBeenCalledOnce();
    expect(onTabMove).not.toHaveBeenCalled();
  });

  it('indicates the insertion side, commits only on drop and clears both markers', () => {
    const { first, middle, last, send, dataTransfer, onMove, onTabMove } = setup();
    send('dragstart', middle.grip);
    expect(middle.row.dataset.gttDragging).toBe('');
    expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-tasktags-tag', 'tag');
    expect(send('dragover', first.row).defaultPrevented).toBe(true);
    expect(first.row.dataset.gttDrop).toBe('before');
    send('dragover', last.grip);
    expect(first.row.dataset.gttDrop).toBeUndefined();
    expect(last.row.dataset.gttDrop).toBe('after');
    expect(onMove).not.toHaveBeenCalled();
    send('drop', last.row);
    expect(onMove).toHaveBeenCalledExactlyOnceWith('a', 'tags');
    expect(middle.row.dataset.gttDragging).toBeUndefined();
    expect(last.row.dataset.gttDrop).toBeUndefined();
    expect(onTabMove).not.toHaveBeenCalled();
  });

  it('isolates clicks, disabled controls, cancelled drags and drags from other lists', () => {
    const { first, last, send, onMove } = setup();
    const click = new Event('click', { bubbles: true });
    first.grip.dispatchEvent(click);
    expect(click.cancelBubble).toBe(true);
    send('dragstart', first.row);
    expect(send('dragover', last.row).defaultPrevented).toBe(false);
    send('drop', last.row);
    first.grip.disabled = true;
    send('keydown', first.grip, 'ArrowDown');
    expect(send('dragstart', first.grip).defaultPrevented).toBe(true);
    first.grip.disabled = false;
    send('dragstart', first.grip);
    send('dragover', last.row);
    send('dragend', first.grip);
    expect(last.row.dataset.gttDrop).toBeUndefined();
    expect(send('drop', last.row).defaultPrevented).toBe(false);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('still accepts the tab button itself as a drag source without moving same-named tags', () => {
    const { first, last, send, onMove, onTabMove } = setup();
    first.row.setAttribute('data-gtt-tab-id', 'lists');
    last.row.setAttribute('data-gtt-tab-id', 'tags');
    const button = new Part();
    button.setAttribute('data-gtt-tab-drag', '');
    button.parent = first.row;
    send('dragstart', button);
    send('drop', last.row);
    expect(onTabMove).toHaveBeenCalledExactlyOnceWith('lists', 'tags');
    expect(onMove).not.toHaveBeenCalled();
  });
});
