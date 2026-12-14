import { compileBoardView, includesCompleted } from '../domain/BoardView';
import { TaskSearchService } from '../domain/TaskSearchService';
import { t } from '../i18n/i18n';
import type { GoogleTaskList } from '../shared/types';
import type { BoardToolbarOptions } from '../ui/BoardToolbar';
import { NativeBoardTasks, type NativeRow } from './NativeBoardTasks';
import { GROUP_HEADER, isManualOrder, NativeSortLocks } from './NativeSort';

export const NATIVE_COLUMN = '.bRcSk[data-task-list-id]';
const HIGHLIGHT = 'gtt-native-board-match';
const search = new TaskSearchService();

// Google first mounts empty list shells. Loaded lists gain a tabindex and
// genuinely empty lists lose their list role once loading finishes.
const PENDING_LIST = '[jsname="rymPhb"][role="list"]:not([tabindex]):not(:has([data-task-id]))';

function isLoading(column: HTMLElement, includeCompleted: boolean): boolean {
  return !!column.querySelector(`[jsname="dITKB"] ${PENDING_LIST}`) ||
    (includeCompleted && !!column.querySelector(`[jsname="kjS44"] ${PENDING_LIST}`));
}

function rowHost(el: HTMLElement): HTMLElement {
  return el.closest<HTMLElement>('[role="listitem"]') ?? el;
}

function highlightText(el: HTMLElement, query: string, matches: Highlight): void {
  for (const label of el.querySelectorAll(
    '[jsname="GYcwYe"] [jsname="ok3btb"], [jsname="NorrI"] [jsname="ok3btb"], .gtt-tag-chip-label',
  )) {
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      for (const { start, end } of search.findMatchRanges(text.textContent ?? '', query)) {
        if (end > (text.nodeValue?.length ?? 0)) continue;
        const range = new Range();
        range.setStart(text, start);
        range.setEnd(text, end);
        matches.add(range);
      }
    }
  }
}

/** Never move Google's own elements. CSS ordering leaves its original task order intact. */
function sortRow(host: HTMLElement, rank: number | undefined): void {
  if (rank === undefined) {
    host.style.removeProperty('--gtt-rank');
  } else if (host.style.getPropertyValue('--gtt-rank') !== String(rank)) {
    host.style.setProperty('--gtt-rank', String(rank));
  }
}

function clearElement(el: HTMLElement): void {
  el.removeAttribute('data-gtt-board-hidden');
  el.removeAttribute('data-gtt-board-sorted');
  el.removeAttribute('data-gtt-board-completed');
  el.removeAttribute('data-gtt-board-combined');
  el.style.removeProperty('--gtt-rank');
}

export class NativeBoard {
  readonly counts = new Map<HTMLElement, number>();
  readonly tasks = new NativeBoardTasks();
  private readonly locks = new NativeSortLocks();
  private marked = new Set<HTMLElement>();
  private dragSource: HTMLElement | null = null;

  constructor(private readonly options: BoardToolbarOptions) {}

  start(): void {
    document.addEventListener('dragstart', this.handleDragStart, true);
    document.addEventListener('drop', this.handleDrop, true);
    document.addEventListener('dragend', this.handleDragEnd, true);
  }

  stop(): void {
    document.removeEventListener('dragstart', this.handleDragStart, true);
    document.removeEventListener('drop', this.handleDrop, true);
    document.removeEventListener('dragend', this.handleDragEnd, true);
    this.dragSource = null;
    this.locks.sync(new Map());
    this.marked.forEach(clearElement);
    this.marked.clear();
    this.counts.clear();
    this.tasks.update();
    CSS.highlights?.delete(HIGHLIGHT);
  }

  getLists(): GoogleTaskList[] {
    const lists = new Map<string, GoogleTaskList>();
    for (const column of this.counts.keys()) {
      const list = this.listFor(column);
      lists.set(list.id, list);
    }
    return [...lists.values()];
  }

  private listFor(column: HTMLElement): GoogleTaskList {
    const title = column.querySelector('h2')?.textContent?.trim() ?? '';
    return this.tasks.list(column.dataset.taskListId ?? '', title);
  }

  private readonly handleDragStart = (event: DragEvent): void => {
    const row = event.target instanceof Element ? event.target.closest('[data-task-id], [role="listitem"]') : null;
    this.dragSource = row?.closest('[data-gtt-board-sorted]') ? row.closest(NATIVE_COLUMN) : null;
  };

  private readonly handleDrop = (event: DragEvent): void => {
    if (
      this.dragSource && event.target instanceof Element && this.dragSource.contains(event.target) &&
      isManualOrder(this.dragSource) && !this.dragSource.querySelector(GROUP_HEADER)
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    this.dragSource = null;
  };

  private readonly handleDragEnd = (): void => {
    this.dragSource = null;
  };

  sync(
    columns: readonly HTMLElement[],
    rows: ReadonlyMap<HTMLElement, NativeRow[]>,
    hiddenListIds: ReadonlySet<string>,
  ): void {
    const query = this.options.getQuery().trim();
    const settings = this.options.getSettings();
    const view = compileBoardView(settings, query);
    const filtering = !!query || settings.filters.children.length > 0;
    const locks = new Map<HTMLElement, string>();
    const completed = includesCompleted(settings.filters);
    const highlights = query && CSS.highlights ? new Highlight() : null;
    const previous = this.marked;
    this.marked = new Set();
    this.counts.clear();
    for (const column of columns) {
      const headers = column.querySelectorAll<HTMLElement>(GROUP_HEADER);
      const sorting = settings.sorting.length > 0 && !headers.length && isManualOrder(column);
      const sortedLists = new Set<HTMLElement>();
      const visibleHosts = headers.length ? new Set<Element>() : null;
      if (!sorting && this.dragSource === column) this.dragSource = null;
      const all = rows.get(column) ?? [];
      const cards = this.tasks.cards(all, this.listFor(column));
      if (sorting) cards.sort((a, b) => view.compare(a.node, b.node));
      const ranks = new Map<NativeRow, number>();
      let done = 0;
      let count = 0;
      for (const card of cards) {
        if (card.row.hidden) continue;
        const editing = card.row.editing || card.children.some(child => child.editing);
        if (!editing && !view.matches(card.node)) continue;
        count++;
        if (card.row.completed) done++;
        for (const row of [card.row, ...card.children]) {
          ranks.set(row, count);
          if (highlights && !editing) highlightText(row.element, query, highlights);
        }
      }

      this.counts.set(column, count);
      if (sorting) {
        for (const list of column.querySelectorAll<HTMLElement>('[data-enable-task-keyboard-reorder]')) {
          locks.set(list, 'data-enable-task-keyboard-reorder');
        }
      }
      for (const row of all) {
        const host = rowHost(row.element);
        this.marked.add(host);
        const rank = ranks.get(row);
        const visible = rank !== undefined || row.editing;
        host.toggleAttribute('data-gtt-board-hidden', !visible);
        if (visible) visibleHosts?.add(host);
        sortRow(host, sorting ? rank : undefined);
        if (sorting && rank !== undefined && host.parentElement && host.parentElement !== column) {
          // Google separates reordering from transferring a card to a different list.
          locks.set(row.element, 'data-reorderable');
          sortedLists.add(host.parentElement);
        }
      }

      // Google may reuse or clone a previously sorted list for a different role.
      const section = column.querySelector<HTMLElement>('[jsname="wRRJxb"]');
      const wrappers = column.querySelectorAll<HTMLElement>('[data-gtt-board-sorted], [data-gtt-board-combined]');
      for (const list of wrappers) {
        if (!sortedLists.has(list)) list.removeAttribute('data-gtt-board-sorted');
        if (list !== section?.parentElement) list.removeAttribute('data-gtt-board-combined');
      }
      for (const list of sortedLists) {
        this.marked.add(list);
        list.toggleAttribute('data-gtt-board-sorted', true);
      }

      // A native date heading belongs to the following rows, up to the next heading.
      for (const header of headers) {
        this.marked.add(header);
        header.style.removeProperty('--gtt-rank');
        let visible = false;
        for (let row = header.nextElementSibling; row && !row.matches(GROUP_HEADER); row = row.nextElementSibling) {
          if (visibleHosts?.has(row)) {
            visible = true;
            break;
          }
        }
        header.toggleAttribute('data-gtt-board-hidden', !visible && all.length > 0);
      }

      // Google's completed section can be collapsed and paginated. Show the
      // matching loaded rows, preserving its native "more" control and state.
      const more = completed && !!section?.querySelector('[role="listitem"][data-type="5"]');
      if (section) {
        this.marked.add(section);
        section.toggleAttribute('data-gtt-board-hidden', !done && !more);
        const label = t('column.completed_toggle', { count: done });
        if (section.dataset.gttBoardCompleted !== label) section.dataset.gttBoardCompleted = label;
        // Native Google keeps completed and active rows in separate lists.
        // Only flatten their wrappers when a sort must interleave the two.
        const container = section.parentElement;
        if (container) {
          this.marked.add(container);
          container.toggleAttribute('data-gtt-board-combined', sorting && done > 0 && count > done);
        }
      }

      // A newly created empty Google list still needs its "Add task" action.
      // An unchecked list can still be mounted while Google transitions between views.
      const excluded = hiddenListIds.has(column.dataset.taskListId ?? '');
      const empty = !count && !more && (filtering || all.length > 0) && !isLoading(column, completed);
      column.toggleAttribute('data-gtt-board-hidden', excluded || (settings.hideEmpty && empty));
      this.marked.add(column);
    }
    this.locks.sync(locks);
    for (const el of previous) {
      if (!this.marked.has(el)) clearElement(el);
    }
    if (highlights?.size) CSS.highlights.set(HIGHLIGHT, highlights);
    else CSS.highlights?.delete(HIGHLIGHT);
  }
}
