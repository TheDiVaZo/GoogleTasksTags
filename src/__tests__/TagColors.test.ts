import { afterEach, describe, expect, it, vi } from 'vitest';
import { TagSettings } from '../popup/TagSettings';
import { TAG_METADATA_KEY as key, TAG_NAMES_KEY } from '../settings/TagMetadata';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import { watchTagColors } from '../ui/tagColors';

type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;
const metadata = (color: string) => [['a', { color }], ['b', { color: '#EEEEEE' }]];

function storage() {
  const listeners = new Set<Listener>();
  const local: Record<string, unknown> = { [TAG_NAMES_KEY]: ['a', 'b'] };
  const sync: Record<string, unknown> = { [key]: metadata('#AAAAAA') };
  const area = (data: Record<string, unknown>) => ({
    get: vi.fn(async () => ({ ...data })),
  });
  const store = {
    local: area(local), sync: area(sync),
    onChanged: {
      addListener: (fn: Listener) => listeners.add(fn),
      removeListener: (fn: Listener) => listeners.delete(fn),
    },
  };
  function publish(color: string, target = 'sync') {
    const value = metadata(color);
    const changes: Record<string, chrome.storage.StorageChange> = { [key]: { newValue: value } };
    if (target === 'local') {
      local[key] = value;
      local[key + '_pending'] = 'set';
      changes[key + '_pending'] = { newValue: 'set' };
    } else sync[key] = value;
    for (const fn of listeners) fn(changes, target);
  }
  return { store, listeners, local, publish };
}

class ElementStub extends EventTarget {
  children: ElementStub[] = [];
  title = '';
  value = '';
  textContent = '';
  open = false;
  disabled = false;
  classList = { add() {}, toggle() {}, contains: () => false };
  style = { backgroundColor: '' };
  append(...children: ElementStub[]) { this.children.push(...children); }
  appendChild(child: ElementStub) { this.append(child); }
  replaceChildren = vi.fn((...children: ElementStub[]) => { this.children = children; });
  querySelectorAll() { return this.children; }
  click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
}

async function popup() {
  const { store, publish } = storage();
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
  const settings = new TagSettings();
  settings.start();
  const swatch = (index: number) => rows.children[index]!.children[1]!.children[1]!;
  await vi.waitFor(() => expect(swatch(0).title).toBe('#AAAAAA'));
  rows.replaceChildren.mockClear();
  const select = (color: string | null) => {
    swatch(0).click();
    expect(dialog.open).toBe(true);
    if (color) dialog.children[1]!.children[1]!.children[0]!.value = color;
    dialog.children[2]!.children[color ? 2 : 0]!.click();
  };
  return { rows, dialog, settings, send, select, swatch, replies, publish, notice: element('tagNotice') };
}

afterEach(() => vi.unstubAllGlobals());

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
    rows.children[1]!.children[0]!.children[2]!.click();
    expect(swatch(1).disabled).toBe(true);
    swatch(0).click();
    replies[2]!({ ok: true, data: { kind: 'confirm', count: 20, confirmation: 'test' } });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dialog.children[1]!.children[1]!.children[0]!.value).toBe('#0000FF');
    dialog.close();
    await vi.waitFor(() => expect(dialog.open).toBe(true));
    expect(swatch(1).disabled).toBe(false);
    settings.stop();
  });

  it('updates only changed chips from sync or local fallback and follows sync recovery', async () => {
    const { store, listeners, local, publish } = storage();
    vi.stubGlobal('chrome', { storage: store });
    const chips = ['a', 'b'].map(tag => ({
      dataset: { gttColorTag: tag }, classList: { toggle: vi.fn() }, style: { setProperty: vi.fn() },
    }));
    const query = vi.fn(() => chips);
    vi.stubGlobal('document', { querySelectorAll: query });
    vi.stubGlobal('CSS', { escape: (name: string) => name });
    const stop = watchTagColors();
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce());
    const [a, b] = chips.map(chip => chip.style.setProperty.mockClear());
    publish('#112233');
    expect(query).toHaveBeenLastCalledWith('[data-gtt-color-tag="a"]');
    expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#112233');
    expect(store.sync.get).toHaveBeenCalledOnce();
    publish('#FF0000', 'local');
    publish('#0000FF');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#FF0000');
    expect(a).not.toHaveBeenCalledWith('--gtt-tag-bg', '#0000FF');
    delete local[key];
    delete local[key + '_pending'];
    for (const fn of listeners) fn({ [key + '_pending']: { oldValue: 'set' } }, 'local');
    await vi.waitFor(() => expect(a).toHaveBeenCalledWith('--gtt-tag-bg', '#0000FF'));
    expect(b).not.toHaveBeenCalled();
    stop();
    expect(listeners.size).toBe(0);
  });
});
