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

const ROW = '[data-gtt-tab-id]';
const GRIP = '[data-gtt-tab-grip]';

/** Only accept drags started in this tab list. Keep Google's list and task drags separate. */
export function bindTabReorder(
  container: HTMLElement, onMove: (from: TabId, to: TabId) => void,
): void {
  let source: HTMLElement | null = null;
  let target: HTMLElement | null = null;
  function clear(): void {
    source?.removeAttribute('data-gtt-dragging');
    target?.removeAttribute('data-gtt-drop');
    source = target = null;
  }
  function move(from: HTMLElement, to: HTMLElement, focus: boolean): void {
    const a = from.dataset.gttTabId;
    const b = to.dataset.gttTabId;
    if (!isTabId(a) || !isTabId(b) || a === b) return;
    onMove(a, b);
    if (focus) {
      container.querySelector<HTMLElement>(`[data-gtt-tab-id="${a}"] ${GRIP}`)?.focus();
    }
  }
  function over(event: DragEvent): HTMLElement | null {
    if (!source || !(event.target instanceof Element)) return null;
    const row = event.target.closest<HTMLElement>(ROW);
    if (!row || !container.contains(row) || row.hidden) return null;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    return row;
  }
  container.addEventListener('dragstart', event => {
    if (!(event.target instanceof Element) ||
        !event.target.matches('[data-gtt-tab-drag], ' + GRIP)) return;
    const row = event.target.closest<HTMLElement>(ROW);
    if (!row || !event.dataTransfer) return;
    event.stopPropagation();
    clear();
    source = row;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-tasktags-tab', row.dataset.gttTabId!);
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
    if (!(event.target instanceof Element) || !event.target.closest(GRIP)) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.stopPropagation();
    event.preventDefault();
    const row = event.target.closest<HTMLElement>(ROW);
    if (!row) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>(ROW)).filter(el => !el.hidden);
    const destination = rows[rows.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1)];
    if (destination) move(row, destination, true);
  });
}
