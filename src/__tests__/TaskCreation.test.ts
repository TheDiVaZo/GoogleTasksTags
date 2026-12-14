import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';

const item: TaskItem = {
  id: btoa('queued-task').replace(/=+$/, ''), listId: 'work', listTitle: 'Work',
  title: 'Same title', notes: '', displayNotes: '', tags: [], position: '1', status: 'needsAction', starred: true,
  webViewLink: 'https://tasks.google.com/task/link-id?hl=en',
};

function nativeCard(taskId: string, starred = false) {
  const click = vi.fn();
  const button = {
    click, matches: () => false, closest: () => null,
    getAttribute: (key: string) => key === 'aria-label' ? 'Star' : key === 'aria-pressed' ? String(starred) : null,
  };
  const card = { dataset: { taskId }, querySelectorAll: () => [button] } as unknown as HTMLElement;
  return { click, card };
}

describe('deferred stars', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the optimistic star across refreshes, then clicks once when the exact button appears', () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const dom = new DomBridge();
    const { click, card } = nativeCard('queued-task');
    const unrelated = nativeCard('another-id');
    dom.queueCreatedStar(item);
    expect(dom.collectStarredTaskIds().has(item.id)).toBe(true);
    expect(dom.syncNativeStar(unrelated.card)).toBe(false);
    expect(unrelated.click).not.toHaveBeenCalled();
    const checkbox = {
      closest: () => null, click: vi.fn(),
      getAttribute: (key: string) => key === 'jsname' ? 'vR0ALe' : 'Complete Star project',
    };
    const loading = { dataset: card.dataset, querySelectorAll: () => [checkbox] } as unknown as HTMLElement;
    expect(dom.syncNativeStar(loading)).toBe(true);
    expect(checkbox.click).not.toHaveBeenCalled();
    expect(dom.editorStar(item)).toBe(true);
    expect(dom.syncNativeStar(card)).toBe(true);
    dom.syncNativeStar(card);
    expect(click).toHaveBeenCalledOnce();
    expect(dom.collectStarredTaskIds().size).toBe(0);
  });

  it('accepts a web link ID and leaves a star already set by Google untouched', () => {
    const dom = new DomBridge();
    dom.queueCreatedStar(item);
    const { card, click } = nativeCard('link-id', true);
    expect(dom.syncNativeStar(card)).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(dom.cancelPendingStar(item.id)).toBe(false);
  });

  it('cancels on unstar or page exit without clicking a similarly named task', () => {
    const dom = new DomBridge();
    const { card, click } = nativeCard('queued-task');
    dom.queueCreatedStar(item);
    expect(dom.toggleStarInDom(item.id, item.title)).toEqual({ ok: true, nextValue: false });
    dom.syncNativeStar(card);
    dom.queueCreatedStar(item);
    expect(dom.setEditorStar(item, false)).toEqual({ ok: true, nextValue: false });
    dom.syncNativeStar(card);
    dom.queueCreatedStar(item);
    dom.clearPendingStars();
    dom.syncNativeStar(card);
    expect(click).not.toHaveBeenCalled();
  });
});
