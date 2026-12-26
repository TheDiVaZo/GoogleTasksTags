import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeTagOrder, moveTag, orderedTags, parseTagOrder, TAG_ORDER_KEY } from '../settings/tagOrder';
import { CACHE_KEY } from '../settings/SettingsRepository';
import { TagOrderStore } from '../settings/TagOrderStore';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

describe('shared tag order', () => {
  it('uses the same alphabetical order for different sources, keeping names case-sensitive', () => {
    const names = ['work', 'Work', 'a', 'work', 'z'];
    const sorted = orderedTags(names, []);
    expect(sorted).toEqual(orderedTags([...names].reverse(), []));
    expect(sorted[0]).toBe('a');
    expect(new Set(sorted)).toEqual(new Set(names));
    expect(parseTagOrder([' a ', 'a', 'A', 1, 'bad tag', null, 'задача-1', '__proto__']))
      .toEqual(['a', 'A', 'задача-1', '__proto__']);
    expect(parseTagOrder({})).toEqual([]);
  });

  it('moves a filtered column in the full order without moving hidden tags relative to each other', () => {
    const all = ['A', 'B', 'C', 'D', 'E'];
    const visible = ['A', 'C', 'E'];
    const left = moveTag([], 'E', 'A', all);
    expect(left).toEqual(['E', 'A', 'B', 'C', 'D']);
    expect(orderedTags(visible, left)).toEqual(['E', 'A', 'C']);
    const right = moveTag(left, 'E', 'C', visible);
    expect(right).toEqual(['A', 'B', 'C', 'E', 'D']);
    expect(orderedTags(visible, right)).toEqual(visible);
  });

  it('moves both ways and restores temporarily absent tags in their original slots', () => {
    const order = moveTag([], 'work', 'home', ['study', 'home', 'work']);
    expect(order).toEqual(['work', 'home', 'study']);
    expect(orderedTags(['study', 'work', 'added'], order)).toEqual(['work', 'study', 'added']);
    expect(orderedTags(['study', 'home', 'work'], order)).toEqual(order);
    expect(moveTag(order, 'work', 'study', ['work', 'study'])).toEqual(['home', 'study', 'work']);
    expect(moveTag(order, 'unknown', 'work', [])).toEqual(order);
    expect(changeTagOrder(order, 'work', 'office', false)).toEqual(['office', 'home', 'study']);
    expect(changeTagOrder(order, 'work', 'study', true)).toEqual(['home', 'study']);
    expect(changeTagOrder(order, 'home', null, false)).toEqual(['work', 'study']);
    expect(changeTagOrder([], 'work', 'office', false)).toEqual([]);
  });
});

type Listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

function setup(initial: string[] = []) {
  const listeners = new Set<Listener>();
  const replies: ((value: BackgroundResponse<string[]>) => void)[] = [];
  const send = vi.fn((_request: BackgroundRequest) =>
    new Promise<BackgroundResponse<string[]>>(resolve => replies.push(resolve)));
  const cache = (order?: string[]) => ({ owner: null, source: 'restore', values: { [TAG_ORDER_KEY]: order } });
  const get = vi.fn(async () => ({ [CACHE_KEY]: cache(initial) }));
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: send },
    storage: {
      local: { get },
      onChanged: {
        addListener: (listener: Listener) => listeners.add(listener),
        removeListener: (listener: Listener) => listeners.delete(listener),
      },
    },
  });
  const publish = (next?: string[]) => {
    for (const listener of listeners) listener({ [CACHE_KEY]: { newValue: cache(next) } }, 'local');
  };
  const changed = vi.fn();
  return { store: new TagOrderStore(changed), changed, listeners, replies, send, publish, get };
}

afterEach(() => vi.unstubAllGlobals());

describe('tag order in an open page or popup', () => {
  const names = ['a', 'b', 'c'];

  it('recovers the stored order after a transient failure on startup', async () => {
    const { store, get } = setup(['c', 'b', 'a']);
    get.mockRejectedValueOnce(new Error('unavailable'));
    await store.start();
    expect(store.sorted(names)).toEqual(['c', 'b', 'a']);
    expect(get).toHaveBeenCalledTimes(2);
    store.stop();
  });

  it('applies cross-tab changes and a remote reset even during startup, then stops listening', async () => {
    const { store, publish, changed, listeners } = setup(['c', 'a', 'b']);
    const starting = store.start();
    publish(['b', 'a', 'c']);
    await starting;
    expect(store.sorted(names)).toEqual(['b', 'a', 'c']);
    expect(store.custom).toBe(true);
    publish(['b', 'a', 'c']);
    expect(changed).toHaveBeenCalledOnce();
    publish();
    expect(store.custom).toBe(false);
    expect(store.sorted(names)).toEqual(names);
    store.stop();
    expect(listeners.size).toBe(0);
  });

  it('updates immediately and ignores stale acknowledgements during rapid keyboard moves', async () => {
    const { store, publish, send, replies, changed } = setup();
    await store.start();
    const first = store.move('c', 'b', names);
    expect(store.sorted(names)).toEqual(['a', 'c', 'b']);
    const second = store.move('c', 'a', store.sorted(names));
    expect(store.sorted(names)).toEqual(['c', 'a', 'b']);
    expect(send).toHaveBeenNthCalledWith(1, { type: 'MOVE_TAG', from: 'c', to: 'b', names });
    expect(send).toHaveBeenCalledTimes(2);
    publish(['a', 'c', 'b']);
    replies[0]!({ ok: true, data: ['a', 'c', 'b'] });
    await first;
    expect(store.sorted(names)).toEqual(['c', 'a', 'b']);
    replies[1]!({ ok: true, data: ['c', 'a', 'b'] });
    await second;
    expect(changed).toHaveBeenCalledTimes(2);
    const reset = store.reset();
    expect(store.sorted(names)).toEqual(names);
    expect(send).toHaveBeenLastCalledWith({ type: 'RESET_TAG_ORDER' });
    replies[2]!({ ok: true, data: [] });
    await reset;
    store.stop();
  });

  it('rolls back a rejected move to the latest confirmed order and skips invalid moves', async () => {
    const { store, publish, replies, send } = setup(['b', 'a', 'c']);
    await store.start();
    await store.move('a', 'a', names);
    await store.move('a', 'missing', names);
    expect(send).not.toHaveBeenCalled();
    const moving = store.move('b', 'c', names);
    publish(['b', 'c', 'a']);
    replies[0]!({ ok: false, error: 'Unavailable' });
    await expect(moving).rejects.toThrow();
    expect(store.sorted(names)).toEqual(['b', 'c', 'a']);
    store.stop();
  });
});
