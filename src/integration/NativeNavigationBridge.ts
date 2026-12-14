import type { NativeTabId } from '../settings/tabs';
import { simulateUserClick } from './DomBridge';
import { isHiddenNativeRegion } from './NativeVisibility';

const HIDDEN = 'data-gtt-native-nav-hidden';
const CURRENT = '[aria-current="true"], [aria-current="page"], [aria-selected="true"]';
const EXCLUDED = [
  '.gtt-root', '[data-gtt-nav-list]', '[data-gtt-nav-item]', '[data-gtt-tab-id]', '[data-gtt-tags-section]',
  '[role="listbox"]', '[role="option"]', '[data-list-type="MULTI_SELECT"]', '[data-is-fab="true"]',
  '[data-task-list-id]:not([data-task-list-id=""])',
].join(',');
const LABELS = new Map<string, NativeTabId>([
  ['все задачи', 'all'], ['all tasks', 'all'],
  ['помеченные', 'starred'], ['избранные', 'starred'], ['starred', 'starred'],
]);

export interface NativeNavigationAnchor {
  sidebar: HTMLElement;
  /** Insert the extension navigation after this element, outside Google's managed menu. */
  menu: HTMLElement;
  anchorButton: HTMLElement;
  anchorLabel: HTMLElement;
}

interface Binding extends NativeNavigationAnchor {
  buttons: Record<NativeTabId, HTMLElement>;
  hideTargets: HTMLElement[];
}

function identify(button: HTMLElement, sidebar: HTMLElement): NativeTabId | undefined {
  // On Starred, Google sets data-task-list-id="~starred" on the entire page.
  // Only descendants of the drawer can disqualify a navigation button.
  const excluded = button.closest(EXCLUDED);
  if (excluded && excluded !== sidebar && sidebar.contains(excluded)) return;
  if (button.hasAttribute('aria-expanded')) return;
  const name = button.getAttribute('jsname');
  if (name === 'zTETae') return 'all';
  if (name === 'igjuKf') return 'starred';

  // Google can put icon ligatures and counters next to the translated label.
  for (const text of [button.getAttribute('aria-label'), button.textContent]) {
    const id = LABELS.get(text?.trim().toLowerCase() ?? '');
    if (id) return id;
  }
  for (const span of button.querySelectorAll('span')) {
    const id = LABELS.get(span.textContent.trim().toLowerCase());
    if (id) return id;
  }
}

function rowOf(button: HTMLElement): HTMLElement {
  const parent = button.parentElement;
  return parent?.tagName === 'LI' && parent.childElementCount === 1 ? parent : button;
}

function findBinding(sidebar: HTMLElement): Binding | null {
  const buttons: Partial<Record<NativeTabId, HTMLElement>> = {};
  const candidates = sidebar.querySelectorAll<HTMLElement>(
    '[role="menuitem"], [role="tab"], [role="button"], button, a',
  );
  for (const button of candidates) {
    const id = identify(button, sidebar);
    if (id) buttons[id] = button;
    if (buttons.all && buttons.starred) break;
  }
  const { all, starred } = buttons;
  if (!all || !starred) return null;

  const allRow = rowOf(all);
  const starRow = rowOf(starred);
  const list = allRow.parentElement;
  if (!list || list !== starRow.parentElement) return null;

  // Wiz owns the <ul> and may rebuild it. Prefer its single-child wrapper as
  // the insertion point, but never hide the wrapper or unrelated siblings.
  const isMenu = list !== sidebar && list.matches('ul, [role="menu"], [role="tablist"]');
  const wrapper = list.parentElement;
  const insertionPoint = wrapper && wrapper !== sidebar && wrapper.childElementCount === 1 ? wrapper : list;
  return {
    sidebar, menu: isMenu ? insertionPoint : starRow, buttons: { all, starred },
    anchorButton: starred,
    anchorLabel: starred.querySelector<HTMLElement>('[jsname="K4r5Ff"]') ?? starred,
    hideTargets: isMenu && list.childElementCount === 2 ? [list] : [allRow, starRow],
  };
}

/** The extension never removes or replaces native controls. They remain clickable while hidden. */
export class NativeNavigationBridge {
  private binding: Binding | null = null;
  private hidden = false;

  locate(): NativeNavigationAnchor | null {
    if (this.isMounted()) return this.binding;
    this.restore();
    this.binding = this.latestBinding();
    return this.binding;
  }

  current(): NativeTabId | null {
    const buttons = this.buttons();
    if (!buttons) return null;
    const all = buttons.all.matches(CURRENT);
    const starred = buttons.starred.matches(CURRENT);
    return all === starred ? null : all ? 'all' : 'starred';
  }

  activate(id: NativeTabId): boolean {
    const target = this.buttons()?.[id];
    if (!target || target.matches(CURRENT)) return false;
    simulateUserClick(target);
    return true;
  }

  hide(): boolean {
    if (!this.binding || !this.isMounted()) return false;
    for (const target of this.binding.hideTargets) target.toggleAttribute(HIDDEN, true);
    this.hidden = true;
    return true;
  }

  restore(): void {
    // Include detached originals as well as any copies Google may have made.
    for (const target of this.binding?.hideTargets ?? []) target.removeAttribute(HIDDEN);
    for (const target of document.querySelectorAll(`[${HIDDEN}]`)) target.removeAttribute(HIDDEN);
    this.binding = null;
    this.hidden = false;
  }

  isMounted(): boolean {
    const binding = this.binding;
    if (!binding || !binding.menu.isConnected) return false;
    const live = this.latestBinding();
    return !!live && live.menu === binding.menu &&
      live.buttons.all === binding.buttons.all && live.buttons.starred === binding.buttons.starred &&
      live.hideTargets.length === binding.hideTargets.length &&
      live.hideTargets.every((node, i) =>
        node === binding.hideTargets[i] && (!this.hidden || node.hasAttribute(HIDDEN)));
  }

  private buttons(): Binding['buttons'] | undefined {
    // Navigation checks the binding once per frame. Reuse the nodes for
    // selection reads and clicks, even while the menu is hidden.
    const buttons = this.binding?.buttons;
    if (buttons?.all.isConnected && buttons.starred.isConnected) return buttons;
    return this.latestBinding()?.buttons;
  }

  private latestBinding(): Binding | null {
    // Google collapses the drawer with visibility:hidden. Keep its controls
    // mounted, but prefer a visible replacement during a view change.
    const navs = document.querySelectorAll<HTMLElement>('nav, [role="navigation"]');
    let collapsed: Binding | null = null;
    for (const nav of Array.from(navs).reverse()) {
      if (nav.closest('[data-gtt-nav-list]') || isHiddenNativeRegion(nav)) continue;
      const binding = findBinding(nav);
      if (!binding) continue;
      if (nav.checkVisibility({ checkVisibilityCSS: true })) return binding;
      collapsed ??= binding;
    }
    return collapsed;
  }
}
