import type { GoogleTaskList } from '../shared/types';
import { columnActions } from '../ui/ColumnActions';
import { collectCandidateDomIds } from './DomBridge';
import { NATIVE_COLUMN, NATIVE_LISTS_SCROLLER } from './NativeBoard';
import { isVisibleBoardPart } from './NativeVisibility';

const HEADING = '.TlMQ8b > h2';
const OPTIONS = '[role="option"][data-task-list-id]';
const ACTIONS = 'gtt-list-actions';
const HOST = 'gtt-column-actions-host';
const DELETED = 'data-gtt-list-deleted';

interface List {
  id: string;
  title: string;
  canDelete: boolean;
}

interface Mounted extends List {
  actions: HTMLElement;
  buttons: Element[];
}

interface ConfirmedChange {
  previous: Set<string>;
  title: string | null;
}

interface Options {
  onRename: (domListId: string, title: string, next: string) => void | Promise<void>;
  onDelete: (domListId: string, title: string) => void | Promise<void>;
}

function listOf(heading: HTMLElement): List | undefined {
  const column = heading.closest<HTMLElement>(NATIVE_COLUMN);
  const id = column?.dataset.taskListId;
  const title = heading.textContent.trim();
  const flags = heading.parentElement?.parentElement?.dataset;
  if (!id || !title || column?.hasAttribute(DELETED) || id === '~starred' || flags?.isStarredView === 'true' ||
    flags?.isGroupTaskList === 'true' || flags?.canRenameTaskLists === 'false') return;
  const canDelete = id !== '~default' && id !== '@default' &&
    flags?.canDeleteCurrentList !== 'false' && flags?.canDeleteTaskLists !== 'false';
  return { id, title, canDelete };
}

function headerChanged(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (!target) return false;
  if (record.attributeName === 'class') return target.matches(`.TlMQ8b, ${ACTIONS}`);
  if (target.closest('.gtt-root, [data-task-id], [data-gtt-native-column-count]')) return false;
  if (record.type === 'attributes' || target.closest(`.TlMQ8b, ${OPTIONS}`)) return true;
  if (record.type === 'characterData') return false;
  const selector = `${NATIVE_COLUMN}, .TlMQ8b, ${OPTIONS}`;
  return [...record.addedNodes, ...record.removedNodes].some(node =>
    node instanceof Element && (node.matches(selector) || node.querySelector(selector)));
}

/** Google's renderer can reuse a div in front of the options menu as its own menu.
 * Only own the distinct trailing element. The menu stays under Google's control. */
export class NativeListActions {
  private observer?: MutationObserver;
  private enabled = false;
  private frame?: number;
  private readonly mounted = new Map<HTMLElement, Mounted>();
  private readonly changes = new Map<string, ConfirmedChange>();

  constructor(private readonly options: Options) {}

  start(): void {
    if (this.observer) return;
    this.observer = new MutationObserver(records => {
      if (!this.enabled && !this.changes.size) return;
      if (this.frame !== undefined || !records.some(headerChanged)) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.sync();
      });
    });
    this.observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributeFilter: [
        'class', 'data-task-list-id', 'data-title', 'data-is-starred-view', 'data-is-group-task-list',
        'data-can-delete-current-list', 'data-can-delete-task-lists', 'data-can-rename-task-lists',
      ],
    });
    this.sync();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.clear();
    this.changes.clear();
    for (const el of document.querySelectorAll(`[${DELETED}]`)) el.removeAttribute(DELETED);
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    if (enabled && this.observer) this.sync();
    if (!enabled) this.clear();
  }

  refreshLocale(): void {
    if (this.enabled && this.observer) this.sync(true);
  }

  /** A successful API write can reach the extension before Google's view refreshes. */
  confirmed(list: GoogleTaskList, title: string | null): void {
    if (!this.observer) return;
    const ids = collectCandidateDomIds(list.id);
    if (list.isDefault) ids.push('~default');
    const previous = this.changes.get(list.id)?.previous ?? new Set<string>();
    if (title === null) previous.clear();
    else previous.add(list.title.trim());
    const change = { previous, title };
    for (const id of ids) this.changes.set(id, change);
    this.sync();
  }

  private syncLabels(): void {
    const refreshed = new Set<ConfirmedChange>();
    for (const node of document.querySelectorAll<HTMLElement>(`${NATIVE_COLUMN}, ${OPTIONS}, [${DELETED}]`)) {
      const id = node.dataset.taskListId;
      const change = id ? this.changes.get(id) : undefined;
      node.toggleAttribute(DELETED, change?.title === null);
      if (!change?.title) continue;
      const sidebar = node.matches(OPTIONS);
      const label = node.querySelector<HTMLElement>(sidebar ? '[jsname="K4r5Ff"]' : HEADING);
      // Google owns data-title. Retire our override when its model catches up, so
      // renaming back to a previous name via the three-dot menu still works.
      const source = !sidebar && label?.parentElement?.parentElement?.dataset.title?.trim();
      if (source && (source === change.title || !change.previous.has(source))) {
        refreshed.add(change);
        if (source !== change.title) continue;
      }
      const text = label?.firstChild;
      const old = text?.textContent?.trim();
      // Keep the native node, listeners, count and markup intact. A different name
      // from Google takes precedence over a delayed rendering of our own edit.
      if (!text || text.nodeType !== Node.TEXT_NODE || !old || old === change.title || !change.previous.has(old)) continue;
      text.textContent = change.title;
      const aria = node.getAttribute('aria-label');
      if (aria?.startsWith(old + '. ')) node.setAttribute('aria-label', change.title + aria.slice(old.length));
    }
    for (const [id, change] of this.changes) {
      if (refreshed.has(change)) this.changes.delete(id);
    }
  }

  private clear(): void {
    for (const [heading, entry] of this.mounted) this.remove(heading, entry);
    this.mounted.clear();
  }

  private remove(heading: HTMLElement, { actions }: Mounted): void {
    heading.parentElement?.classList.remove(HOST);
    if (actions.matches(ACTIONS)) actions.remove();
    const input = heading.previousElementSibling as HTMLElement | null;
    if (input?.matches('.gtt-column-name-input')) {
      // Detach the controls first so leaving a board cannot submit an unfinished edit.
      input.blur();
      input.remove();
      heading.classList.remove('gtt-column-renaming');
    }
  }

  private sync(force = false): void {
    if (this.changes.size) this.syncLabels();
    if (!this.enabled) return;
    const headings = document.querySelectorAll<HTMLElement>(`${NATIVE_LISTS_SCROLLER} ${NATIVE_COLUMN} ${HEADING}`);
    const current = new Set(headings);
    for (const [heading, previous] of this.mounted) {
      const list = current.has(heading) && listOf(heading);
      const { actions, buttons } = previous;
      if (!force && list && previous.id === list.id && previous.title === list.title &&
          previous.canDelete === list.canDelete && actions.parentElement === heading.parentElement &&
          actions.matches(`${ACTIONS}.gtt-column-actions[data-gtt-list-actions]`) &&
          actions.childElementCount === buttons.length && buttons.every(button => button.parentElement === actions)) {
        if (!actions.parentElement?.classList.contains(HOST)) actions.parentElement?.classList.add(HOST);
        continue;
      }
      this.mounted.delete(heading);
      this.remove(heading, previous);
    }
    for (const heading of headings) {
      const header = heading.parentElement;
      if (!header || heading.closest('.gtt-root')) continue;
      // Cloned Google headers carry our attributes but no listeners.
      const mounted = this.mounted.get(heading);
      for (const copy of header.querySelectorAll(`:scope > ${ACTIONS}`)) {
        if (copy !== mounted?.actions) copy.remove();
      }
      if (mounted) continue;
      const list = listOf(heading);
      if (!list) continue;
      const { id, title, canDelete } = list;
      const valid = () => {
        const current = listOf(heading);
        return this.mounted.get(heading)?.actions === actions && heading.isConnected &&
          current?.id === id && current.title === title && current.canDelete === canDelete &&
          !heading.closest('.gtt-workspace-custom-active') && isVisibleBoardPart(header);
      };
      const actions: HTMLElement = columnActions({
        kind: 'list', title, heading, container: document.createElement(ACTIONS),
        onRename: next => { if (valid()) return this.options.onRename(id, title, next); },
        onDelete: canDelete ? () => { if (valid()) return this.options.onDelete(id, title); } : undefined,
      });
      actions.dataset.gttListActions = '';
      header.classList.add(HOST);
      header.append(actions);
      this.mounted.set(heading, { ...list, actions, buttons: Array.from(actions.children) });
    }
  }
}
