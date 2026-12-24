import { t } from '../i18n/i18n';
import { isTabId, type TabId } from '../settings/tabs';
import { Icons } from './icons';

export function tabIcon(id: TabId, active = false, size = 20): SVGSVGElement {
  switch (id) {
    case 'all': return Icons.tasks(size);
    case 'starred': return active ? Icons.starFilled(size) : Icons.starOutline(size);
    case 'search': return Icons.filterSearch(size);
    case 'lists': return Icons.list(size);
    case 'tags': return Icons.labelTag(size);
  }
}

export function dragGripIcon(): SVGSVGElement {
  return Icons.dragGrip(18);
}

export function createTagGrip(tag: string): HTMLButtonElement {
  return createGrip('tag', t('tags.move', { tag }));
}

export function createGrip(kind: 'tag' | 'subtask', label: string): HTMLButtonElement {
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.draggable = true;
  grip.title = label;
  grip.setAttribute('aria-label', grip.title);
  grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  grip.setAttribute(`data-gtt-${kind}-grip`, '');
  grip.append(dragGripIcon());
  grip.addEventListener('click', event => event.stopPropagation());
  return grip;
}

export function bindTabReorder(
  container: HTMLElement, onMove: (from: TabId, to: TabId) => void,
): void {
  bindReorder(container, 'tab', (from, to) => {
    if (isTabId(from) && isTabId(to)) onMove(from, to);
  });
}

export function bindTagReorder(container: HTMLElement, onMove: (from: string, to: string) => void): void {
  bindReorder(container, 'tag', onMove);
}

export function bindSubtaskReorder(container: HTMLElement, onMove: (from: string, to: string) => void): void {
  bindReorder(container, 'subtask', onMove);
}

/** Reordering stays within the originating list and, for subtasks, the same status group. */
function bindReorder(
  container: HTMLElement, kind: 'tab' | 'tag' | 'subtask', onMove: (from: string, to: string) => void,
): void {
  const attribute = kind === 'tab' ? 'data-gtt-tab-id' : 'data-gtt-' + kind;
  const rowSelector = `[${attribute}]`;
  const gripSelector = `[data-gtt-${kind}-grip]`;
  const dragSelector = kind === 'tab' ? '[data-gtt-tab-drag], ' + gripSelector : gripSelector;
  let source: HTMLElement | null = null;
  let target: HTMLElement | null = null;
  function clear(): void {
    source?.removeAttribute('data-gtt-dragging');
    target?.removeAttribute('data-gtt-drop');
    source = target = null;
  }
  function move(from: HTMLElement, to: HTMLElement, focus: boolean): void {
    const a = from.getAttribute(attribute);
    const b = to.getAttribute(attribute);
    if (!a || !b || a === b) return;
    onMove(a, b);
    if (focus) {
      container.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(a)}"] ${gripSelector}`)?.focus();
    }
  }
  function over(event: DragEvent): HTMLElement | null {
    if (!source || !container.contains(source) || !(event.target instanceof Element)) return null;
    const row = event.target.closest<HTMLElement>(rowSelector);
    if (!row || !container.contains(row) || row.hidden ||
        row.dataset.gttReorderGroup !== source.dataset.gttReorderGroup) return null;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    return row;
  }
  container.addEventListener('dragstart', event => {
    if (!(event.target instanceof Element) || !event.target.matches(dragSelector)) return;
    const row = event.target.closest<HTMLElement>(rowSelector);
    if (!row || row.hidden || !container.contains(row) || !event.dataTransfer) return;
    event.stopPropagation();
    clear();
    if (event.target.matches(':disabled')) {
      event.preventDefault();
      return;
    }
    source = row;
    event.dataTransfer.effectAllowed = 'move';
    // Keep user data out of the payload if the user drags outside the extension.
    event.dataTransfer.setData('application/x-tasktags-' + kind, kind === 'tab' ? row.dataset.gttTabId! : kind);
    event.dataTransfer.setDragImage(row, 16, 16);
    row.dataset.gttDragging = '';
  });
  container.addEventListener('dragover', event => {
    const row = over(event);
    if (!source || row === target) return;
    target?.removeAttribute('data-gtt-drop');
    target = row;
    if (row && row !== source) {
      row.dataset.gttDrop = source.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING
        ? 'after' : 'before';
    }
  });
  container.addEventListener('dragleave', event => {
    if (event.relatedTarget instanceof Node && container.contains(event.relatedTarget)) return;
    target?.removeAttribute('data-gtt-drop');
    target = null;
  });
  container.addEventListener('drop', event => {
    const row = over(event);
    const from = source;
    clear();
    if (from && row) move(from, row, false);
  });
  container.addEventListener('dragend', clear);
  container.addEventListener('keydown', event => {
    if (!(event.target instanceof Element) || !event.target.closest(gripSelector)) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.stopPropagation();
    event.preventDefault();
    const row = event.target.closest<HTMLElement>(rowSelector);
    if (!row || row.hidden || event.target.matches(':disabled')) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(rowSelector))
      .filter(el => !el.hidden && el.dataset.gttReorderGroup === row.dataset.gttReorderGroup);
    const destination = rows[rows.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1)];
    if (destination) move(row, destination, true);
  });
}
