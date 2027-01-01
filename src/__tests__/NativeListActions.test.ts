import { afterEach, describe, expect, it, vi } from 'vitest';
import { simulateUserClick } from '../integration/DomBridge';
import { NativeListActions } from '../integration/NativeListActions';

vi.mock('../integration/DomBridge', () => ({ simulateUserClick: vi.fn() }));
vi.mock('../integration/NativeVisibility', () => ({ isVisibleBoardPart: () => true }));

// Keep the actual button handlers and inline editor. Only stub the header DOM.
class Part extends EventTarget {
  dataset: Record<string, string> = {};
  parentElement: Part | null = null;
  children: Part[] = [];
  className = '';
  textContent = '';
  value = '';
  private classes = new Set<string>();
  classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    contains: (name: string) => this.classes.has(name),
  };

  constructor(readonly tag: string) { super(); }
  get childElementCount() { return this.children.length; }
  get isConnected(): boolean { return this.tag === 'column' || !!this.parentElement?.isConnected; }
  get previousElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) - 1];
  }
  append(...nodes: Part[]) {
    for (const node of nodes) {
      this.children.push(node);
      node.parentElement = this;
    }
  }
  before(node: Part) {
    node.parentElement = this.parentElement;
    const siblings = this.parentElement!.children;
    siblings.splice(siblings.indexOf(this), 0, node);
  }
  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
  matches(selector: string) {
    if (selector.includes('.TlMQ8b') && this.className === 'TlMQ8b') return true;
    if (selector === '.gtt-column-name-input') return this.className === 'gtt-column-name-input';
    if (selector.includes('[data-gtt-list-actions]')) {
      return this.tag === 'gtt-list-actions' && this.className === 'gtt-column-actions' && 'gttListActions' in this.dataset;
    }
    return selector.includes('gtt-list-actions') && this.tag === 'gtt-list-actions';
  }
  closest(selector: string): Part | null {
    if (selector.includes('.bRcSk') && this.tag === 'column') return this;
    return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string) { return this.children.filter(child => child.matches(selector)); }
  attributes = new Map<string, string>();
  hasAttribute(name: string) { return this.attributes.has(name); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  focus = vi.fn();
  select = vi.fn();
  click() { this.dispatchEvent(new Event('click')); }
  blur() { this.dispatchEvent(new Event('blur')); }
  key(key: string) { this.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key })); }
}

function makeColumn(id: string, flags = {}, withMenu = true) {
  const column = new Part('column');
  column.dataset = { taskListId: id };
  // Google places list permissions one level above the header and below the ID.
  const permissions = new Part('div');
  permissions.className = 'ZXbQHf';
  permissions.dataset = { ...flags };
  column.append(permissions);
  const header = new Part('div');
  header.className = 'TlMQ8b';
  permissions.append(header);
  const heading = new Part('h2');
  heading.textContent = 'Project';
  const count = new Part('span');
  const menu = new Part('div');
  menu.className = 'UImOoe';
  header.append(heading, count);
  if (withMenu) header.append(menu);
  const actions = () => header.querySelectorAll(':scope > gtt-list-actions');
  return { header, heading, count, menu, column, actions };
}

function setup(id = 'a', flags = {}, withMenu = true) {
  const initial = makeColumn(id, flags, withMenu);
  const headings = [initial.heading];
  vi.stubGlobal('Element', Part);
  vi.stubGlobal('document', {
    createElement: (tag: string) => new Part(tag),
    createElementNS: () => ({ setAttribute() {}, appendChild() {} }),
    querySelectorAll: (selector: string) => selector.endsWith('> h2') ? headings : [],
  });
  let notify!: (records: object[]) => void;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  const frames = new Map<number, () => void>();
  let next = 0;
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    frames.set(++next, f);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const render = (target = initial.header, attributeName?: string) => {
    notify([{ target, type: attributeName ? 'attributes' : 'childList', attributeName, addedNodes: [], removedNodes: [] }]);
    for (const [id, f] of [...frames]) {
      frames.delete(id);
      f();
    }
  };
  const callbacks = { onDelete: vi.fn(), onRename: vi.fn() };
  const bridge = new NativeListActions(callbacks);
  bridge.start();
  expect(initial.actions()).toHaveLength(0);
  bridge.setEnabled(true);
  const edit = () => {
    initial.actions()[0]!.children[0]!.click();
    const input = initial.heading.previousElementSibling!;
    expect(input.tag).toBe('input');
    return input;
  };
  return { bridge, headings, render, edit, ...initial, ...callbacks };
}

describe('native list header actions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([
    ['~default', {}], ['@default', {}], ['b', { canDeleteCurrentList: 'false' }],
    ['c', { canDeleteTaskLists: 'false' }],
  ] as const)('protects read-only or default lists (%s)', (id, flags) => {
    const { actions, edit } = setup(id, flags);
    expect(actions()[0]!.children).toHaveLength(1);
    expect(edit().value).toBe('Project');
  });

  it.each([
    ['~starred', {}], ['b', { isStarredView: 'true' }], ['c', { isGroupTaskList: 'true' }],
    ['d', { canRenameTaskLists: 'false' }],
  ] as const)('ignores synthetic or restricted lists (%s)', (id, flags) => {
    expect(setup(id, flags).actions()).toHaveLength(0);
  });

  it.each([true, false])('edits inline and requests confirmation directly, menu present = %s', withMenu => {
    const { actions, edit, onRename, onDelete, render } = setup('b', {}, withMenu);
    const input = edit();
    expect(input.focus).toHaveBeenCalledOnce();
    expect(input.select).toHaveBeenCalledOnce();
    input.value = '  New name ';
    input.key('Enter');
    input.blur();
    expect(onRename).toHaveBeenCalledExactlyOnceWith('b', 'Project', 'New name');
    actions()[0]!.children[1]!.click();
    render();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('b', 'Project');
    expect(simulateUserClick).not.toHaveBeenCalled();
  });

  it('cancels with Escape and saves on blur', () => {
    const { edit, onRename } = setup();
    const cancelled = edit();
    cancelled.value = 'Cancelled';
    cancelled.key('Escape');
    cancelled.blur();
    expect(onRename).not.toHaveBeenCalled();
    const saved = edit();
    saved.value = 'Saved';
    saved.blur();
    expect(onRename).toHaveBeenCalledExactlyOnceWith('a', 'Project', 'Saved');
  });

  it('marks the trash button busy immediately and ignores further clicks until confirmation finishes', async () => {
    const { actions, onDelete, header, render } = setup('b', { canDeleteCurrentList: 'true' });
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    onDelete.mockReturnValueOnce(pending);
    const [rename, trash] = actions()[0]!.children;
    trash!.click();
    expect(trash!.attributes.get('aria-busy')).toBe('true');
    render();
    for (let i = 0; i < 5; i++) trash!.click();
    rename!.click();
    expect(header.querySelectorAll('.gtt-column-name-input')).toHaveLength(0);
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('b', 'Project');
    finish();
    await pending;
    expect(trash!.hasAttribute('aria-busy')).toBe(false);
    trash!.click();
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it('rejects recycled columns and cancels editing when leaving All Tasks', () => {
    const { bridge, actions, edit, column, onDelete, onRename, render, header, menu } = setup();
    const trash = actions()[0]!.children[1]!;
    column.dataset.taskListId = 'other';
    trash.click();
    render();
    trash.click();
    expect(onDelete).not.toHaveBeenCalled();
    actions()[0]!.children[1]!.click();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('other', 'Project');
    edit().value = 'Not submitted';
    bridge.setEnabled(false);
    render();
    expect(actions()).toHaveLength(0);
    expect(onRename).not.toHaveBeenCalled();
    expect(header.children.at(-1)).toBe(menu);
  });

  it('keeps native controls first and restores stripped buttons on existing and new lists', () => {
    const { header, heading, count, menu, headings, actions, render, onDelete, bridge } = setup();
    const original = actions()[0]!;
    expect(header.children).toEqual([heading, count, menu, original]);
    original.remove();
    const added = makeColumn('new');
    headings.push(added.heading);
    render();
    render();
    for (const group of [actions(), added.actions()]) {
      expect(group).toHaveLength(1);
      expect(group[0]!.children).toHaveLength(2);
    }
    expect(actions()[0]).not.toBe(original);
    expect(header.children[2]).toBe(menu);
    added.actions()[0]!.children[1]!.click();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('new', 'Project');
    bridge.stop();
    expect(header.children).toEqual([heading, count, menu]);
    expect(added.header.children.at(-1)).toBe(added.menu);
  });

  it('repairs cloned buttons, duplicate action groups and lost header styles after a native redraw', () => {
    const { actions, header, render, onDelete } = setup();
    const original = actions()[0]!;
    original.children[1]!.remove();
    original.append(new Part('button'));
    header.append(new Part('gtt-list-actions'));
    render();
    expect(actions()).toHaveLength(1);
    const restored = actions()[0]!;
    expect(restored).not.toBe(original);
    restored.children[1]!.click();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith('a', 'Project');
    header.classList.remove('gtt-column-actions-host');
    render(header, 'class');
    expect(actions()[0]).toBe(restored);
    expect(header.classList.contains('gtt-column-actions-host')).toBe(true);
    restored.className = '';
    render(restored, 'class');
    expect(actions()[0]).not.toBe(restored);
  });
});
