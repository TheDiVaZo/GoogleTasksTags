import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultBoardSettings } from '../domain/BoardView';
import { t } from '../i18n/i18n';
import { NativeBoard } from '../integration/NativeBoard';
import { NativeTagRenderer, type NativeTagRendererOptions } from '../integration/NativeTagRenderer';
import { NATIVE_DELETE, NATIVE_EDIT, type NativeEditHandler } from '../integration/NativeTaskEditButton';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { DEFAULT_SETTINGS } from '../settings/settingsSchema';

class TagRow extends EventTarget {
  dataset: Record<string, string> = {};
  parentElement: object | null = null;
  get parentNode() { return this.parentElement; }
  classList = { toggle: vi.fn(), add: vi.fn() };
  replaceChildren = vi.fn();
  matches(selector: string) { return selector.includes('[data-gtt-native-tags]'); }
  remove() { this.parentElement = null; }
}

function setup(onEdit?: NativeEditHandler, tagOptions: NativeTagRendererOptions = {}) {
  let notify!: (records: object[]) => void;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
  });
  vi.stubGlobal('Element', TagRow);
  vi.stubGlobal('HTMLElement', TagRow);
  const frame = vi.fn(() => 1);
  vi.stubGlobal('window', { requestAnimationFrame: frame });

  const parent = { dataset: { taskListId: 'list' }, getAttribute: () => 'list', querySelector: () => null };
  const buttons: TagRow[] = [];
  class Pencil extends TagRow {
    constructor() { super(); buttons.push(this); }
    title = '';
    attributes = new Map<string, string>();
    get isConnected() { return !!this.parentElement && card.isConnected; }
    checkVisibility() { return true; }
    closest(selector: string) { return selector === '[data-task-id]' ? card : null; }
    override matches(selector: string) {
      return selector.includes(this.dataset.gttNativeDelete ? NATIVE_DELETE : NATIVE_EDIT);
    }
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
    removeAttribute(key: string) { this.attributes.delete(key); }
    hasAttribute(key: string) { return this.attributes.has(key); }
    appendChild() {}
  }
  let pencil!: Pencil;
  let openParent!: Pencil;
  let trash!: Pencil;
  const header = {
    querySelector: (selector: string) => {
      const button = selector === NATIVE_DELETE ? trash :
        selector === '[data-gtt-native-edit="parent"]' ? openParent : pencil;
      return button?.parentNode ? button : null;
    },
    appendChild: (node: Pencil) => {
      if (node.dataset.gttNativeDelete) trash = node;
      else if (node.dataset.gttNativeEdit === 'parent') openParent = node;
      else pencil = node;
      node.parentElement = header;
    },
  };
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
    parentId: '',
    getAttribute: (key: string) => key === 'data-task-id' ? card.dataset.taskId :
      key === 'data-parent-task-id' ? card.parentId : null,
    classList: { contains: (_key: string) => false, toggle: vi.fn() },
    closest: (selector: string) => selector.startsWith('.bRcSk') ? parent : null,
    querySelector(selector: string) {
      if (selector === '.NANCWd > .I85i7') return header;
      if (selector === '[jsname="o1L2mb"]') return meta;
      if (selector === '.lRTrVc') return { textContent: card.notes, querySelector: () => null };
      if (selector === '[data-gtt-native-tags]' && row?.parentNode) return row;
      return null;
    },
    querySelectorAll: (selector: string) => selector === NATIVE_EDIT ? [pencil, openParent].filter(button => button?.parentNode) :
      selector === NATIVE_DELETE && trash?.parentNode ? [trash] :
      selector.includes('[data-gtt-native-tags]') && row?.parentNode ? [row] : [],
  };
  const query = vi.fn((selector: string) => selector === '[data-task-id]' ? [card] : card.querySelectorAll(selector));
  vi.stubGlobal('document', {
    body: {}, addEventListener: vi.fn(), querySelectorAll: query,
    createDocumentFragment: () => ({ appendChild: vi.fn() }),
    createElementNS: () => ({ setAttribute() {}, appendChild() {} }),
    createElement: (tag: string) => tag === 'div' ? new TagRow() : tag === 'button' ? new Pencil() : {
      dataset: {}, classList: { toggle: vi.fn() }, style: { removeProperty: vi.fn() }, appendChild: vi.fn(),
    },
  });
  const theme = new ThemeAdapter();
  vi.spyOn(theme, 'subscribe').mockReturnValue(() => {});
  const renderer = new NativeTagRenderer(theme, { onEdit, ...tagOptions });
  renderer.start();
  query.mockClear();
  const removed = { type: 'childList', target: parent, removedNodes: [row], addedNodes: [] };
  return {
    card, row, renderer, frame, notify, removed, query, buttons, mount: meta.insertAdjacentElement,
    header, get pencil() { return pencil; }, get openParent() { return openParent; }, get trash() { return trash; }, Pencil,
  };
}

describe('native tag row recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows hidden tags in All Tasks without revealing the same task in native Starred or pending deletions', () => {
    vi.stubGlobal('CSS', {});
    const syncBoard = vi.spyOn(NativeBoard.prototype, 'sync');
    const parentRow = () => syncBoard.mock.calls.at(-1)?.[1].values().next().value?.[0];
    const settings = defaultBoardSettings();
    const isDeleted = vi.fn(() => false);
    const { card, renderer, query } = setup(undefined, {
      isDeleted,
      board: {
        id: 'native', getSettings: () => settings, getQuery: () => '', getTags: () => [], getLists: () => [],
        onQueryChange: vi.fn(), onApply: vi.fn(),
      },
    });
    const classes = () => {
      const active = new Set<string>();
      return {
        contains: (key: string) => active.has(key),
        toggle: vi.fn((key: string, show: boolean) => show ? active.add(key) : active.delete(key)),
      };
    };
    const task = { ...card, classList: classes() };
    const child = {
      ...card, dataset: { taskId: 'b' }, classList: classes(),
      getAttribute: (key: string) => key === 'data-parent-task-id' ? 'a' : null,
      querySelectorAll: () => [],
    };
    const starred = { ...card, closest: () => null, classList: classes() };
    query.mockImplementation(selector => selector === '[data-task-id]' ? [task, child, starred] : []);
    const hidden = () => [task, child, starred].map(row => row.classList.contains('gtt-native-task-hidden'));
    renderer.setHiddenTags(new Set(['work']));
    expect(hidden()).toEqual([true, true, true]);
    expect(parentRow()?.revealed).toBe(false);
    settings.showHiddenTasks = true;
    renderer.refreshLocale();
    expect(hidden()).toEqual([false, false, true]);
    expect(parentRow()?.revealed).toBe(true);
    renderer.setHiddenTags(new Set(['other']));
    expect(parentRow()?.revealed).toBe(false);
    renderer.setHiddenTags(new Set(['work']));
    settings.showHiddenTasks = false;
    renderer.refreshLocale();
    expect(hidden()).toEqual([true, true, true]);
    settings.showHiddenTasks = true;
    isDeleted.mockReturnValue(true);
    renderer.refreshLocale();
    expect(hidden()).toEqual([true, true, true]);
  });

  it('rolls back the entire failed tag batch instead of restoring an intermediate override', async () => {
    const onRemoveTag = vi.fn(async () => false);
    const { card, row, renderer, buttons } = setup(undefined, { onRemoveTag });
    card.notes = ':tags:work,home';
    renderer.refreshLocale();
    const initial = row.dataset.gttTagsKey;
    buttons.at(-1)!.dispatchEvent(new Event('click'));
    buttons.at(-1)!.dispatchEvent(new Event('click'));
    expect(onRemoveTag).toHaveBeenCalledTimes(2);
    expect(row.dataset.gttTagsKey).not.toContain('work');
    await Promise.resolve();
    expect(row.dataset.gttTagsKey).toBe(initial);
    expect(renderer.hasPendingOverride('a')).toBe(false);
  });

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
      showNativeTags: false, showNativeTaskEditor: true, showStarredTags: true,
      showNativeColumnCounts: true, showNativeListsToolbar: true,
    });
    notify([removed]);
    expect(row.parentNode).toBeNull();
    expect(frame).not.toHaveBeenCalled();
  });
});

describe('native task editor', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('skips the board scan for editor dialogs while still processing native changes in the same batch', () => {
    const { card, frame, notify, removed, row } = setup();
    const dialog = new class extends TagRow {
      override matches(selector: string) { return selector === '.gtt-editor'; }
    }();
    const input = Object.assign(new TagRow(), { closest: () => dialog });
    const open = { type: 'childList', target: document.body, addedNodes: [dialog], removedNodes: [] };
    const close = { ...open, addedNodes: [], removedNodes: [dialog] };
    notify([open]);
    notify([{ type: 'attributes', target: input, attributeName: 'hidden' }, close]);
    expect(frame).not.toHaveBeenCalled();

    row.remove();
    notify([open, { type: 'attributes', attributeName: 'aria-pressed', target: card }, removed]);
    expect(frame).toHaveBeenCalledOnce();
    expect(row.parentNode).toBe(removed.target);
  });

  it('mounts quick delete independently of editing and recovers the correct action after Google redraws', async () => {
    const onEdit = vi.fn(async () => {});
    const onDelete = vi.fn(async () => {});
    const dom = setup(onEdit, { onDelete });
    const { trash, pencil, renderer, header, notify, card } = dom;
    expect(trash.title).toBe(t('task.delete.task'));
    expect(trash.hasAttribute('aria-haspopup')).toBe(false);
    expect(trash.parentNode).toBe(pencil.parentNode);
    trash.remove();
    notify([{ ...dom.removed, target: header, removedNodes: [trash] }]);
    expect(trash.parentNode).toBe(header);
    renderer.setSettings({ ...DEFAULT_SETTINGS, showNativeTaskEditor: false, showNativeQuickDelete: true });
    expect(pencil.parentNode).toBeNull();
    card.dataset.taskId = 'b';
    card.parentId = 'a';
    renderer.refreshLocale();
    expect(trash.title).toBe(t('task.delete.subtask'));
    trash.dispatchEvent(new Event('click'));
    trash.dispatchEvent(new Event('click'));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onDelete).toHaveBeenCalledWith({ domTaskId: 'b', domListId: 'list' }, trash);
    expect(onEdit).not.toHaveBeenCalled();
    await Promise.resolve();
    renderer.setSettings({ ...DEFAULT_SETTINGS, showNativeTaskEditor: true, showNativeQuickDelete: false });
    expect(trash.parentNode).toBeNull();
    expect(dom.pencil.parentNode).toBe(header);
  });

  it('excludes deleted native cards from tag counts and hides orphaned child rows', () => {
    const onDomTagsChange = vi.fn();
    const isDeleted = vi.fn(() => false);
    const { renderer, card } = setup(undefined, { isDeleted, onDomTagsChange });
    isDeleted.mockImplementation((id?: string) => id === 'a');
    renderer.refreshLocale();
    expect(card.classList.toggle).toHaveBeenLastCalledWith('gtt-native-task-hidden', true);
    expect(onDomTagsChange).toHaveBeenLastCalledWith(new Map());
    card.dataset.taskId = 'b';
    card.parentId = 'a';
    card.classList.toggle.mockClear();
    renderer.refreshLocale();
    expect(card.classList.toggle).toHaveBeenLastCalledWith('gtt-native-task-hidden', true);
  });

  it.each(['', 'parent'])('leaves only Google delete on completion and restores quick delete on undo (parent %s)', parentId => {
    const dom = setup(vi.fn(), { onDelete: vi.fn() });
    const { card, renderer, header, pencil, trash, notify } = dom;
    card.parentId = parentId;
    card.classList.contains = name => name === 'meoBpd';
    renderer.refreshLocale();
    expect(trash.parentNode).toBeNull();
    notify([{ ...dom.removed, target: header, removedNodes: [trash] }]);
    expect(card.querySelectorAll(NATIVE_DELETE)).toHaveLength(0);
    expect(pencil.parentNode).toBe(header);
    if (parentId) expect(dom.openParent.parentNode).toBe(header);

    card.classList.contains = () => false;
    renderer.refreshLocale();
    expect(card.querySelectorAll(NATIVE_DELETE)).toHaveLength(1);
    expect(dom.trash.title).toBe(t(parentId ? 'task.delete.subtask' : 'task.delete.task'));
  });

  it('opens the current task only once and uses its new ID and label after recycling as a subtask', async () => {
    const edit = vi.fn(async () => {});
    const { pencil, card, renderer } = setup(edit);
    expect(pencil.title).toBe(t('editor.editTask'));
    const click = () => pencil.dispatchEvent(new Event('click', { cancelable: true }));
    expect(click()).toBe(false);
    click();
    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({ domTaskId: 'a', domListId: 'list' }, pencil);
    await Promise.resolve();
    card.dataset.taskId = 'b';
    card.parentId = 'a';
    renderer.refreshLocale();
    expect(pencil.title).toBe(t('editor.editSubtask'));
    click();
    expect(edit).toHaveBeenLastCalledWith({ domTaskId: 'b', domListId: 'list' }, pencil);
  });

  it('opens the parent from the current subtask without changing pencil or delete actions', async () => {
    const edit = vi.fn(async () => {});
    const onDelete = vi.fn(async () => {});
    const dom = setup(edit, { onDelete });
    const { card, renderer, header, pencil, trash } = dom;
    expect(dom.openParent).toBeUndefined();
    card.dataset.taskId = 'child';
    card.parentId = 'a';
    renderer.refreshLocale();
    const { openParent } = dom;
    expect(openParent.parentNode).toBe(header);
    expect(openParent.title).toBe(t('editor.openParent'));
    expect(openParent.attributes.get('aria-label')).toBe(openParent.title);
    expect(openParent.attributes.get('aria-haspopup')).toBe('dialog');
    const click = () => openParent.dispatchEvent(new Event('click', { cancelable: true }));
    expect(click()).toBe(false);
    click();
    expect(edit).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledWith({ domTaskId: 'child', domListId: 'list' }, openParent, 'parent');
    expect(onDelete).not.toHaveBeenCalled();
    await Promise.resolve();
    card.dataset.taskId = 'other';
    renderer.refreshLocale();
    expect(dom.openParent).toBe(openParent);
    click();
    expect(edit).toHaveBeenLastCalledWith({ domTaskId: 'other', domListId: 'list' }, openParent, 'parent');
    card.parentId = '';
    renderer.refreshLocale();
    expect(openParent.parentNode).toBeNull();
    expect(pencil.parentNode).toBe(header);
    expect(trash.parentNode).toBe(header);
  });

  it('keeps the parent shortcut when Google moves a subtask to the flat completed section', () => {
    vi.stubGlobal('CSS', {});
    const syncBoard = vi.spyOn(NativeBoard.prototype, 'sync');
    const edit = vi.fn(async () => {});
    const getStoredParentId = vi.fn(({ domTaskId, domListId }) =>
      domTaskId === 'child' && domListId === 'list' ? 'a' : undefined);
    const dom = setup(edit, {
      getStoredParentId, onDelete: vi.fn(),
      board: {
        id: 'native', getSettings: defaultBoardSettings, getQuery: () => '', getTags: () => [], getLists: () => [],
        onQueryChange: vi.fn(), onApply: vi.fn(),
      },
    });
    const { card, renderer, header, pencil, trash } = dom;
    card.dataset.taskId = 'child';
    card.parentId = 'a';
    renderer.refreshLocale();
    expect(getStoredParentId).not.toHaveBeenCalled();

    card.parentId = '';
    card.classList.contains = name => name === 'meoBpd';
    renderer.refreshLocale();
    const { openParent } = dom;
    expect(openParent.parentNode).toBe(header);
    expect(pencil.title).toBe(t('editor.editSubtask'));
    expect(trash.parentNode).toBeNull();
    expect(card.querySelectorAll(NATIVE_DELETE)).toHaveLength(0);
    expect(syncBoard.mock.calls.at(-1)?.[1].values().next().value?.[0]).toMatchObject({
      id: 'child', completed: true,
    });
    openParent.dispatchEvent(new Event('click'));
    expect(edit).toHaveBeenCalledWith({ domTaskId: 'child', domListId: 'list' }, openParent, 'parent');

    getStoredParentId.mockReturnValue(undefined);
    renderer.refreshLocale();
    expect(openParent.parentNode).toBe(header);
    expect(renderer.parentLookup({ domTaskId: 'child', domListId: 'list' }))
      .toEqual({ domTaskId: 'a', domListId: 'list' });
    expect(renderer.parentLookup({ domTaskId: 'child', domListId: 'other' })).toBeUndefined();
    card.dataset.taskId = 'completed-parent';
    renderer.refreshLocale();
    expect(openParent.parentNode).toBeNull();
    expect(pencil.title).toBe(t('editor.editTask'));
  });

  it('adds the completed subtask shortcut when the initial snapshot arrives after the native card', () => {
    const getStoredParentId = vi.fn<NonNullable<NativeTagRendererOptions['getStoredParentId']>>();
    const dom = setup(vi.fn(), { getStoredParentId });
    dom.card.classList.contains = name => name === 'meoBpd';
    dom.renderer.refreshLocale();
    expect(dom.openParent).toBeUndefined();
    getStoredParentId.mockReturnValue('parent');
    dom.renderer.refreshLocale();
    expect(dom.openParent.parentNode).toBe(dom.header);
  });

  it('remembers the native relationship through repeated toggles, clearing it on promotion', () => {
    const dom = setup(vi.fn());
    const { card, renderer } = dom;
    const lookup = { domTaskId: 'a', domListId: 'list' };
    for (const id of ['first', 'second']) {
      card.classList.contains = () => false;
      card.parentId = id;
      renderer.refreshLocale();
      card.classList.contains = name => name === 'meoBpd';
      card.parentId = '';
      renderer.refreshLocale();
      expect(dom.openParent.parentNode).toBe(dom.header);
      expect(renderer.parentLookup(lookup)).toEqual({ domTaskId: id, domListId: 'list' });
    }
    card.classList.contains = () => false;
    renderer.refreshLocale();
    expect(renderer.parentLookup(lookup)).toBeUndefined();
    expect(dom.openParent.parentNode).toBeNull();
  });

  it('recovers both subtask editor actions independently and clears them with the editor setting', () => {
    const dom = setup(vi.fn());
    const { card, renderer, header, pencil, notify, removed, frame } = dom;
    card.parentId = 'parent';
    renderer.refreshLocale();
    const { openParent } = dom;
    for (const button of [openParent, pencil]) {
      button.remove();
      notify([{ ...removed, target: header, removedNodes: [button] }]);
      expect(button.parentNode).toBe(header);
      notify([{ ...removed, target: header, addedNodes: [button], removedNodes: [] }]);
    }
    expect(frame).not.toHaveBeenCalled();
    renderer.setSettings({ ...DEFAULT_SETTINGS, showNativeTaskEditor: false });
    expect(pencil.parentNode).toBeNull();
    expect(openParent.parentNode).toBeNull();
  });

  it('repairs removals before paint and respects the editor setting independently of tags', () => {
    const { renderer, pencil, row, header, frame, notify, removed } = setup(vi.fn());
    const removal = { ...removed, target: header, removedNodes: [pencil] };
    renderer.setSettings({ ...DEFAULT_SETTINGS, showNativeTags: false });
    expect(row.parentNode).toBeNull();
    pencil.remove();
    notify([removal]);
    expect(pencil.parentNode).toBe(header);
    notify([{ ...removal, addedNodes: [pencil], removedNodes: [] }]);
    expect(frame).not.toHaveBeenCalled();
    renderer.setSettings({ ...DEFAULT_SETTINGS, showNativeTaskEditor: false });
    notify([removal]);
    expect(pencil.parentNode).toBeNull();
    expect(frame).not.toHaveBeenCalled();
  });

  it('replaces an inert clone with a working button even when only the button changed', () => {
    const edit = vi.fn(async () => {});
    const dom = setup(edit);
    const original = dom.pencil;
    original.remove();
    const clone = new dom.Pencil();
    dom.header.appendChild(clone);
    dom.notify([{ ...dom.removed, target: dom.header, addedNodes: [clone], removedNodes: [original] }]);
    expect(dom.frame).toHaveBeenCalledOnce();
    dom.renderer.refreshLocale();
    expect(clone.parentNode).toBeNull();
    dom.pencil.dispatchEvent(new Event('click'));
    expect(edit).toHaveBeenCalledOnce();
  });
});
