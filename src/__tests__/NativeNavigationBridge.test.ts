import { afterEach, describe, expect, it, vi } from 'vitest';
import { simulateUserClick } from '../integration/DomBridge';
import { NativeNavigationBridge } from '../integration/NativeNavigationBridge';

vi.mock('../integration/DomBridge', () => ({ simulateUserClick: vi.fn() }));

const marker = 'data-gtt-native-nav-hidden';

function element(tagName: string) {
  const attrs = new Map<string, string>();
  return {
    tagName, attrs, isConnected: true,
    hasAttribute: (key: string) => attrs.has(key),
    getAttribute: (key: string) => attrs.get(key) ?? null,
    removeAttribute: (key: string) => attrs.delete(key),
    toggleAttribute: (key: string, value: boolean) => value ? attrs.set(key, '') : attrs.delete(key),
  };
}

function drawer() {
  const dialog = {
    visible: false,
    checkVisibility: () => dialog.visible,
  };
  const overlay = {
    matches: () => false,
    querySelector: (selector: string) => selector.includes('[aria-modal="true"]') ? dialog : null,
  };
  const page = {
    ...element('C-WIZ'),
    parentElement: { children: [overlay] },
    querySelector: (selector: string): object | null => selector.includes('[role="navigation"]') ? sidebar : null,
    dialog,
  };
  const wrapper = { ...element('DIV'), childElementCount: 1 };
  const menu = {
    ...element('UL'), childElementCount: 2, parentElement: wrapper,
    matches: (selector: string) => selector.includes('ul'),
  };
  function button(textContent: string, jsname?: string) {
    const row = element('LI');
    if (jsname) row.attrs.set('jsname', jsname);
    return {
      ...row, textContent, parentElement: menu,
      matches: (selector: string) => selector.includes(`[aria-current="${row.attrs.get('aria-current')}"]`),
      closest: (selector: string): object | null =>
        selector.includes('[data-task-list-id]') && page.attrs.get('data-task-list-id') ? page : null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }
  const create = button('Create');
  const list = button('All tasks');
  list.closest = selector => selector.includes('[role="listbox"]') ? menu : null;
  const all = button('task_altВсе задачи', 'zTETae');
  const starred = button('starПомеченные', 'igjuKf');
  all.attrs.set('aria-current', 'page');
  const sidebar = {
    ...element('DIV'), checkVisibility: () => true,
    closest(selector: string): object | null {
      if (selector.includes('[hidden]') && page.hasAttribute('hidden')) return page;
      if (selector.includes('[inert]') && page.hasAttribute('inert')) return page;
      if (!selector.includes('[aria-hidden="true"]')) return null;
      if (this.attrs.get('aria-hidden') === 'true') return this;
      return page.attrs.get('aria-hidden') === 'true' ? page : null;
    },
    contains: (node: object) => node !== page,
    querySelector: () => null,
    querySelectorAll: () => [create, list, all, starred],
  };
  return { page, wrapper, menu, sidebar, all, starred, create, list };
}

function setup() {
  const first = drawer();
  const drawers = [first];
  vi.stubGlobal('document', {
    querySelectorAll: (selector: string) => selector.includes(marker)
      ? drawers.flatMap(group => Object.values(group).filter(item => item.hasAttribute(marker)))
      : drawers.map(group => group.sidebar),
  });
  return { bridge: new NativeNavigationBridge(), drawers, ...first };
}

describe('native navigation bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('mounts outside the managed list and can switch native tabs while the menu is hidden', () => {
    const { bridge, wrapper, menu, all, starred } = setup();
    expect(bridge.locate()?.menu).toBe(wrapper);
    expect(menu.hasAttribute(marker)).toBe(false);
    bridge.hide();
    expect(menu.hasAttribute(marker)).toBe(true);
    expect(bridge.isMounted()).toBe(true);
    expect(bridge.current()).toBe('all');
    expect(bridge.activate('all')).toBe(false);
    expect(bridge.activate('starred')).toBe(true);
    expect(simulateUserClick).toHaveBeenCalledExactlyOnceWith(starred);
    all.attrs.set('aria-current', 'false');
    starred.attrs.set('aria-current', 'true');
    expect(bridge.current()).toBe('starred');
    bridge.restore();
    expect(menu.hasAttribute(marker)).toBe(false);
    expect(all.attrs.get('aria-current')).toBe('false');
  });

  it('keeps the menu mounted while Google masks the page behind the Create dialog', () => {
    const { bridge, page, menu } = setup();
    const anchor = bridge.locate();
    expect(bridge.hide()).toBe(true);
    page.dialog.visible = true;
    page.attrs.set('aria-hidden', 'true');
    expect(bridge.isMounted()).toBe(true);
    expect(bridge.locate()).toBe(anchor);
    expect(menu.hasAttribute(marker)).toBe(true);
    expect(page.attrs.get('aria-hidden')).toBe('true');
    page.attrs.delete('aria-hidden');
    page.dialog.visible = false;
    expect(bridge.locate()).toBe(anchor);
    expect(bridge.current()).toBe('all');
  });

  it('rejects an inactive page or drawer even when a dialog exists', () => {
    const { bridge, page, sidebar } = setup();
    page.attrs.set('aria-hidden', 'true');
    expect(bridge.locate()).toBeNull();
    page.dialog.visible = true;
    sidebar.attrs.set('aria-hidden', 'true');
    expect(bridge.locate()).toBeNull();
    sidebar.attrs.delete('aria-hidden');
    for (const attr of ['hidden', 'inert']) {
      page.attrs.set(attr, '');
      expect(bridge.locate()).toBeNull();
      page.attrs.delete(attr);
    }
  });

  it('keeps the same menu when the outer Google page switches to ~starred and back', () => {
    const { bridge, page, all, starred, menu } = setup();
    page.attrs.set('data-task-list-id', '');
    const anchor = bridge.locate();
    bridge.hide();
    page.attrs.set('data-task-list-id', '~starred');
    all.attrs.set('aria-current', 'false');
    starred.attrs.set('aria-current', 'true');
    expect(bridge.isMounted()).toBe(true);
    expect(bridge.locate()).toBe(anchor);
    expect(bridge.current()).toBe('starred');
    expect(menu.hasAttribute(marker)).toBe(true);
    expect(bridge.activate('all')).toBe(true);
    expect(simulateUserClick).toHaveBeenCalledExactlyOnceWith(all);
    page.attrs.set('data-task-list-id', '');
    all.attrs.set('aria-current', 'true');
    starred.attrs.set('aria-current', 'false');
    expect(bridge.isMounted()).toBe(true);
    expect(bridge.current()).toBe('all');
  });

  it('finds navigation on a direct Starred load and still ignores list options inside the drawer', () => {
    const { bridge, page, all, starred, menu } = setup();
    page.attrs.set('data-task-list-id', '~starred');
    all.attrs.set('aria-current', 'false');
    starred.attrs.set('aria-current', 'true');
    expect(bridge.locate()).not.toBeNull();
    expect(bridge.current()).toBe('starred');
    all.closest = selector => selector.includes('[data-task-list-id]') ? menu : null;
    expect(bridge.locate()).toBeNull();
  });

  it('recognizes localized labels while leaving list options and extra actions visible', () => {
    const { bridge, menu, all, starred, create, list } = setup();
    all.attrs.delete('jsname');
    starred.attrs.delete('jsname');
    all.textContent = 'Все задачи';
    starred.attrs.set('aria-label', 'Starred');
    menu.childElementCount = 4;
    bridge.locate();
    bridge.hide();
    expect([menu, create, list, all, starred].map(el => el.hasAttribute(marker)))
      .toEqual([false, false, false, true, true]);
    starred.attrs.delete('aria-label');
    starred.textContent = 'Create';
    expect(bridge.isMounted()).toBe(false);
    expect(bridge.locate()).toBeNull();
    expect(starred.hasAttribute(marker)).toBe(false);
    expect(bridge.activate('starred')).toBe(false);
  });

  it('keeps a collapsed drawer mounted and prefers a visible drawer over a stale copy', () => {
    const { bridge, drawers, sidebar } = setup();
    sidebar.checkVisibility = () => false;
    expect(bridge.locate()?.sidebar).toBe(sidebar);
    bridge.hide();
    expect(bridge.isMounted()).toBe(true);
    const visible = drawer();
    drawers.unshift(visible);
    expect(bridge.locate()?.sidebar).toBe(visible.sidebar);
    expect(bridge.isMounted()).toBe(true);
  });

  it('rebinds to a replacement drawer and releases copied markers on remount', () => {
    const { bridge, drawers, menu } = setup();
    bridge.locate();
    bridge.hide();
    const next = drawer();
    next.menu.toggleAttribute(marker, true);
    drawers.push(next);
    expect(bridge.isMounted()).toBe(false);
    expect(bridge.locate()?.sidebar).toBe(next.sidebar);
    expect(menu.hasAttribute(marker)).toBe(false);
    expect(next.menu.hasAttribute(marker)).toBe(false);
    bridge.hide();
    bridge.activate('starred');
    expect(simulateUserClick).toHaveBeenCalledExactlyOnceWith(next.starred);
  });
});
