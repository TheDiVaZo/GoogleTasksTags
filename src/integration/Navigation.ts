import { t } from '../i18n/i18n';
import type { ExtensionTab, SidebarListVisibilityEntry, TagFilterItem } from '../shared/types';
import { simulateUserClick } from './DomBridge';
import { isAllTasksBoardReady, NATIVE_LISTS_SCROLLER } from './NativeBoard';
import type { ThemeAdapter } from './ThemeAdapter';
import { Icons } from '../ui/icons';
import { bindTagColor } from '../ui/tagColors';

const STARRED_LABELS = new Set(['помеченные', 'starred', 'избранные']);
const ALL_TASKS_LABELS = new Set(['все задачи', 'all tasks']);
const CURRENT_TAB = '[aria-current="true"], [aria-current="page"], [aria-selected="true"]';
const ALL_TASKS_TIMEOUT_MS = 5000;
const CUSTOM_TABS = [
  { id: 'search', setting: 'showSearchTab', icon: Icons.filterSearch },
  { id: 'lists', setting: 'showListsTab', icon: Icons.list },
  { id: 'tags', setting: 'showTagsTab', icon: Icons.labelTag },
] as const;

export interface NavigationVisibilitySettings {
  showSearchTab: boolean;
  showListsTab: boolean;
  showTagsTab: boolean;
  showSidebarTagsSection: boolean;
}

interface NavAnchor {
  anchorRow: HTMLElement;
  anchorButton: HTMLElement;
  anchorLabel: HTMLElement;
  sidebarContainer: HTMLElement;
}

/**
 * Integrates custom tabs and the collapsible "Теги" filter section
 * directly into Google Tasks' left navigation sidebar, mirroring native styles, hover states,
 * and active styling while remaining resilient to SPA re-renders.
 */
export class Navigation {
  private activeTab: ExtensionTab = null;
  private observer: MutationObserver | null = null;
  private sidebarClickAbort: AbortController | null = null;
  private attachedSidebar: HTMLElement | null = null;
  private navListEl: HTMLElement | null = null;
  private readonly navButtons = new Map<NonNullable<ExtensionTab>, HTMLElement>();
  private tagsSectionEl: HTMLElement | null = null;
  private tagsListEl: HTMLElement | null = null;
  private tagsSectionExpanded = true;
  private tagFilterItems: TagFilterItem[] = [];
  private visibilitySettings: NavigationVisibilitySettings = {
    showSearchTab: true,
    showListsTab: true,
    showTagsTab: true,
    showSidebarTagsSection: true,
  };
  private detachTagsSectionTheme: (() => void) | null = null;
  private themeDetachers: Array<() => void> = [];
  private remountRafId: number | null = null;
  private listVisibilityRafId: number | null = null;
  private lastListVisibilitySignature = '';
  private pendingNativeSwitch: {
    target: HTMLElement;
    previous: HTMLElement;
    timerId: number;
  } | null = null;
  private pendingCustomSwitch: {
    tab: NonNullable<ExtensionTab>;
    notify: boolean;
    observer: MutationObserver;
    timerId: number;
  } | null = null;
  private started = false;

  constructor(
    private readonly onTabChange: (tab: ExtensionTab) => void,
    private readonly themeAdapter?: ThemeAdapter,
    private readonly onListVisibilityChange?: (entries: SidebarListVisibilityEntry[] | null) => void,
    private readonly onWorkspaceCheck?: () => void,
    private readonly onTagToggle?: (tag: string) => void,
    private readonly onSwitchError?: () => void,
  ) {}

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.ensureMounted();
    this.ensureTagsSectionMounted();
    this.syncListVisibility();

    this.observer = new MutationObserver(() => {
      this.checkPendingNativeSwitch();
      if (!this.isNavMounted()) {
        this.ensureMounted();
      } else if (this.activeTab !== null) {
        this.setNativeActiveDimmed(true);
        this.onWorkspaceCheck?.();
      }
      this.ensureTagsSectionMounted();
      this.scheduleListVisibilitySync();
    });
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'style',
        'hidden',
        'aria-hidden',
        'aria-current',
        'aria-selected',
        'data-is-selected',
      ],
    });
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.observer?.disconnect();
    this.observer = null;
    if (this.remountRafId !== null) {
      window.cancelAnimationFrame(this.remountRafId);
      this.remountRafId = null;
    }
    if (this.listVisibilityRafId !== null) {
      window.cancelAnimationFrame(this.listVisibilityRafId);
      this.listVisibilityRafId = null;
    }
    this.lastListVisibilitySignature = '';
    this.cancelCustomSwitch();
    this.clearPendingNativeSwitch();
    this.sidebarClickAbort?.abort();
    this.sidebarClickAbort = null;
    this.setNativeActiveDimmed(false);
    this.attachedSidebar = null;

    this.detachNavThemes();
    this.detachTagsSectionTheme?.();
    this.detachTagsSectionTheme = null;
    this.navListEl?.remove();
    this.navListEl = null;
    this.tagsSectionEl?.remove();
    this.tagsSectionEl = null;
    this.tagsListEl = null;
    document
      .querySelectorAll('[data-gtt-nav-list], [data-gtt-nav-item], [data-gtt-tags-section]')
      .forEach((el) => el.remove());
    this.navButtons.clear();
  }

  getActiveTab(): ExtensionTab {
    return this.activeTab;
  }

  setActiveTab(tab: ExtensionTab, notify = true, deferUndim = false): void {
    if (tab !== null && this.started) {
      if (this.pendingCustomSwitch) {
        // A second selection replaces the destination without another click on Google.
        this.pendingCustomSwitch.tab = tab;
        this.pendingCustomSwitch.notify = notify;
        return;
      }
      const target = this.findAllTasksButton();
      if (!target && !this.activeTab && !this.isAllTasksReady()) {
        this.onSwitchError?.();
        return;
      }
      if (this.activateNativeAllTasksTab(target)) {
        this.waitForAllTasks(tab, notify);
        return;
      }
    }
    this.commitTab(tab, notify, deferUndim);
  }

  private commitTab(tab: ExtensionTab, notify: boolean, deferUndim = false): void {
    this.cancelCustomSwitch();
    if (this.activeTab === tab) {
      return;
    }
    if (tab !== null) {
      this.clearPendingNativeSwitch();
    }
    this.activeTab = tab;
    this.updateButtonStates();
    if (tab !== null) {
      this.setNativeActiveDimmed(true);
    } else if (!deferUndim) {
      this.clearPendingNativeSwitch();
      this.setNativeActiveDimmed(false);
    }
    if (notify) {
      this.onTabChange(tab);
    }
  }

  setVisibilitySettings(settings: NavigationVisibilitySettings): void {
    const changed =
      CUSTOM_TABS.some(({ setting }) => this.visibilitySettings[setting] !== settings[setting]) ||
      this.visibilitySettings.showSidebarTagsSection !== settings.showSidebarTagsSection;
    if (!changed) {
      return;
    }

    this.visibilitySettings = { ...settings };

    if (CUSTOM_TABS.some(({ id, setting }) => this.pendingCustomSwitch?.tab === id && !settings[setting])) {
      this.cancelCustomSwitch();
    }

    if (CUSTOM_TABS.some(({ id, setting }) => this.activeTab === id && !settings[setting])) {
      this.setActiveTab(null, true);
    }

    this.applyNavVisibility();

    if (this.started) {
      if (!this.isNavMounted()) {
        this.ensureMounted();
      }
      this.ensureTagsSectionMounted();
    }
  }

  refreshLocale(): void {
    for (const [tab, button] of this.navButtons) {
      const label = t(`nav.tab.${tab}`);
      button.title = label;
      button.setAttribute('aria-label', label);
      const labelEl = button.querySelector<HTMLElement>('.gtt-nav-label');
      if (labelEl) labelEl.textContent = label;
    }

    if (this.tagsSectionEl) {
      const sectionTitle = t('nav.tags_section.title');
      this.tagsSectionEl.setAttribute('aria-label', sectionTitle);
      const titleEl = this.tagsSectionEl.querySelector<HTMLElement>('.gtt-tags-section-title');
      if (titleEl) {
        titleEl.textContent = sectionTitle;
      }
      const toggleBtn = this.tagsSectionEl.querySelector<HTMLElement>('.gtt-tags-section-toggle');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-label', t('nav.tags_section.toggle_aria'));
      }
    }

    if (this.tagsListEl) {
      this.tagsListEl.setAttribute('aria-label', t('nav.tags_section.list_aria'));
    }

    this.renderTagFilterItems();
  }

  private findAllTasksButton(): HTMLElement | null {
    return this.getActiveSidebar()?.querySelector<HTMLElement>('[role="menuitem"][jsname="zTETae"]')
      ?? this.findSidebarItemByLabels(ALL_TASKS_LABELS)?.anchorButton ?? null;
  }

  /** Also used by the native date/time picker when its task is missing. */
  activateNativeAllTasksTab(target = this.findAllTasksButton()): boolean {
    if (!target || target.matches(CURRENT_TAB)) return false;
    simulateUserClick(target);
    return true;
  }

  private isAllTasksReady(): boolean {
    const selected = this.getSidebarListVisibility()?.filter(entry => entry.visible).length;
    return isAllTasksBoardReady(selected);
  }

  private waitForAllTasks(tab: NonNullable<ExtensionTab>, notify: boolean): void {
    // Keep the native board in layout until Google finishes rendering its rows.
    // Register the pending selection after our own synchronous click so a real
    // click on either native tab can cancel the wait.
    document.documentElement.classList.add('gtt-opening-custom');
    const check = () => {
      const pending = this.pendingCustomSwitch;
      if (pending && this.findAllTasksButton()?.matches(CURRENT_TAB) && this.isAllTasksReady()) {
        this.commitTab(pending.tab, pending.notify);
      }
    };
    const observer = new MutationObserver(check);
    this.pendingCustomSwitch = {
      tab,
      notify,
      observer,
      timerId: window.setTimeout(() => {
        this.cancelCustomSwitch();
        this.onSwitchError?.();
      }, ALL_TASKS_TIMEOUT_MS),
    };
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'aria-current', 'aria-selected', 'data-is-selected', 'data-task-list-id',
        'role', 'tabindex', 'hidden', 'aria-hidden', 'inert', 'style', 'class',
      ],
    });
    check();
  }

  private cancelCustomSwitch(): void {
    if (!this.pendingCustomSwitch) return;
    this.pendingCustomSwitch.observer.disconnect();
    window.clearTimeout(this.pendingCustomSwitch.timerId);
    this.pendingCustomSwitch = null;
    document.documentElement.classList.remove('gtt-opening-custom');
  }

  /**
   * Locates the native main workspace element that hosts Google Tasks boards.
   */
  findMainWorkspace(): HTMLElement | null {
    const mains = Array.from(document.querySelectorAll<HTMLElement>('main, [role="main"]'));
    let visibleMain: HTMLElement | null = null;
    for (const main of mains) {
      if (main.closest('.gtt-root')) {
        continue;
      }
      if (!this.isElementVisible(main)) {
        continue;
      }
      const rect = main.getBoundingClientRect();
      if (rect.width > 200 && rect.height > 150) {
        visibleMain = main;
      }
    }
    if (visibleMain) {
      return visibleMain;
    }

    // Fallback: locate sibling next to sidebar container
    if (this.attachedSidebar) {
      let current: HTMLElement | null = this.attachedSidebar;
      while (current?.parentElement) {
        const parent: HTMLElement = current.parentElement;
        const siblings = Array.from(parent.children) as HTMLElement[];
        for (const sibling of siblings) {
          if (sibling === current || sibling.contains(this.attachedSidebar)) {
            continue;
          }
          // At body level, only the actual Google board can be a workspace.
          if (parent === document.body && !sibling.querySelector(NATIVE_LISTS_SCROLLER)) {
            continue;
          }
          if (!this.isElementVisible(sibling)) {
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

  private isElementVisible(el: HTMLElement): boolean {
    if (!el.isConnected) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  private isNavMounted(): boolean {
    if (
      !this.navListEl?.isConnected ||
      CUSTOM_TABS.some(({ id }) => !this.navButtons.get(id)?.isConnected)
    ) {
      return false;
    }

    const anyCustomTabVisible = CUSTOM_TABS.some(({ setting }) => this.visibilitySettings[setting]);
    if (anyCustomTabVisible && !this.isElementVisible(this.navListEl)) {
      return false;
    }

    // Detect Google Wiz (c-wiz) view swaps where a newer visible navigation drawer
    // has been mounted while the previous one is still transitioning out.
    const visibleNavs = Array.from(
      document.querySelectorAll<HTMLElement>('nav, [role="navigation"]'),
    ).filter((nav) => !nav.closest('.gtt-root') && this.isElementVisible(nav));

    const latestVisibleNav = visibleNavs.at(-1);
    if (latestVisibleNav && !latestVisibleNav.contains(this.navListEl)) {
      return false;
    }

    return true;
  }

  private applyNavVisibility(): void {
    for (const { id, setting } of CUSTOM_TABS) {
      const button = this.navButtons.get(id);
      if (button) button.hidden = !this.visibilitySettings[setting];
    }
    if (this.navListEl) {
      this.navListEl.hidden = !CUSTOM_TABS.some(({ setting }) => this.visibilitySettings[setting]);
    }
  }

  private ensureMounted(retryCount = 0): void {
    if (this.isNavMounted()) {
      return;
    }

    const anchor = this.findNavAnchor();
    if (!anchor) {
      if (retryCount < 6 && this.remountRafId === null) {
        this.remountRafId = window.requestAnimationFrame(() => {
          this.remountRafId = null;
          this.ensureMounted(retryCount + 1);
        });
      }
      return;
    }

    if (this.remountRafId !== null) {
      window.cancelAnimationFrame(this.remountRafId);
      this.remountRafId = null;
    }

    // Remove any stale duplicates before inserting cleanly
    this.detachNavThemes();
    this.navButtons.clear();
    this.navListEl?.remove();
    document.querySelectorAll('[data-gtt-nav-list], [data-gtt-nav-item]').forEach((el) => el.remove());

    const nativeList = anchor.anchorRow.parentElement;
    if (!nativeList) {
      return;
    }

    const useListItem = nativeList.tagName === 'UL' || nativeList.getAttribute('role') === 'menu';
    const navList = document.createElement(useListItem ? 'ul' : 'div');
    navList.className = 'gtt-nav-list';
    navList.dataset.gttNavList = 'true';
    if (useListItem) {
      navList.setAttribute('role', 'menu');
    }

    for (const { id, icon } of CUSTOM_TABS) {
      const button = this.createNavItem(id, t(`nav.tab.${id}`), icon(20), anchor, useListItem);
      navList.appendChild(button);
      this.navButtons.set(id, button);
    }

    // Mount OUTSIDE Google's Wiz/Incremental-DOM managed <ul role="menu"> wrapper so
    // switching between "Все задачи" and "Помеченные" never deletes our custom tabs.
    if (useListItem) {
      const nativeListStyle = window.getComputedStyle(nativeList);
      const bottomPad = Math.round(parseFloat(nativeListStyle.paddingBottom) || 0);
      if (bottomPad > 0) {
        navList.style.marginTop = `-${bottomPad}px`;
        navList.style.paddingBottom = `${bottomPad}px`;
      }
      if (nativeListStyle.paddingLeft && nativeListStyle.paddingLeft !== '0px') {
        navList.style.paddingLeft = nativeListStyle.paddingLeft;
      }
      if (nativeListStyle.paddingRight && nativeListStyle.paddingRight !== '0px') {
        navList.style.paddingRight = nativeListStyle.paddingRight;
      }

      const nativeWrapper = nativeList.parentElement;
      const insertionAnchor =
        nativeWrapper &&
        nativeWrapper !== anchor.sidebarContainer &&
        nativeWrapper.childElementCount === 1
          ? nativeWrapper
          : nativeList;
      insertionAnchor.insertAdjacentElement('afterend', navList);
    } else {
      anchor.anchorRow.insertAdjacentElement('afterend', navList);
    }

    if (this.themeAdapter) {
      for (const button of this.navButtons.values()) {
        this.themeDetachers.push(this.themeAdapter.attach(button));
      }
    }

    this.navListEl = navList;
    this.applyNavVisibility();
    this.bindSidebarNativeClicks(anchor.sidebarContainer);
    this.updateButtonStates();
    this.setNativeActiveDimmed(this.activeTab !== null || this.pendingNativeSwitch !== null);
    this.ensureTagsSectionMounted();
    this.syncListVisibility();
    if (this.activeTab !== null) {
      this.onWorkspaceCheck?.();
    }
  }

  /**
   * Updates the list of tags rendered in the sidebar "Теги" visibility section.
   */
  setTagFilterItems(items: TagFilterItem[]): void {
    this.tagFilterItems = items;
    this.ensureTagsSectionMounted();
    this.renderTagFilterItems();
  }

  private ensureTagsSectionMounted(): void {
    if (!this.visibilitySettings.showSidebarTagsSection) {
      this.detachTagsSectionTheme?.();
      this.detachTagsSectionTheme = null;
      this.tagsSectionEl?.remove();
      this.tagsSectionEl = null;
      this.tagsListEl = null;
      document.querySelectorAll('[data-gtt-tags-section]').forEach((el) => el.remove());
      return;
    }

    const sidebar = this.getActiveSidebar();
    if (!sidebar) {
      return;
    }

    const listsAnchor = this.findListsSectionAnchor(sidebar);
    if (!listsAnchor) {
      return;
    }

    if (
      this.tagsSectionEl?.isConnected &&
      sidebar.contains(this.tagsSectionEl) &&
      this.tagsSectionEl.previousElementSibling === listsAnchor
    ) {
      return;
    }

    // Remove stale duplicate sections if sidebar re-rendered
    this.detachTagsSectionTheme?.();
    this.detachTagsSectionTheme = null;
    this.tagsSectionEl?.remove();
    document.querySelectorAll('[data-gtt-tags-section]').forEach((el) => el.remove());

    const sectionTitle = t('nav.tags_section.title');
    const section = document.createElement('section');
    section.className = this.tagsSectionExpanded
      ? 'gtt-tags-sidebar-section'
      : 'gtt-tags-sidebar-section gtt-tags-section-collapsed';
    section.dataset.gttTagsSection = 'true';
    section.setAttribute('aria-label', sectionTitle);

    const header = document.createElement('div');
    header.className = 'gtt-tags-section-header';

    const title = document.createElement('div');
    title.className = 'gtt-tags-section-title';
    title.textContent = sectionTitle;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'gtt-tags-section-toggle';
    toggleBtn.setAttribute('aria-label', t('nav.tags_section.toggle_aria'));
    toggleBtn.setAttribute('aria-expanded', String(this.tagsSectionExpanded));
    toggleBtn.appendChild(Icons.chevronDown(20));

    header.appendChild(title);
    header.appendChild(toggleBtn);

    const listEl = document.createElement('ul');
    listEl.className = 'gtt-tags-sidebar-list';
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-multiselectable', 'true');
    listEl.setAttribute('aria-label', t('nav.tags_section.list_aria'));
    listEl.hidden = !this.tagsSectionExpanded;

    const toggleSection = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      this.tagsSectionExpanded = !this.tagsSectionExpanded;
      section.classList.toggle('gtt-tags-section-collapsed', !this.tagsSectionExpanded);
      toggleBtn.setAttribute('aria-expanded', String(this.tagsSectionExpanded));
      listEl.hidden = !this.tagsSectionExpanded;
    };

    header.addEventListener('click', toggleSection);

    section.appendChild(header);
    section.appendChild(listEl);

    listsAnchor.insertAdjacentElement('afterend', section);

    if (this.themeAdapter) {
      this.detachTagsSectionTheme = this.themeAdapter.attach(section);
    }

    this.tagsSectionEl = section;
    this.tagsListEl = listEl;
    this.syncTagsSectionMetrics(listsAnchor, section, listEl);
    this.renderTagFilterItems();
  }

  private syncTagsSectionMetrics(
    listsAnchor: HTMLElement,
    section: HTMLElement,
    listEl: HTMLElement,
  ): void {
    const nativeListbox = listsAnchor.querySelector<HTMLElement>(
      '[role="listbox"][data-list-type="MULTI_SELECT"], [role="listbox"]',
    );
    if (nativeListbox) {
      const lbStyle = window.getComputedStyle(nativeListbox);
      if (lbStyle.paddingLeft) {
        listEl.style.paddingLeft = lbStyle.paddingLeft;
      }
      if (lbStyle.paddingRight) {
        listEl.style.paddingRight = lbStyle.paddingRight;
      }
    }

    const nativeOption = listsAnchor.querySelector<HTMLElement>('[role="option"][data-task-list-id]');
    if (!nativeOption || !this.isElementVisible(nativeOption)) {
      return;
    }

    const optRect = nativeOption.getBoundingClientRect();
    const optStyle = window.getComputedStyle(nativeOption);
    if (optRect.height >= 24) {
      section.style.setProperty('--gtt-tag-row-height', `${Math.round(optRect.height)}px`);
    }
    if (optStyle.borderRadius && optStyle.borderRadius !== '0px') {
      section.style.setProperty('--gtt-tag-row-radius', optStyle.borderRadius);
    }

    const nativeCheckbox =
      nativeOption.querySelector<HTMLElement>('.mdc-checkbox__background, input[type="checkbox"]') ??
      nativeOption.querySelector<HTMLElement>('[role="checkbox"], svg');
    const nativeLabel = nativeOption.querySelector<HTMLElement>('[jsname="K4r5Ff"]');

    if (nativeCheckbox && nativeLabel) {
      const cbRect = nativeCheckbox.getBoundingClientRect();
      const lblRect = nativeLabel.getBoundingClientRect();
      if (cbRect.width > 0 && optRect.width > 0) {
        const leadingOffset = Math.max(0, Math.round(cbRect.left - optRect.left));
        section.style.setProperty('--gtt-tag-row-pl', `${leadingOffset}px`);
        const gap = Math.round(lblRect.left - cbRect.right);
        if (gap >= 4 && gap <= 32) {
          section.style.setProperty('--gtt-tag-row-gap', `${gap}px`);
        }
      }
    } else if (optStyle.paddingLeft) {
      section.style.setProperty('--gtt-tag-row-pl', optStyle.paddingLeft);
    }

    if (optStyle.paddingRight) {
      section.style.setProperty('--gtt-tag-row-pr', optStyle.paddingRight);
    }

    if (nativeLabel) {
      const lblStyle = window.getComputedStyle(nativeLabel);
      if (lblStyle.fontFamily) {
        section.style.setProperty('--gtt-tag-font-family', lblStyle.fontFamily);
      }
      if (lblStyle.fontSize) {
        section.style.setProperty('--gtt-tag-font-size', lblStyle.fontSize);
      }
      if (lblStyle.lineHeight) {
        section.style.setProperty('--gtt-tag-line-height', lblStyle.lineHeight);
      }
    }
  }

  private findListsSectionAnchor(sidebar: HTMLElement): HTMLElement | null {
    // Primary: Google Tasks' native "Списки" wrapper (`div.YEI5Ad` inside `.UVq0Gb`)
    const nativeListsSection = sidebar.querySelector<HTMLElement>('.YEI5Ad');
    if (nativeListsSection) {
      return nativeListsSection;
    }

    // Fallback: locate the sidebar's task-lists listbox and climb to its section block
    const listbox = sidebar.querySelector<HTMLElement>(
      '[role="listbox"][data-list-type="MULTI_SELECT"], [jsname="any4ve"]',
    );
    if (listbox) {
      const scrollHost = sidebar.querySelector<HTMLElement>('.UVq0Gb') ?? sidebar;
      let current: HTMLElement | null = listbox;
      while (current && current.parentElement && current.parentElement !== scrollHost) {
        current = current.parentElement;
      }
      if (current && current !== scrollHost) {
        return current;
      }
    }

    return this.navListEl;
  }

  private renderTagFilterItems(): void {
    if (!this.tagsListEl) {
      return;
    }

    if (this.tagFilterItems.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'gtt-tags-sidebar-empty';
      empty.textContent = t('nav.tags_section.empty');
      this.tagsListEl.replaceChildren(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of this.tagFilterItems) {
      const li = document.createElement('li');
      li.className = item.visible
        ? 'gtt-tag-filter-item gtt-tag-filter-checked'
        : 'gtt-tag-filter-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(item.visible));
      li.setAttribute(
        'aria-label',
        t('nav.tags_section.item_aria', { tag: item.tag, count: item.activeCount }),
      );
      li.tabIndex = 0;
      li.dataset.gttTag = item.tag;

      // Material check_box / check_box_outline_blank SVG with cutout transparent checkmark
      const checkbox = document.createElement('span');
      checkbox.className = 'gtt-tag-checkbox';
      checkbox.setAttribute('aria-hidden', 'true');
      const checkSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      checkSvg.setAttribute('viewBox', '3 3 18 18');
      checkSvg.setAttribute('width', '18');
      checkSvg.setAttribute('height', '18');
      checkSvg.setAttribute('fill', 'currentColor');
      checkSvg.setAttribute('aria-hidden', 'true');
      const checkPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      checkPath.setAttribute(
        'd',
        item.visible
          ? 'M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z'
          : 'M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z',
      );
      checkSvg.appendChild(checkPath);
      checkbox.appendChild(checkSvg);

      const label = document.createElement('span');
      label.className = 'gtt-tag-filter-label';
      label.textContent = item.tag;
      bindTagColor(label, item.tag);

      li.appendChild(checkbox);
      li.appendChild(label);

      if (item.activeCount > 0) {
        const count = document.createElement('span');
        count.className = 'gtt-tag-filter-count';
        count.textContent = String(item.activeCount);
        li.appendChild(count);
      }

      const handleToggle = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onTagToggle?.(item.tag);
      };

      li.addEventListener('click', handleToggle);
      li.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          handleToggle(event);
        }
      });

      fragment.appendChild(li);
    }

    this.tagsListEl.replaceChildren(fragment);
  }

  private detachNavThemes(): void {
    for (const detach of this.themeDetachers) {
      detach();
    }
    this.themeDetachers = [];
  }

  private createNavItem(
    tab: NonNullable<ExtensionTab>,
    label: string,
    icon: SVGSVGElement,
    anchor: NavAnchor,
    useListItem: boolean,
  ): HTMLElement {
    const el: HTMLElement = useListItem
      ? document.createElement('li')
      : document.createElement('button');
    if (!useListItem) {
      (el as HTMLButtonElement).type = 'button';
    } else {
      el.setAttribute('role', 'menuitem');
      el.tabIndex = 0;
    }
    el.className = 'gtt-nav-item';
    el.dataset.gttNavItem = tab;
    el.title = label;
    el.setAttribute('aria-label', label);

    const rowStyle = window.getComputedStyle(anchor.anchorButton);
    const labelStyle = window.getComputedStyle(anchor.anchorLabel);
    const rowRect = anchor.anchorButton.getBoundingClientRect();
    const labelRect = anchor.anchorLabel.getBoundingClientRect();
    const nativeIcon = anchor.anchorButton.querySelector<HTMLElement>('i, svg');
    const iconRect = nativeIcon?.getBoundingClientRect();

    // Match exact height and pill shape of native sibling
    if (rowRect.height >= 24) {
      el.style.height = `${Math.round(rowRect.height)}px`;
      el.style.minHeight = `${Math.round(rowRect.height)}px`;
    }
    if (rowStyle.borderRadius && rowStyle.borderRadius !== '0px') {
      el.style.borderRadius = rowStyle.borderRadius;
    }

    // Match exact horizontal icon alignment and icon-to-label gap
    if (iconRect && iconRect.width > 0 && rowRect.width > 0) {
      const leadingOffset = Math.max(0, Math.round(iconRect.left - rowRect.left));
      el.style.paddingLeft = `${leadingOffset}px`;
      const iconGap = Math.round(labelRect.left - iconRect.right);
      if (iconGap >= 4 && iconGap <= 36) {
        el.style.gap = `${iconGap}px`;
      }
    } else if (rowStyle.paddingLeft) {
      el.style.paddingLeft = rowStyle.paddingLeft;
    }
    if (rowStyle.paddingRight) {
      el.style.paddingRight = rowStyle.paddingRight;
    }

    // Match exact typography from the native label text element (not outer <li>).
    // Do NOT copy inline fontWeight: if the anchor ("Помеченные") is currently active,
    // its computed font-weight is 500; CSS controls 400 (idle) vs 500 (active).
    if (labelStyle.fontFamily) {
      el.style.fontFamily = labelStyle.fontFamily;
    }
    if (labelStyle.fontSize) {
      el.style.fontSize = labelStyle.fontSize;
    }
    if (labelStyle.lineHeight) {
      el.style.lineHeight = labelStyle.lineHeight;
    }
    if (labelStyle.letterSpacing) {
      el.style.letterSpacing = labelStyle.letterSpacing;
    }

    const iconSlot = document.createElement('span');
    iconSlot.className = 'gtt-nav-icon';
    iconSlot.appendChild(icon);

    const labelSlot = document.createElement('span');
    labelSlot.className = 'gtt-nav-label';
    labelSlot.textContent = label;

    el.appendChild(iconSlot);
    el.appendChild(labelSlot);

    const activate = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveTab(tab);
    };

    el.addEventListener('click', activate);
    if (useListItem) {
      el.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          activate(event);
        }
      });
    }

    return el;
  }

  private updateButtonStates(): void {
    for (const [id, button] of this.navButtons) {
      const active = this.activeTab === id;
      button.classList.toggle('gtt-nav-item-active', active);
      button.setAttribute('aria-current', active ? 'true' : 'false');
    }
  }

  /**
   * Reads the checked/visible state of all task lists in Google Tasks' left sidebar ("Списки").
   * Returns `null` if the sidebar list checkboxes are not currently present in the DOM.
   */
  getSidebarListVisibility(): SidebarListVisibilityEntry[] | null {
    const sidebar = this.getActiveSidebar();
    if (!sidebar) {
      return null;
    }

    const options = sidebar.querySelectorAll<HTMLElement>('[role="option"][data-task-list-id]');
    if (options.length === 0) {
      return null;
    }

    const entries: SidebarListVisibilityEntry[] = [];
    for (const option of options) {
      const domListId = option.getAttribute('data-task-list-id')?.trim();
      if (!domListId) {
        continue;
      }

      const titleEl = option.querySelector<HTMLElement>('[jsname="K4r5Ff"]');
      const title = (titleEl?.textContent ?? option.getAttribute('aria-label') ?? '').trim();

      const ariaSelected = option.getAttribute('aria-selected');
      const dataSelected = option.getAttribute('data-is-selected');
      const checkbox = option.querySelector<HTMLInputElement>('input[type="checkbox"]');
      const visible =
        ariaSelected !== null
          ? ariaSelected === 'true'
          : dataSelected !== null
            ? dataSelected === 'true'
            : Boolean(checkbox?.checked);

      entries.push({ domListId, title, visible });
    }

    return entries.length > 0 ? entries : null;
  }

  private getActiveSidebar(): HTMLElement | null {
    if (this.attachedSidebar?.isConnected && this.isElementVisible(this.attachedSidebar)) {
      return this.attachedSidebar;
    }
    const visibleNavs = Array.from(
      document.querySelectorAll<HTMLElement>('nav, [role="navigation"]'),
    ).filter((nav) => !nav.closest('.gtt-root') && this.isElementVisible(nav));
    return visibleNavs.at(-1) ?? this.attachedSidebar ?? null;
  }

  private scheduleListVisibilitySync(): void {
    if (!this.started || !this.onListVisibilityChange || this.listVisibilityRafId !== null) {
      return;
    }
    this.listVisibilityRafId = window.requestAnimationFrame(() => {
      this.listVisibilityRafId = null;
      this.syncListVisibility();
    });
  }

  private syncListVisibility(): void {
    if (!this.onListVisibilityChange) {
      return;
    }
    const entries = this.getSidebarListVisibility();
    const signature = entries
      ? entries.map((e) => `${e.domListId}:${e.title}:${e.visible ? 1 : 0}`).join('|')
      : '';
    if (signature === this.lastListVisibilitySignature) {
      return;
    }
    this.lastListVisibilitySignature = signature;
    this.onListVisibilityChange(entries);
  }

  private setNativeActiveDimmed(dimmed: boolean): void {
    document.querySelectorAll<HTMLElement>('[data-gtt-dimmed-star]').forEach((icon) => {
      delete icon.dataset.gttDimmedStar;
    });

    if (!dimmed) {
      document.querySelectorAll('.gtt-sidebar-custom-active').forEach((el) => {
        el.classList.remove('gtt-sidebar-custom-active');
      });
      return;
    }

    this.attachedSidebar?.classList.add('gtt-sidebar-custom-active');
    if (this.attachedSidebar) {
      const icons = this.attachedSidebar.querySelectorAll<HTMLElement>(
        '[aria-current="true"]:not([data-gtt-nav-item]) i.google-material-icons',
      );
      for (const icon of icons) {
        if ((icon.textContent ?? '').trim() === 'star') {
          icon.dataset.gttDimmedStar = 'true';
        }
      }
    }
  }

  private clearPendingNativeSwitch(): void {
    if (!this.pendingNativeSwitch) {
      return;
    }
    window.clearTimeout(this.pendingNativeSwitch.timerId);
    this.pendingNativeSwitch = null;
  }

  private checkPendingNativeSwitch(): void {
    if (!this.pendingNativeSwitch) {
      return;
    }
    const { target, previous } = this.pendingNativeSwitch;
    const switched =
      !target.isConnected ||
      !previous.isConnected ||
      target.getAttribute('aria-current') === 'true' ||
      previous.getAttribute('aria-current') !== 'true';
    if (switched) {
      this.clearPendingNativeSwitch();
      if (this.activeTab === null) {
        this.setNativeActiveDimmed(false);
      }
    }
  }

  private isPrimaryNativeTabItem(el: HTMLElement): boolean {
    if (el.closest('[data-gtt-nav-item], [data-gtt-nav-list], [data-gtt-tags-section]')) {
      return false;
    }
    if (
      el.closest(
        '[role="listbox"], [data-list-type="MULTI_SELECT"], [role="option"], [data-is-fab="true"]',
      ) ||
      el.hasAttribute('aria-expanded')
    ) {
      return false;
    }
    if (
      el.hasAttribute('aria-current') ||
      el.getAttribute('role') === 'menuitem' ||
      el.getAttribute('role') === 'tab' ||
      el.closest('[role="menu"], [data-list-type="MENU"]') !== null
    ) {
      return true;
    }
    const text = (el.textContent ?? '').trim().toLowerCase();
    return ALL_TASKS_LABELS.has(text) || STARRED_LABELS.has(text);
  }

  private bindSidebarNativeClicks(sidebar: HTMLElement): void {
    if (this.attachedSidebar === sidebar && this.sidebarClickAbort) {
      return;
    }

    this.sidebarClickAbort?.abort();
    this.sidebarClickAbort = new AbortController();
    this.attachedSidebar = sidebar;

    sidebar.addEventListener(
      'change',
      () => {
        this.scheduleListVisibilitySync();
      },
      { capture: true, signal: this.sidebarClickAbort.signal },
    );

    sidebar.addEventListener(
      'click',
      (event) => {
        const target = event.target as Element | null;
        if (
          !target ||
          target.closest('[data-gtt-nav-item]') ||
          target.closest('[data-gtt-nav-list]') ||
          target.closest('[data-gtt-tags-section]')
        ) {
          return;
        }

        // Toggling a task list visibility checkbox in "Списки" must NOT exit the active
        // custom tab; instead sync list visibility and keep our custom workspace mounted
        // even if Google Tasks switches its underlying native view in the background.
        // Note: do NOT match bare `[data-task-list-id]` because Google Tasks puts
        // `data-task-list-id=""` on the outer `.N6pmG` ancestor of the entire page.
        const listToggleMatch = target.closest(
          '[role="listbox"], [data-list-type="MULTI_SELECT"], [role="option"], input[type="checkbox"]',
        );
        if (listToggleMatch && sidebar.contains(listToggleMatch)) {
          this.scheduleListVisibilitySync();
          window.setTimeout(() => {
            this.syncListVisibility();
            if (this.activeTab !== null) {
              this.setNativeActiveDimmed(true);
              this.onWorkspaceCheck?.();
            }
          }, 80);
          return;
        }

        // Only return to the native view when clicking primary native tabs ("Все задачи" / "Помеченные")
        const clickedNavItem = target.closest<HTMLElement>(
          '[role="menuitem"], [role="tab"], [aria-current], a, button',
        );
        if (clickedNavItem && this.isPrimaryNativeTabItem(clickedNavItem)) {
          this.cancelCustomSwitch();
          if (this.activeTab === null) return;
          const previousCurrent = sidebar.querySelector<HTMLElement>(
            '[aria-current="true"]:not([data-gtt-nav-item])',
          );
          const switchingToDifferentNativeTab =
            clickedNavItem.getAttribute('aria-current') === 'false' &&
            previousCurrent !== null &&
            previousCurrent !== clickedNavItem;

          if (switchingToDifferentNativeTab) {
            // Keep the previously active native item dimmed until Google moves aria-current="true"
            // onto the newly clicked item so the stale tab never flashes blue.
            this.clearPendingNativeSwitch();
            const timerId = window.setTimeout(() => {
              this.clearPendingNativeSwitch();
              if (this.activeTab === null) {
                this.setNativeActiveDimmed(false);
              }
            }, 350);
            this.pendingNativeSwitch = {
              target: clickedNavItem,
              previous: previousCurrent,
              timerId,
            };
            this.setActiveTab(null, true, true);
          } else {
            this.setActiveTab(null, true, false);
          }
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
    const visibleNavs = Array.from(
      document.querySelectorAll<HTMLElement>('nav, [role="navigation"]'),
    ).filter((nav) => !nav.closest('.gtt-root') && this.isElementVisible(nav));
    const searchRoot: HTMLElement | null = visibleNavs.at(-1) ?? document.body;

    if (!searchRoot) {
      return null;
    }

    const matchedLeaves: HTMLElement[] = [];

    // 1. Match exact text nodes (works even when the parent button contains icon ligatures or count badges)
    const walker = document.createTreeWalker(searchRoot, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = (node.nodeValue ?? '').trim().toLowerCase();
      if (labels.has(text)) {
        const parentEl = node.parentElement;
        if (
          parentEl &&
          !parentEl.closest('.gtt-root, [role="listbox"], [data-task-list-id][role="option"]') &&
          !parentEl.closest('[data-gtt-nav-item]') &&
          !parentEl.closest('[data-gtt-nav-list]') &&
          !parentEl.closest('[data-gtt-tags-section]')
        ) {
          matchedLeaves.push(parentEl);
        }
      }
      node = walker.nextNode();
    }

    // 2. Also match elements with matching aria-label
    const ariaCandidates = searchRoot.querySelectorAll<HTMLElement>('[aria-label]');
    for (const el of ariaCandidates) {
      if (
        el.closest('.gtt-root, [role="listbox"], [data-task-list-id][role="option"]') ||
        el.closest('[data-gtt-nav-item]') ||
        el.closest('[data-gtt-nav-list]') ||
        el.closest('[data-gtt-tags-section]')
      ) {
        continue;
      }
      const label = (el.getAttribute('aria-label') ?? '').trim().toLowerCase();
      if (labels.has(label)) {
        matchedLeaves.push(el);
      }
    }

    let bestMatch: HTMLElement | null = null;
    let bestArea = Number.POSITIVE_INFINITY;

    for (const el of matchedLeaves) {
      if (!this.isElementVisible(el)) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (
        rect.width < 20 ||
        rect.width > 380 ||
        rect.height < 12 ||
        rect.height > 72 ||
        rect.left > 360 ||
        rect.top < 0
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
        '[role="button"], [role="tab"], [role="menuitem"], [role="treeitem"], [role="option"], button, a',
      ) ?? bestMatch;

    let anchorRow = anchorButton;
    const parentEl = anchorButton.parentElement;
    if (
      parentEl &&
      (parentEl.tagName === 'LI' ||
        parentEl.getAttribute('role') === 'listitem' ||
        parentEl.getAttribute('role') === 'treeitem' ||
        parentEl.childElementCount === 1)
    ) {
      const parentRect = parentEl.getBoundingClientRect();
      if (parentRect.height > 0 && parentRect.height <= 72 && parentRect.width <= 380) {
        anchorRow = parentEl;
      }
    }

    const sidebarContainer =
      anchorRow.closest<HTMLElement>('nav, [role="navigation"], aside, [role="complementary"]') ??
      anchorRow.parentElement?.parentElement ??
      anchorRow.parentElement;

    if (!sidebarContainer) {
      return null;
    }

    return {
      anchorRow,
      anchorButton,
      anchorLabel: bestMatch,
      sidebarContainer,
    };
  }
}
