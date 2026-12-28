import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagSettings } from '../popup/TagSettings';
import { CACHE_KEY, type SettingsCache } from '../settings/SettingsRepository';
import { TAG_METADATA_KEY as key, TAG_NAMES_KEY } from '../settings/TagMetadata';
import { TAG_ORDER_KEY } from '../settings/tagOrder';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import * as tabReorder from '../ui/tabReorder';
import { createTagColorPicker } from '../ui/TagColorPicker';
import { watchTagColors } from '../ui/tagColors';

type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const metadata = (color: string) => [['a', { color }], ['b', { color: '#EEEEEE' }]];

function storage() {
  const listeners = new Set<Listener>();
  let cache: SettingsCache = { values: { [key]: metadata('#AAAAAA') }, owner: null, source: 'local' };
  const local: Record<string, unknown> = { [TAG_NAMES_KEY]: ['a', 'b'], [CACHE_KEY]: cache };
  const store = {
    local: { get: vi.fn(async () => structuredClone(local)) },
    onChanged: {
      addListener: (fn: Listener) => listeners.add(fn),
      removeListener: (fn: Listener) => listeners.delete(fn),
    },
  };
  function update(patch: Record<string, unknown>, owner = cache.owner) {
    const oldValue = cache;
    cache = owner !== cache.owner
      ? { owner, source: 'restore', values: patch }
      : { ...cache, values: { ...cache.values, ...patch } };
    local[CACHE_KEY] = cache;
    for (const fn of listeners) fn({ [CACHE_KEY]: { oldValue, newValue: cache } }, 'local');
  }
  const publish = (color: string) => update({ [key]: metadata(color) });
  const publishOrder = (order: string[]) => update({ [TAG_ORDER_KEY]: order });
  return { store, listeners, local, publish, publishOrder, update };
}

class ElementStub extends EventTarget {
  children: ElementStub[] = [];
  parent?: ElementStub;
  onblur?: () => void;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  hidden = true;
  className = '';
  title = '';
  value = '';
  textContent = '';
  open = false;
  disabled = false;
  classList = { add() {}, toggle() {}, contains: () => false };
  style = { backgroundColor: '' };
  append(...children: ElementStub[]) {
    for (const child of children) child.parent = this;
    this.children.push(...children);
  }
  replaceWith(next: ElementStub) {
    const siblings = this.parent!.children;
    siblings[siblings.indexOf(this)] = next;
    next.parent = this.parent;
  }
  appendChild(child: ElementStub) { this.append(child); }
  replaceChildren = vi.fn((...children: ElementStub[]) => { this.children = children; });
  querySelectorAll(selector: string) {
    if (selector === '[data-gtt-tag-grip]' || selector === '.tag-icon') {
      return this.children.flatMap(row => row.children[0]?.children ?? []).filter(button =>
        selector === '.tag-icon' ? button.className === 'tag-icon' : button.attrs.has('data-gtt-tag-grip'));
    }
    return this.children;
  }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  setAttribute(key: string, value: string) { this.attrs.set(key, value); }
  getAttribute(key: string) { return this.attrs.get(key) ?? null; }
  removeAttribute(key: string) { this.attrs.delete(key); }
  focus() {}
  select() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}

async function popup() {
  const { store, publish, publishOrder, update, local } = storage();
  // Tag b is available through synced metadata before discovery adds it to the catalog.
  local[TAG_NAMES_KEY] = ['a'];
  const elements = new Map<string, ElementStub>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, new ElementStub());
    return elements.get(id)!;
  };
  const rows = element('tagRows');
  const dialog = element('tagDialog');
  const replies: Array<(response: BackgroundResponse) => void> = [];
  const send = vi.fn((message: BackgroundRequest) =>
    new Promise<BackgroundResponse>(resolve => {
      // Keep the initial discovery scan outstanding throughout these interactions.
      if (message.type !== 'GET_TAGS') replies.push(resolve);
    }));
  vi.stubGlobal('chrome', { storage: store, runtime: { sendMessage: send } });
  vi.stubGlobal('document', {
    getElementById: element, createElement: () => new ElementStub(), createElementNS: () => new ElementStub(),
  });
  const onResetStateChange = vi.fn();
  const reorder = vi.spyOn(tabReorder, 'bindTagReorder');
  const settings = new TagSettings(onResetStateChange);
  settings.start();
  const move = reorder.mock.calls[0]![1];
  reorder.mockRestore();
  const swatch = (index: number) => rows.children[index]!.children[1]!.children[1]!;
  await vi.waitFor(() => expect(swatch(0).title).toBe('#AAAAAA'));
  rows.replaceChildren.mockClear();
  const select = (color: string | null) => {
    swatch(0).click();
    expect(dialog.open).toBe(true);
    if (color) dialog.children[1]!.children[1]!.children[0]!.value = color;
    dialog.children[2]!.children[color ? 2 : 0]!.click();
  };
  return {
    rows, dialog, settings, send, select, swatch, replies, publish, update, notice: element('tagNotice'),
    move, publishOrder, onResetStateChange, restore: element('restoreTagOrder'),
    orderError: element('tagOrderError'), names: () => rows.children.map(row => row.dataset.gttTag),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('shared color picker', () => {
  it('distinguishes no color from an invalid value and keeps the palette and hex input in sync', () => {
    vi.stubGlobal('document', { createElement: () => new ElementStub() });
    const changed = vi.fn();
    const picker = createTagColorPicker(null, changed);
    expect(picker.valid).toBe(true);
    expect(picker.color).toBeNull();
    const swatch = picker.body.children[0]!.children[0] as HTMLButtonElement;
    swatch.click();
    expect(picker.color).toBe(swatch.title);
    expect(picker.hex.value).toBe(swatch.title);
    expect(swatch.getAttribute('aria-pressed')).toBe('true');
    picker.hex.value = 'xyz';
    picker.hex.dispatchEvent(new Event('input'));
    expect(picker.valid).toBe(false);
    picker.hex.value = '12abcd';
    picker.hex.dispatchEvent(new Event('input'));
    expect(picker.valid).toBe(true);
    expect(picker.color).toBe('#12ABCD');
    expect(swatch.getAttribute('aria-pressed')).toBe('false');
    picker.reset();
    expect(picker.valid).toBe(true);
    expect(picker.color).toBeNull();
    expect(changed).toHaveBeenCalledTimes(4);
  });
});

describe('popup tag order', () => {
  it('moves cached and synced tags during discovery, keeps pending colors and restores alphabetical order', async () => {
    const { rows, settings, names, move, restore, replies, send, select, swatch, onResetStateChange } = await popup();
    expect(names()).toEqual(['a', 'b']);
    expect(restore.disabled).toBe(true);
    expect(rows.querySelectorAll('[data-gtt-tag-grip]')).toHaveLength(2);
    select('#123456');
    onResetStateChange.mockClear();
    move('b', 'a');
    expect(send).toHaveBeenLastCalledWith({ type: 'MOVE_TAG', from: 'b', to: 'a', names: ['a', 'b'] });
    expect(names()).toEqual(['b', 'a']);
    expect(swatch(1).style.backgroundColor).toBe('#123456');
    expect(restore.disabled).toBe(false);
    expect(settings.customOrder).toBe(true);
    expect(onResetStateChange).toHaveBeenCalled();
    replies[0]!({ ok: true, data: null });
    replies[1]!({ ok: true, data: ['b', 'a'] });
    restore.click();
    expect(send).toHaveBeenLastCalledWith({ type: 'RESET_TAG_ORDER' });
    expect(names()).toEqual(['a', 'b']);
    expect(swatch(0).style.backgroundColor).toBe('#123456');
    expect(settings.customOrder).toBe(false);
    expect(restore.disabled).toBe(true);
    replies[2]!({ ok: true, data: [] });
    settings.stop();
  });

  it('shows a synced manual tag without a color, including after resetting the palette', async () => {
    const { names, update, settings } = await popup();
    const base = metadata('#AAAAAA');
    update({ [key]: [...base, ['manual', { keepEmpty: true }]] });
    expect(names()).toEqual(['a', 'b', 'manual']);
    update({ [key]: [...base, ['manual', { keepEmpty: true, color: '#123456' }]] });
    update({ [key]: [...base, ['manual', { keepEmpty: true }]] });
    expect(names()).toEqual(['a', 'b', 'manual']);
    update({ [key]: base });
    expect(names()).toEqual(['a', 'b']);
    settings.stop();
  });

  it('defers external reordering until the inline editor closes', async () => {
    const { rows, settings, publishOrder, names, restore, move, send } = await popup();
    const header = rows.children[0]!.children[0]!;
    header.children.find(button => button.className === 'tag-icon')!.click();
    const input = header.children.find(item => item.className === 'tag-input tag-edit')!;
    expect(input.value).toBe('a');
    publishOrder(['b', 'a']);
    expect(names()).toEqual(['a', 'b']);
    expect(restore.disabled).toBe(true);
    move('a', 'b');
    expect(send).toHaveBeenCalledTimes(1); // Only the discovery request.
    input.onblur!();
    expect(names()).toEqual(['b', 'a']);
    expect(restore.disabled).toBe(false);
    settings.stop();
  });

  it('follows external reordering, rolls back a failed reset and permits retry', async () => {
    const { settings, names, publishOrder, restore, orderError, replies } = await popup();
    publishOrder(['b', 'absent', 'a']);
    expect(names()).toEqual(['b', 'a']);
    const failed = settings.resetOrder();
    replies[0]!({ ok: false, error: 'storage failed' });
    expect(await failed).toBe(false);
    expect(orderError.hidden).toBe(false);
    expect(restore.disabled).toBe(false);
    expect(names()).toEqual(['b', 'a']);
    const retry = settings.resetOrder();
    replies[1]!({ ok: true, data: [] });
    expect(await retry).toBe(true);
    expect(orderError.hidden).toBe(true);
    expect(names()).toEqual(['a', 'b']);
    settings.stop();
    publishOrder(['b', 'a']);
    expect(names()).toEqual(['a', 'b']);
  });
});

describe('tag color changes', () => {
  it('paints immediately, keeps rapid picks visible and rolls back only to the last saved color', async () => {
    const { rows, settings, select, swatch, replies, publish, notice, send } = await popup();
    select('#1256ab');
    expect(swatch(0).style.backgroundColor).toBe('#1256AB');
    expect(send).toHaveBeenLastCalledWith({ type: 'SET_TAG_COLOR', tag: 'a', color: '#1256AB' });
    expect(swatch(1).disabled).toBe(false);
    select(null);
    publish('#1256AB');
    replies[0]!({ ok: true, data: null });
    expect(swatch(0).style.backgroundColor).toBe('');
    replies[1]!({ ok: false, error: 'storage failed' });
    await vi.waitFor(() => expect(notice.textContent).toBe('storage failed'));
    expect(swatch(0).style.backgroundColor).toBe('#1256AB');
    select(null);
    replies[2]!({ ok: true, data: null });
    expect(notice.textContent).toBe('');
    expect(swatch(0).style.backgroundColor).toBe('');
    expect(rows.replaceChildren).not.toHaveBeenCalled();
    settings.stop();
  });

  it('ignores stale failures and keeps other colors editable during a deletion preview', async () => {
    const { rows, settings, select, swatch, replies, dialog } = await popup();
    select('#FF0000');
    select('#0000FF');
    replies[1]!({ ok: true, data: null });
    replies[0]!({ ok: false, error: 'stale' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(swatch(0).title).toBe('#0000FF');
    rows.children[1]!.children[0]!.children.at(-1)!.click();
    expect(swatch(1).disabled).toBe(true);
    expect(rows.querySelectorAll('[data-gtt-tag-grip]').every(grip => grip.disabled)).toBe(true);
    swatch(0).click();
    replies[2]!({ ok: true, data: { kind: 'confirm', count: 20, confirmation: 'test' } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dialog.children[1]!.children[1]!.children[0]!.value).toBe('#0000FF');
    dialog.close();
    await vi.waitFor(() => expect(dialog.open).toBe(true));
    expect(swatch(1).disabled).toBe(false);
    settings.stop();
  });

  it('repaints changed chips from the active cache and ignores old Chrome Sync events', async () => {
    const { store, listeners, publish, publishOrder, update } = storage();
    vi.stubGlobal('chrome', { storage: store });
    const chips = ['a', 'b'].map(tag => ({
      dataset: { gttColorTag: tag }, classList: { toggle: vi.fn() },
      style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    }));
    const query = vi.fn(() => chips);
    vi.stubGlobal('document', { querySelectorAll: query });
    vi.stubGlobal('CSS', { escape: (name: string) => name });
    const onChange = vi.fn();
    const stop = watchTagColors(onChange);
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    update({ [key]: [...metadata('#AAAAAA'), ['manual', { keepEmpty: true }]] });
    expect(onChange).toHaveBeenLastCalledWith(new Set(['manual']));
    expect(query).toHaveBeenCalledOnce();
    const [a, b] = chips.map(chip => chip.style.setProperty.mockClear());
    publish('#112233');
    expect(onChange).toHaveBeenLastCalledWith(new Set());
    expect(query).toHaveBeenLastCalledWith('[data-gtt-color-tag="a"]');
    expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#112233');
    publish('#FF0000');
    expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#FF0000');
    const calls = query.mock.calls.length;
    publishOrder(['b', 'a']);
    for (const fn of listeners) fn({ [key]: { newValue: metadata('#0000FF') } }, 'sync');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(query).toHaveBeenCalledTimes(calls);
    expect(a).not.toHaveBeenCalledWith('--gtt-tag-bg', '#0000FF');
    publish('#0000FF');
    expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#0000FF');
    expect(store.local.get).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
    update({ [key]: [['b', { color: '#AABBCC' }]] }, 'different-account');
    expect(chips[0]!.style.removeProperty).toHaveBeenCalledWith('--gtt-tag-bg');
    expect(b).toHaveBeenCalledWith('--gtt-tag-bg', '#AABBCC');
    stop();
    expect(listeners.size).toBe(0);
  });
});
