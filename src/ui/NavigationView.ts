import { t } from '../i18n/i18n';
import type { NativeNavigationAnchor } from '../integration/NativeNavigationBridge';
import type { ThemeAdapter } from '../integration/ThemeAdapter';
import { TAB_IDS, type TabId, type TabPreference } from '../settings/tabs';
import { bindTabReorder, dragGripIcon, tabIcon } from './tabReorder';

/** All sidebar buttons belong to a single list outside Google's managed menu. */
export class NavigationView {
  readonly element = document.createElement('div');
  private readonly buttons = new Map<TabId, HTMLButtonElement>();
  private readonly detachTheme: () => void;

  constructor(
    anchor: NativeNavigationAnchor,
    theme: ThemeAdapter,
    select: (id: TabId) => void,
    reorder: (from: TabId, to: TabId) => void,
  ) {
    this.element.className = 'gtt-nav-list';
    this.element.dataset.gttNavList = '';
    this.element.setAttribute('role', 'group');
    this.copyMetrics(anchor);
    for (const id of TAB_IDS) {
      const row = document.createElement('div');
      row.className = 'gtt-nav-row';
      row.dataset.gttTabId = id;

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gtt-nav-item';
      button.dataset.gttNavItem = id;
      button.dataset.gttTabDrag = '';
      button.draggable = true;
      const icon = document.createElement('span');
      icon.className = 'gtt-nav-icon';
      icon.append(tabIcon(id));
      const name = document.createElement('span');
      name.className = 'gtt-nav-label';
      button.append(icon, name);
      button.addEventListener('click', () => select(id));
      this.buttons.set(id, button);

      const grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'gtt-nav-grip';
      grip.dataset.gttTabGrip = '';
      grip.draggable = true;
      grip.append(dragGripIcon());
      row.append(button, grip);
      this.element.append(row);
    }
    bindTabReorder(this.element, reorder);
    this.element.addEventListener('click', event => event.stopPropagation());
    this.element.addEventListener('keydown', event => {
      event.stopPropagation();
      if (!(event.target instanceof HTMLButtonElement) || !event.target.hasAttribute('data-gtt-nav-item')) return;
      const buttons = Array.from(this.element.querySelectorAll<HTMLButtonElement>(
        '.gtt-nav-row:not([hidden]) > .gtt-nav-item',
      ));
      const index = buttons.indexOf(event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
        event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null;
      if (next === null) return;
      event.preventDefault();
      buttons[(next + buttons.length) % buttons.length]?.focus();
    });
    this.refreshLocale();
    this.detachTheme = theme.attach(this.element);
  }

  isIntact(): boolean {
    return this.element.isConnected && Array.from(this.buttons.values()).every(button =>
      button.parentElement?.parentElement === this.element);
  }

  dispose(): void {
    this.detachTheme();
    this.element.remove();
  }

  refreshLocale(): void {
    this.element.setAttribute('aria-label', t('nav.label'));
    for (const [id, button] of this.buttons) {
      const name = t(`nav.tab.${id}`);
      button.title = name;
      button.setAttribute('aria-label', name);
      button.querySelector('.gtt-nav-label')!.textContent = name;
      const grip = button.nextElementSibling as HTMLButtonElement;
      grip.title = t('nav.reorder', { name });
      grip.setAttribute('aria-label', grip.title);
    }
  }

  render(tabs: readonly TabPreference[], selected: TabId | null): void {
    tabs.forEach(({ id, visible }, index) => {
      const button = this.buttons.get(id)!;
      const row = button.parentElement!;
      if (row.hidden === visible) row.hidden = !visible;
      if (row !== this.element.children[index]) {
        this.element.insertBefore(row, this.element.children[index] ?? null);
      }
      const active = id === selected;
      if (button.getAttribute('aria-current') === String(active)) return;
      button.setAttribute('aria-current', String(active));
      button.classList.toggle('gtt-nav-item-active', active);
      if (id === 'starred') button.querySelector('.gtt-nav-icon')!.replaceChildren(tabIcon(id, active));
    });
  }

  private copyMetrics({ anchorButton, anchorLabel }: NativeNavigationAnchor): void {
    const list = anchorButton.closest<HTMLElement>('ul, [role="menu"], [role="tablist"]');
    if (list) {
      const style = window.getComputedStyle(list);
      this.element.style.padding = style.padding;
    }
    const row = anchorButton.getBoundingClientRect();
    const icon = anchorButton.querySelector('i,svg')?.getBoundingClientRect();
    const style = this.element.style;
    const label = window.getComputedStyle(anchorLabel);
    if (row.height >= 24) style.setProperty('--gtt-nav-height', `${row.height}px`);
    if (icon && icon.width > 0) {
      const gap = anchorLabel.getBoundingClientRect().left - icon.right;
      if (gap >= 4 && gap <= 36) style.setProperty('--gtt-nav-gap', `${gap}px`);
      style.setProperty('--gtt-nav-indent', `${Math.max(0, icon.left - row.left)}px`);
    }
    style.fontFamily = label.fontFamily;
    style.fontSize = label.fontSize;
    style.lineHeight = label.lineHeight;
    style.letterSpacing = label.letterSpacing;
  }
}
