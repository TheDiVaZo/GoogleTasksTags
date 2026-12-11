import type { ExtensionTab } from '../shared/types';
import type { ThemeAdapter } from './ThemeAdapter';
import { Icons } from '../ui/icons';

const STARRED_LABELS = new Set(['помеченные', 'starred', 'избранные']);
const ALL_TASKS_LABELS = new Set(['все задачи', 'all tasks']);

interface NavAnchor {
  anchorRow: HTMLElement;
  anchorButton: HTMLElement;
  sidebarContainer: HTMLElement;
}

/**
 * Integrates "Фильтр задач" and "Задачи по тегам" directly into Google Tasks'
 * left navigation sidebar, mirroring native styles, hover states, and active styling,
 * while remaining resilient to SPA re-renders without duplicating elements or handlers.
 */
export class Navigation {
  private activeTab: ExtensionTab = null;
  private observer: MutationObserver | null = null;
  private sidebarClickAbort: AbortController | null = null;
  private attachedSidebar: HTMLElement | null = null;
  private searchNavBtn: HTMLButtonElement | null = null;
  private tagsNavBtn: HTMLButtonElement | null = null;
  private themeDetachers: Array<() => void> = [];
  private started = false;

  constructor(
    private readonly onTabChange: (tab: ExtensionTab) => void,
    private readonly themeAdapter?: ThemeAdapter,
  ) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.ensureMounted();

    this.observer = new MutationObserver(() => {
      if (!this.isNavMounted()) {
        this.ensureMounted();
      }
    });
    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.observer?.disconnect();
    this.observer = null;
    this.sidebarClickAbort?.abort();
    this.sidebarClickAbort = null;
    this.attachedSidebar = null;

    this.detachNavThemes();
    document.querySelectorAll('[data-gtt-nav-item]').forEach((el) => el.remove());
    this.searchNavBtn = null;
    this.tagsNavBtn = null;
    this.setNativeActiveDimmed(false);
  }

  getActiveTab(): ExtensionTab {
    return this.activeTab;
  }

  setActiveTab(tab: ExtensionTab, notify = true): void {
    if (this.activeTab === tab) {
      return;
    }
    this.activeTab = tab;
    this.updateButtonStates();
    this.setNativeActiveDimmed(tab !== null);
    if (notify) {
      this.onTabChange(tab);
    }
  }

  /**
   * Locates the native main workspace element that hosts Google Tasks boards.
   */
  findMainWorkspace(): HTMLElement | null {
    const mains = document.querySelectorAll<HTMLElement>('main, [role="main"]');
    for (const main of mains) {
      if (main.closest('.gtt-root')) {
        continue;
      }
      const rect = main.getBoundingClientRect();
      if (rect.width > 200 && rect.height > 150) {
        return main;
      }
    }

    // Fallback: locate sibling next to sidebar container
    if (this.attachedSidebar) {
      let current: HTMLElement | null = this.attachedSidebar;
      while (current && current.parentElement && current.parentElement !== document.body) {
        const parent: HTMLElement = current.parentElement;
        const siblings = Array.from(parent.children) as HTMLElement[];
        for (const sibling of siblings) {
          if (sibling === current || sibling.contains(this.attachedSidebar)) {
            continue;
          }
          const rect = sibling.getBoundingClientRect();
          if (rect.width > 300 && rect.height > 200) {
            return sibling;
          }
        }
        current = parent;
      }
    }

    return null;
  }

  private isNavMounted(): boolean {
    return Boolean(
      this.searchNavBtn?.isConnected &&
        this.tagsNavBtn?.isConnected &&
        document.querySelector('[data-gtt-nav-item="search"]') &&
        document.querySelector('[data-gtt-nav-item="tags"]'),
    );
  }

  private ensureMounted(): void {
    if (this.isNavMounted()) {
      return;
    }

    const anchor = this.findNavAnchor();
    if (!anchor) {
      return;
    }

    // Remove any stale duplicates before inserting cleanly
    this.detachNavThemes();
    document.querySelectorAll('[data-gtt-nav-item]').forEach((el) => el.remove());

    const metrics = window.getComputedStyle(anchor.anchorButton);

    const searchBtn = this.createNavItem('search', 'Фильтр задач', Icons.filterSearch(20), metrics);
    const tagsBtn = this.createNavItem('tags', 'Задачи по тегам', Icons.labelTag(20), metrics);

    const parent = anchor.anchorRow.parentElement;
    if (!parent) {
      return;
    }

    anchor.anchorRow.insertAdjacentElement('afterend', tagsBtn);
    anchor.anchorRow.insertAdjacentElement('afterend', searchBtn);

    if (this.themeAdapter) {
      this.themeDetachers.push(this.themeAdapter.attach(searchBtn));
      this.themeDetachers.push(this.themeAdapter.attach(tagsBtn));
    }

    this.searchNavBtn = searchBtn;
    this.tagsNavBtn = tagsBtn;
    this.updateButtonStates();
    this.setNativeActiveDimmed(this.activeTab !== null);

    this.bindSidebarNativeClicks(anchor.sidebarContainer);
  }

  private detachNavThemes(): void {
    for (const detach of this.themeDetachers) {
      detach();
    }
    this.themeDetachers = [];
  }

  private createNavItem(
    tab: 'search' | 'tags',
    label: string,
    icon: SVGSVGElement,
    referenceMetrics: CSSStyleDeclaration,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gtt-nav-item';
    btn.dataset.gttNavItem = tab;
    btn.setAttribute('aria-label', label);

    // Mirror host font and sizing metrics so tabs match native Google Tasks items seamlessly
    if (referenceMetrics.fontFamily) {
      btn.style.fontFamily = referenceMetrics.fontFamily;
    }
    if (referenceMetrics.fontSize) {
      btn.style.fontSize = referenceMetrics.fontSize;
    }
    if (referenceMetrics.height && parseFloat(referenceMetrics.height) >= 28) {
      btn.style.minHeight = referenceMetrics.height;
    }
    if (referenceMetrics.borderRadius && referenceMetrics.borderRadius !== '0px') {
      btn.style.borderRadius = referenceMetrics.borderRadius;
    }

    const iconSlot = document.createElement('span');
    iconSlot.className = 'gtt-nav-icon';
    iconSlot.appendChild(icon);

    const labelSlot = document.createElement('span');
    labelSlot.className = 'gtt-nav-label';
    labelSlot.textContent = label;

    btn.appendChild(iconSlot);
    btn.appendChild(labelSlot);

    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveTab(tab, true);
    });

    return btn;
  }

  private updateButtonStates(): void {
    if (this.searchNavBtn) {
      const active = this.activeTab === 'search';
      this.searchNavBtn.classList.toggle('gtt-nav-item-active', active);
      this.searchNavBtn.setAttribute('aria-current', active ? 'page' : 'false');
    }
    if (this.tagsNavBtn) {
      const active = this.activeTab === 'tags';
      this.tagsNavBtn.classList.toggle('gtt-nav-item-active', active);
      this.tagsNavBtn.setAttribute('aria-current', active ? 'page' : 'false');
    }
  }

  private setNativeActiveDimmed(dimmed: boolean): void {
    this.attachedSidebar?.classList.toggle('gtt-sidebar-custom-active', dimmed);
  }

  private bindSidebarNativeClicks(sidebar: HTMLElement): void {
    if (this.attachedSidebar === sidebar && this.sidebarClickAbort) {
      return;
    }

    this.sidebarClickAbort?.abort();
    this.sidebarClickAbort = new AbortController();
    this.attachedSidebar = sidebar;

    sidebar.addEventListener(
      'click',
      (event) => {
        const target = event.target as Element | null;
        if (!target || target.closest('[data-gtt-nav-item]')) {
          return;
        }
        // User clicked a native Google Tasks sidebar item ("Все задачи", "Помеченные", or a list)
        const clickedNavItem = target.closest(
          'button, a, [role="button"], [role="tab"], [role="listitem"], [role="menuitem"], li, [role="checkbox"]',
        );
        if (clickedNavItem && this.activeTab !== null) {
          this.setActiveTab(null, true);
        }
      },
      { capture: true, signal: this.sidebarClickAbort.signal },
    );
  }

  private findNavAnchor(): NavAnchor | null {
    const starredMatch = this.findSidebarItemByLabels(STARRED_LABELS);
    if (starredMatch) {
      return starredMatch;
    }
    return this.findSidebarItemByLabels(ALL_TASKS_LABELS);
  }

  private findSidebarItemByLabels(labels: ReadonlySet<string>): NavAnchor | null {
    const candidates = document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="tab"], [role="menuitem"], [role="listitem"], button, a, li, div',
    );

    let bestMatch: HTMLElement | null = null;
    let bestArea = Number.POSITIVE_INFINITY;

    for (const el of candidates) {
      if (el.closest('.gtt-root') || el.hasAttribute('data-gtt-nav-item')) {
        continue;
      }
      const text = (el.textContent ?? '').trim().toLowerCase();
      if (!labels.has(text)) {
        continue;
      }

      const rect = el.getBoundingClientRect();
      if (
        rect.width < 40 ||
        rect.width > 360 ||
        rect.height < 16 ||
        rect.height > 64 ||
        rect.left > 340
      ) {
        continue;
      }

      const area = rect.width * rect.height;
      if (area < bestArea) {
        bestArea = area;
        bestMatch = el;
      }
    }

    if (!bestMatch) {
      return null;
    }

    // Climb to the interactive row button/listitem that represents the full clickable nav pill
    const anchorButton =
      bestMatch.closest<HTMLElement>(
        '[role="button"], [role="tab"], [role="menuitem"], button, a',
      ) ?? bestMatch;

    let anchorRow = anchorButton;
    const parentEl = anchorButton.parentElement;
    if (
      parentEl &&
      (parentEl.tagName === 'LI' || parentEl.getAttribute('role') === 'listitem')
    ) {
      anchorRow = parentEl;
    }

    const sidebarContainer =
      anchorRow.closest<HTMLElement>('nav, [role="navigation"], aside') ??
      anchorRow.parentElement?.parentElement ??
      anchorRow.parentElement;

    if (!sidebarContainer) {
      return null;
    }

    return {
      anchorRow,
      anchorButton,
      sidebarContainer,
    };
  }
}
