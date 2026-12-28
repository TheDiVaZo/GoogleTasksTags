import { t } from '../i18n/i18n';
import type { ExtensionTab, SidebarListVisibilityEntry, TagFilterItem } from '../shared/types';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../settings/settingsSchema';
import { reorderTabs, type TabId, type TabPreference } from '../settings/tabs';
import { Icons } from '../ui/icons';
import { NavigationView } from '../ui/NavigationView';
import { bindTagReorder, createTagGrip } from '../ui/tabReorder';
import { bindTagColor } from '../ui/tagColors';
import type { TagAction } from '../ui/TagDialog';
import { isEditorMutation } from './editorMutations';
import { isAllTasksBoardReady, NATIVE_LISTS_SCROLLER } from './NativeBoard';
import { NativeNavigationBridge } from './NativeNavigationBridge';
import { TabController } from './TabController';
import type { ThemeAdapter } from './ThemeAdapter';

interface NavigationOptions {
  onTabChange(tab: ExtensionTab): void;
  onListVisibilityChange(entries: SidebarListVisibilityEntry[] | null): void;
  onWorkspaceCheck(): void;
  onTagToggle(tag: string): void;
  onTagAction(action: TagAction): void;
  onTagMove(from: string, to: string): void;
  onError(message: string): void;
  onReorder(tabs: readonly TabPreference[]): void;
  onRemember(id: TabId): void;
}

/** Own only the primary tab buttons and the tag filter. Google retains its list controls. */
export class Navigation {
  private readonly native = new NativeNavigationBridge();
  private readonly controller: TabController;
  private view: NavigationView | null = null;
  private settings: ExtensionSettings = DEFAULT_SETTINGS;
  private observer: MutationObserver | null = null;
  private attachedSidebar: HTMLElement | null = null;
  private failedAnchor: HTMLElement | null = null;
  private missingMenuTimer?: number;
  private tagsSectionEl: HTMLElement | null = null;
  private tagsListEl: HTMLElement | null = null;
  private tagsSectionExpanded = true;
  private tagFilterItems: TagFilterItem[] = [];
  private detachTagsSectionTheme?: () => void;
  private syncFrame: number | null = null;
  private lastListVisibilitySignature = '';
  private lastListVisibility: SidebarListVisibilityEntry[] | null = null;
  private startup: { last: TabId | null } | null = null;

  constructor(private readonly themeAdapter: ThemeAdapter, private readonly options: NavigationOptions) {
    this.controller = new TabController({
      current: () => this.native.current(),
      activate: id => this.native.activate(id),
      ready: () => isAllTasksBoardReady(this.getSidebarListVisibility()?.filter(e => e.visible).length),
      highlight: (selected, loading) => {
        document.documentElement.classList.toggle('gtt-opening-custom', loading);
        this.view?.render(this.settings.tabs, selected);
      },
      show: options.onTabChange,
      remember: options.onRemember,
      failed: id => options.onError(t(id === 'all' ? 'nav.all_tasks_unavailable' : 'nav.switch_failed')),
    });
  }

  start(last: TabId | null): void {
    if (this.observer) return;
    this.startup = { last };
    this.observer = new MutationObserver(records => {
      // Pointer movement changes only the drag preview and insertion line.
      if (records.some(record => !isEditorMutation(record) && !(
        record.type === 'attributes' && record.target instanceof Element &&
        record.target.matches('.gtt-column-preview, .gtt-reorder-line')
      ))) this.scheduleSync();
    });
    this.observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: [
        'style', 'hidden', 'aria-hidden', 'inert', 'aria-current', 'aria-selected',
        'data-is-selected', 'data-task-list-id', 'role', 'jsname', 'tabindex', 'data-gtt-native-nav-hidden',
        'data-gtt-list-deleted',
      ],
    });
    document.addEventListener('change', this.scheduleSync, true);
    window.addEventListener('resize', this.scheduleSync);
    this.sync();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.startup = null;
    document.removeEventListener('change', this.scheduleSync, true);
    window.removeEventListener('resize', this.scheduleSync);
    if (this.syncFrame !== null) window.cancelAnimationFrame(this.syncFrame);
    this.syncFrame = null;
    this.lastListVisibilitySignature = '';
    this.lastListVisibility = null;
    this.failedAnchor = null;
    window.clearTimeout(this.missingMenuTimer);
    this.missingMenuTimer = undefined;
    this.controller.stop();
    this.detachNavigation();
    this.detachTagsSectionTheme?.();
    this.detachTagsSectionTheme = undefined;
    this.tagsSectionEl?.remove();
    this.tagsSectionEl = this.tagsListEl = null;
    document.querySelectorAll('[data-gtt-tags-section]').forEach(el => el.remove());
  }

  getActiveTab(): ExtensionTab {
    return this.controller.customTab;
  }

  showNativeWorkspace(): void {
    this.controller.showNativeWorkspace();
  }

  activateNativeAllTasksTab(): boolean {
    return this.native.activate('all');
  }

  applySettings(settings: ExtensionSettings): void {
    this.settings = settings;
    this.controller.configure(settings.tabs, settings.startupTab, settings.replaceStarredBoard);
    this.view?.render(settings.tabs, this.controller.selected);
    if (this.observer) this.ensureTagsSectionMounted();
  }

  refreshLocale(): void {
    this.view?.refreshLocale();
    if (this.tagsSectionEl) {
      this.tagsSectionEl.setAttribute('aria-label', t('nav.tags_section.title'));
      this.tagsSectionEl.querySelector('.gtt-tags-section-title')!.textContent = t('nav.tags_section.title');
      this.tagsSectionEl.querySelector('.gtt-tag-create span')!.textContent = t('tags.create');
      this.tagsSectionEl.querySelector('.gtt-tags-section-toggle')?.setAttribute('aria-label', t('nav.tags_section.toggle_aria'));
    }
    this.tagsListEl?.setAttribute('aria-label', t('nav.tags_section.list_aria'));
    this.renderTagFilterItems();
  }

  private readonly scheduleSync = (event?: Event): void => {
    if (this.syncFrame !== null || !this.observer) return;
    if (event?.target instanceof Element && event.target.closest('.gtt-editor')) return;
    this.syncFrame = window.requestAnimationFrame(() => {
      this.syncFrame = null;
      this.sync();
    });
  };

  private sync(): void {
    if (!this.view?.isIntact() || !this.native.isMounted()) this.mountNavigation();
    if (this.view) {
      window.clearTimeout(this.missingMenuTimer);
      this.missingMenuTimer = undefined;
      if (this.startup) {
        const { last } = this.startup;
        this.startup = null;
        this.controller.start(last);
      } else {
        this.controller.sync();
      }
    } else if (this.controller.customTab && this.missingMenuTimer === undefined) {
      // A detached drawer is usually transient. If the host stopped providing
      // the two buttons entirely, don't leave an overlay with no exit.
      this.missingMenuTimer = window.setTimeout(() => {
        this.missingMenuTimer = undefined;
        if (!this.view && this.controller.customTab) this.showNativeWorkspace();
      }, 5000);
    }
    this.ensureTagsSectionMounted();
    this.syncListVisibility();
    if (this.controller.customTab) this.options.onWorkspaceCheck();
  }

  private detachNavigation(): void {
    this.native.restore();
    this.view?.dispose();
    this.view = null;
    this.attachedSidebar = null;
    document.querySelectorAll('[data-gtt-nav-list]').forEach(el => el.remove());
  }

  private mountNavigation(): void {
    this.detachNavigation();
    const anchor = this.native.locate();
    if (!anchor || anchor.anchorButton === this.failedAnchor) return;
    this.failedAnchor = null;
    this.attachedSidebar = anchor.sidebar;
    try {
      const view = new NavigationView(anchor, this.themeAdapter,
        id => this.controller.select(id),
        (from, to) => this.options.onReorder(reorderTabs(this.settings.tabs, from, to)));
      this.view = view;
      view.render(this.settings.tabs, this.controller.selected);
      anchor.menu.insertAdjacentElement('afterend', view.element);
      if (!view.isIntact() || !this.native.hide()) throw new Error('Sidebar mount failed');
    } catch {
      this.failedAnchor = anchor.anchorButton;
      this.detachNavigation();
      this.showNativeWorkspace();
      this.options.onError(t('nav.switch_failed'));
    }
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

  hasTag(name: string): boolean {
    return this.tagFilterItems.some(item => item.tag === name);
  }

  /**
   * Updates the list of tags rendered in the sidebar "Теги" visibility section.
   */
  setTagFilterItems(items: TagFilterItem[]): void {
    // Unrelated task refreshes must not detach a grip during a drag.
    if (items.length === this.tagFilterItems.length && items.every((item, index) => {
      const current = this.tagFilterItems[index]!;
      return item.tag === current.tag && item.visible === current.visible && item.activeCount === current.activeCount;
    })) return;
    this.tagFilterItems = items;
    if (!this.observer) return;
    this.ensureTagsSectionMounted();
    this.renderTagFilterItems();
  }

  private ensureTagsSectionMounted(): void {
    if (!this.settings.showSidebarTagsSection) {
      this.detachTagsSectionTheme?.();
      this.detachTagsSectionTheme = undefined;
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
    this.detachTagsSectionTheme = undefined;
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
    listEl.setAttribute('aria-label', t('nav.tags_section.list_aria'));
    listEl.hidden = !this.tagsSectionExpanded;
    bindTagReorder(listEl, this.options.onTagMove);
    listEl.addEventListener('keydown', event => event.stopPropagation());

    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'gtt-tag-create';
    const caption = document.createElement('span');
    caption.textContent = t('tags.create');
    create.append(Icons.plus(20), caption);
    create.addEventListener('keydown', event => event.stopPropagation());
    create.addEventListener('click', event => {
      event.stopPropagation();
      this.options.onTagAction({ kind: 'create' });
    });

    const toggleSection = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      this.tagsSectionExpanded = !this.tagsSectionExpanded;
      section.classList.toggle('gtt-tags-section-collapsed', !this.tagsSectionExpanded);
      toggleBtn.setAttribute('aria-expanded', String(this.tagsSectionExpanded));
      listEl.hidden = !this.tagsSectionExpanded;
    };

    header.addEventListener('click', toggleSection);

    section.append(header, listEl, create);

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

    return sidebar.querySelector<HTMLElement>('[role="listbox"]:has([data-task-list-id])') ?? this.view?.element ?? null;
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

    const active = document.activeElement;
    const focusedTag = this.tagsListEl.contains(active)
      ? active?.closest<HTMLElement>('[data-gtt-tag]')?.dataset.gttTag : undefined;
    let refocus: HTMLButtonElement | undefined;
    const fragment = document.createDocumentFragment();
    for (const item of this.tagFilterItems) {
      const li = document.createElement('li');
      li.className = 'gtt-nav-row';
      li.dataset.gttTag = item.tag;

      // Separate controls keep the grip accessible without toggling the filter.
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = item.visible
        ? 'gtt-tag-filter-item gtt-tag-filter-checked'
        : 'gtt-tag-filter-item';
      toggle.setAttribute('role', 'checkbox');
      toggle.setAttribute('aria-checked', String(item.visible));
      toggle.setAttribute(
        'aria-label',
        t('nav.tags_section.item_aria', { tag: item.tag, count: item.activeCount }),
      );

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
      label.title = item.tag;
      bindTagColor(label, item.tag);

      toggle.append(checkbox, label);

      if (item.activeCount > 0) {
        const count = document.createElement('span');
        count.className = 'gtt-tag-filter-count';
        count.textContent = String(item.activeCount);
        toggle.appendChild(count);
      }

      toggle.addEventListener('click', event => {
        event.stopPropagation();
        this.options.onTagToggle(item.tag);
      });

      const actions = document.createElement('div');
      actions.className = 'gtt-tag-actions';
      for (const [kind, title, icon] of [
        ['color', 'tags.pick', Icons.palette(17)],
        ['rename', 'tags.rename', Icons.edit(16)],
        ['delete', 'tags.delete', Icons.trash(17)],
      ] as const) {
        const action = document.createElement('button');
        action.type = 'button';
        action.dataset.gttTagAction = kind;
        action.title = t(title, { tag: item.tag });
        action.setAttribute('aria-label', action.title);
        action.append(icon);
        action.addEventListener('click', event => {
          event.stopPropagation();
          this.options.onTagAction({ kind, tag: item.tag });
        });
        if (item.tag === focusedTag && active?.getAttribute('data-gtt-tag-action') === kind) refocus = action;
        actions.append(action);
      }

      const grip = createTagGrip(item.tag);
      grip.className = 'gtt-nav-grip';
      grip.disabled = this.tagFilterItems.length < 2;
      if (item.tag === focusedTag && !refocus) {
        refocus = !grip.disabled && active?.hasAttribute('data-gtt-tag-grip') ? grip : toggle;
      }
      li.append(toggle, actions, grip);
      fragment.appendChild(li);
    }

    this.tagsListEl.replaceChildren(fragment);
    refocus?.focus();
  }

  /**
   * Reads the checked/visible state of all task lists in Google Tasks' left sidebar ("Списки").
   * Keep the latest selection across brief drawer replacements.
   */
  getSidebarListVisibility(): SidebarListVisibilityEntry[] | null {
    const sidebar = this.getActiveSidebar();
    if (!sidebar) {
      return this.lastListVisibility;
    }

    const options = sidebar.querySelectorAll<HTMLElement>('[role="option"][data-task-list-id]');
    if (options.length === 0) {
      return this.lastListVisibility;
    }

    const entries: SidebarListVisibilityEntry[] = [];
    for (const option of options) {
      if (option.hasAttribute('data-gtt-list-deleted')) continue;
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

    return entries.length > 0 ? entries : this.lastListVisibility;
  }

  private getActiveSidebar(): HTMLElement | null {
    if (this.attachedSidebar?.isConnected) return this.attachedSidebar;
    const visibleNavs = Array.from(
      document.querySelectorAll<HTMLElement>('nav, [role="navigation"]'),
    ).filter((nav) => !nav.closest('.gtt-root') && this.isElementVisible(nav));
    return visibleNavs.at(-1) ?? null;
  }

  private syncListVisibility(): void {
    const entries = this.getSidebarListVisibility();
    const signature = entries
      ? entries.map((e) => `${e.domListId}:${e.title}:${e.visible ? 1 : 0}`).join('|')
      : '';
    if (signature === this.lastListVisibilitySignature) {
      return;
    }
    this.lastListVisibilitySignature = signature;
    this.lastListVisibility = entries;
    this.options.onListVisibilityChange(entries);
  }
}
