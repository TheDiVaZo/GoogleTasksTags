import {
  countFilters,
  defaultBoardSettings,
  type BoardSettings,
} from '../domain/BoardView';
import { i18n, t } from '../i18n/i18n';
import type { BoardId } from '../domain/BoardDefinitions';
import { logger } from '../shared/Logger';
import type { GoogleTaskList } from '../shared/types';
import { BoardRuleEditor } from './BoardRuleEditor';
import { Icons } from './icons';
import { closeOtherFloatingPopups, registerFloatingPopup } from './popupManager';

export interface BoardToolbarOptions {
  id: BoardId;
  getSettings: () => BoardSettings;
  getQuery: () => string;
  onQueryChange: (query: string) => void;
  onApply: (settings: BoardSettings) => void;
  getTags: () => readonly string[];
  getLists: () => readonly GoogleTaskList[];
  onRefresh?: () => void;
  singleColumn?: boolean;
  allowSorting?: boolean;
}

type Panel = 'sort' | 'filter';

interface PanelElements {
  trigger: HTMLButtonElement;
  counter: HTMLElement;
  popup: HTMLElement;
}

// A script-driven tab change or account prompt can hide a view without an outside click.
registerFloatingPopup({
  close: () => document.querySelector<HTMLElement>('.gtt-board-popup:popover-open')?.hidePopover(),
  syncTheme: () => {}, // Popovers inherit theme variables from their toolbar.
});

function panelIcon(kind: Panel): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '19');
  svg.setAttribute('height', '19');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', kind === 'sort'
    ? 'M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4'
    : 'M3 4h18l-7 8v6l-4 2v-8Z');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function button(className: string, content: Node | string, action?: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.append(content);
  if (action) el.addEventListener('click', action);
  return el;
}

/** Shared search and rule controls. The live query never enters the saved settings. */
export class BoardToolbar {
  private readonly listeners = new AbortController();
  private readonly root = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly clear = button('gtt-icon-btn gtt-search-clear', Icons.close(), () => {
    this.input.value = '';
    this.setQuery();
    this.focusInput();
  });
  private readonly refresh?: HTMLButtonElement;
  private readonly panels = new Map<Panel, PanelElements>();
  private locale = i18n.getLocale();

  constructor(private readonly options: BoardToolbarOptions) {
    this.root.className = 'gtt-search-bar gtt-board-toolbar';
    // Avoid triggering Google's task editor or its keyboard shortcuts.
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup', 'keypress']) {
      this.root.addEventListener(type, (event) => event.stopPropagation(), { signal: this.listeners.signal });
    }
    const icon = document.createElement('span');
    icon.className = 'gtt-search-icon';
    icon.append(Icons.filterSearch());
    this.input.type = 'text';
    this.input.autocomplete = 'off';
    this.input.className = 'gtt-search-input';
    this.input.addEventListener('input', () => this.setQuery(), { signal: this.listeners.signal });
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing && this.input.value) this.clear.click();
    }, { signal: this.listeners.signal });
    this.root.append(icon, this.input, this.clear);
    if (options.onRefresh) {
      this.refresh = button('gtt-icon-btn', Icons.refresh(), options.onRefresh);
      this.root.append(this.refresh);
    }
    if (options.id !== 'native' && options.allowSorting !== false) this.addPanel('sort');
    this.addPanel('filter');
    this.update();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  isMountedIn(parent: HTMLElement): boolean {
    if (
      this.root.parentElement !== parent || !this.root.classList.contains('gtt-board-toolbar') ||
      this.input.parentElement !== this.root || this.clear.parentElement !== this.root
    ) return false;
    for (const { trigger, counter, popup } of this.panels.values()) {
      if (
        trigger.parentElement !== this.root || counter.parentElement !== trigger ||
        popup.parentElement !== this.root || !popup.classList.contains('gtt-board-popup')
      ) return false;
    }
    return true;
  }

  dispose(): void {
    // Google can reuse these very nodes for its own columns during a redraw.
    this.listeners.abort();
  }

  focusInput(): void {
    this.input.focus();
  }

  close(): void {
    for (const { popup } of this.panels.values()) {
      if (popup.matches(':popover-open')) popup.hidePopover();
    }
  }

  update(): void {
    if (this.locale !== i18n.getLocale()) {
      this.close();
      this.locale = i18n.getLocale();
    }
    const query = this.options.getQuery();
    if (this.input.value !== query) this.input.value = query;
    this.clear.hidden = !query;
    this.input.placeholder = t('search.placeholder');
    this.input.setAttribute('aria-label', t('search.input_aria'));
    this.clear.title = t('search.clear');
    this.clear.setAttribute('aria-label', this.clear.title);
    if (this.refresh) {
      this.refresh.title = t('search.refresh_title');
      this.refresh.setAttribute('aria-label', t('search.refresh_aria'));
    }
    const settings = this.options.getSettings();
    for (const [kind, { trigger, counter, popup }] of this.panels) {
      const count = kind === 'sort' ? settings.sorting.length : countFilters(settings.filters);
      const label = t(`board.${kind}`);
      const text = count ? String(count) : '';
      if (counter.textContent !== text) counter.textContent = text;
      trigger.title = label;
      trigger.setAttribute('aria-label', count ? `${label} (${count})` : label);
      popup.setAttribute('aria-label', label);
    }
  }

  private setQuery(): void {
    this.clear.hidden = !this.input.value;
    this.options.onQueryChange(this.input.value);
  }

  private addPanel(kind: Panel): void {
    const trigger = button(`gtt-board-trigger gtt-board-${kind}`, panelIcon(kind));
    const counter = document.createElement('span');
    trigger.append(counter);
    trigger.setAttribute('aria-haspopup', 'dialog');
    const popup = document.createElement('div');
    popup.className = `gtt-board-popup gtt-board-${kind}-popup`;
    popup.setAttribute('role', 'dialog');
    // The top layer avoids clipping inside native scrollers while inheriting theme tokens.
    popup.popover = 'auto';
    trigger.popoverTargetElement = popup;
    this.panels.set(kind, { trigger, counter, popup });
    this.root.append(trigger, popup);

    const position = (): void => {
      const { right, bottom } = this.root.getBoundingClientRect();
      const top = Math.max(8, Math.min(bottom + 6, window.innerHeight - 250));
      const offset = Math.max(8, window.innerWidth - right);
      popup.style.top = `${top}px`;
      popup.style.right = `${offset}px`;
      popup.style.maxWidth = `calc(100vw - ${offset + 8}px)`;
      popup.style.maxHeight = `calc(100dvh - ${top + 8}px)`;
    };
    popup.addEventListener('beforetoggle', (event) => {
      if (!popup.classList.contains('gtt-board-popup') || popup.parentElement !== this.root) return;
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        closeOtherFloatingPopups();
        this.populate(popup, kind);
        position();
        window.addEventListener('resize', position, { signal: this.listeners.signal });
      } else {
        window.removeEventListener('resize', position);
        popup.replaceChildren();
      }
    }, { signal: this.listeners.signal });
  }

  private populate(popup: HTMLElement, kind: Panel): void {
    const header = document.createElement('div');
    header.className = 'gtt-board-popup-header';
    const title = document.createElement('strong');
    title.textContent = t(`board.${kind}`);
    const draft = structuredClone(this.options.getSettings());
    const editor = new BoardRuleEditor(kind, draft, this.options);
    const reset = button('gtt-board-action', t('popup.footer.reset_btn'), () => {
      Object.assign(draft, defaultBoardSettings(this.options.id));
      editor.render();
    });
    header.append(panelIcon(kind), title, reset);
    const footer = document.createElement('div');
    footer.className = 'gtt-board-popup-footer';
    const cancel = button('gtt-board-action', t('tag_picker.cancel'), () => popup.hidePopover());
    const apply = button('gtt-board-action gtt-board-apply', t('board.apply'), () => {
      if (!editor.validate()) return;
      // Preserve changes received from another tab while this dialog was open.
      const latest = this.options.getSettings();
      const changes = kind === 'sort'
        ? { sorting: draft.sorting, groupBySort: draft.groupBySort }
        : {
            filters: draft.filters, showHiddenTasks: draft.showHiddenTasks,
            hideEmpty: this.options.singleColumn ? latest.hideEmpty : draft.hideEmpty,
          };
      popup.hidePopover();
      logger.info(kind === 'sort' ? 'board.sort' : 'board.filter', 'applied', {
        board: this.options.id, source: this.options.id === 'native' ? 'native' : 'board',
      });
      this.options.onApply({ ...latest, ...changes });
      this.update();
    });
    footer.append(cancel, apply);
    popup.append(header, editor.root, footer);
  }
}
