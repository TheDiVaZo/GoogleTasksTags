import { canMatchCompleted, compileBoardView } from '../domain/BoardView';
import { BOARDS } from '../domain/BoardDefinitions';
import { TaskSearchService } from '../domain/TaskSearchService';
import { t } from '../i18n/i18n';
import type { GoogleTaskList } from '../shared/types';
import type { BoardToolbarOptions } from '../ui/BoardToolbar';
import { NativeBoardTasks, type NativeRow } from './NativeBoardTasks';
import { isVisibleBoardPart } from './NativeVisibility';

export const NATIVE_COLUMN = '.bRcSk[data-task-list-id]';
export const NATIVE_LISTS_SCROLLER = '.ieAuaf > .Hm4iQb';
const GROUP_HEADER = '[role="listitem"][data-type="1"]';
const HIGHLIGHT = 'gtt-native-board-match';
const search = new TaskSearchService();

// Google first mounts empty list shells. Loaded lists gain a tabindex and
// genuinely empty lists lose their list role once loading finishes.
const PENDING_LIST = '[jsname="rymPhb"][role="list"]:not([tabindex]):not(:has([data-task-id]))';

function isLoading(column: HTMLElement, includeCompleted: boolean): boolean {
  return !!column.querySelector(`[jsname="dITKB"] ${PENDING_LIST}`) ||
    (includeCompleted && !!column.querySelector(`[jsname="kjS44"] ${PENDING_LIST}`));
}

/** Google switches the menu selection before it has mounted the selected lists. */
export function isAllTasksBoardReady(selectedLists: number | undefined): boolean {
  const boards = document.querySelectorAll<HTMLElement>(NATIVE_LISTS_SCROLLER);
  for (const board of Array.from(boards).reverse()) {
    if (!isVisibleBoardPart(board)) continue;
    // Filters can hide every column. Only the scroller itself needs to be visible.
    const columns = board.querySelectorAll<HTMLElement>(NATIVE_COLUMN);
    if (columns.length < (selectedLists ?? 1)) return false;
    return Array.from(columns).every(column =>
      !!column.querySelector('[jsname="dITKB"]') && !isLoading(column, false));
  }
  return false;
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

function clearElement(el: HTMLElement): void {
  el.removeAttribute('data-gtt-board-hidden');
  el.removeAttribute('data-gtt-board-completed');
  el.removeAttribute('data-gtt-board-revealed');
}

export class NativeBoard {
  readonly counts = new Map<HTMLElement, number>();
  readonly tasks = new NativeBoardTasks();
  private marked = new Set<HTMLElement>();

  constructor(private readonly options: BoardToolbarOptions) {}

  stop(): void {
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

  sync(
    columns: readonly HTMLElement[],
    rows: ReadonlyMap<HTMLElement, NativeRow[]>,
    hiddenListIds: ReadonlySet<string>,
  ): void {
    const query = this.options.getQuery().trim();
    const settings = this.options.getSettings();
    const systemFilters = BOARDS[this.options.id].systemFilters(query);
    const view = compileBoardView(settings, systemFilters);
    const filtering = systemFilters.children.length > 0 || settings.filters.children.length > 0;
    const completed = canMatchCompleted(systemFilters) && canMatchCompleted(settings.filters);
    const highlights = query && CSS.highlights ? new Highlight() : null;
    const previous = this.marked;
    this.marked = new Set();
    this.counts.clear();
    for (const column of columns) {
      const headers = column.querySelectorAll<HTMLElement>(GROUP_HEADER);
      const visibleHosts = headers.length ? new Set<Element>() : null;
      const all = rows.get(column) ?? [];
      const cards = this.tasks.cards(all, this.listFor(column));
      const visibleRows = new Map<NativeRow, boolean>();
      let revealedCount = 0;
      let done = 0;
      let count = 0;
      for (const card of cards) {
        if (card.row.hidden) continue;
        const editing = card.row.editing || card.children.some(child => child.editing);
        if (!editing && !view.matches(card.node)) continue;
        count++;
        if (card.row.revealed) revealedCount++;
        if (card.row.completed) done++;
        for (const row of [card.row, ...card.children]) {
          visibleRows.set(row, !!card.row.revealed && !row.editing);
          if (highlights && !editing) highlightText(row.element, query, highlights);
        }
      }

      this.counts.set(column, count);
      for (const row of all) {
        const host = rowHost(row.element);
        this.marked.add(host);
        const visible = visibleRows.has(row) || row.editing;
        host.toggleAttribute('data-gtt-board-hidden', !visible);
        host.toggleAttribute('data-gtt-board-revealed', visibleRows.get(row) === true);
        if (visible) visibleHosts?.add(host);
      }

      // A native date heading belongs to the following rows, up to the next heading.
      for (const header of headers) {
        this.marked.add(header);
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
      const section = column.querySelector<HTMLElement>('[jsname="wRRJxb"]');
      const more = completed && !!section?.querySelector('[role="listitem"][data-type="5"]');
      if (section) {
        this.marked.add(section);
        section.toggleAttribute('data-gtt-board-hidden', !done && !more);
        const label = t('column.completed_toggle', { count: done });
        if (section.dataset.gttBoardCompleted !== label) section.dataset.gttBoardCompleted = label;
      }

      // A newly created empty Google list still needs its "Add task" action.
      // An unchecked list can still be mounted while Google transitions between views.
      const excluded = hiddenListIds.has(column.dataset.taskListId ?? '');
      // The title changes only if removing the revealed cards would hide this column.
      const hideWhenEmpty = settings.hideEmpty && count === revealedCount && !more &&
        (filtering || all.length > 0) && !isLoading(column, completed);
      column.toggleAttribute('data-gtt-board-hidden', excluded || (hideWhenEmpty && !count));
      column.toggleAttribute('data-gtt-board-revealed', !excluded && hideWhenEmpty && count > 0);
      this.marked.add(column);
    }
    for (const el of previous) {
      if (!this.marked.has(el)) clearElement(el);
    }
    if (highlights?.size) CSS.highlights.set(HIGHLIGHT, highlights);
    else CSS.highlights?.delete(HIGHLIGHT);
  }
}
