import { bindHorizontalDrag } from './horizontalDrag';

type ReorderOptions = {
  container: HTMLElement;
  attribute: string;
  handleSelector: string;
  onMove(from: string, to: string): void;
} & (
  | { axis: 'vertical'; dragSelector?: string; mimeType: string; payload(item: HTMLElement): string }
  | { axis: 'horizontal'; autoScroll: boolean; dragPreview(item: HTMLElement): HTMLElement }
);

/** Delegate from the persistent container. Move by item identity even when a
 * view omits some entries from the full order, and refocus after a redraw. */
export function bindReorder(options: ReorderOptions): void {
  const { container, attribute, handleSelector, onMove } = options;
  const rowSelector = `[${attribute}]`;
  const horizontal = options.axis === 'horizontal';
  const items = (source: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>(rowSelector))
    .filter(el => !el.hidden && el.dataset.gttReorderGroup === source.dataset.gttReorderGroup);

  function move(from: HTMLElement, to: HTMLElement, focus = false): void {
    const a = from.getAttribute(attribute);
    const b = to.getAttribute(attribute);
    if (!a || !b || a === b) return;
    onMove(a, b);
    if (focus) {
      const grip = container.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(a)}"] ${handleSelector}`);
      if (horizontal) {
        grip?.focus({ preventScroll: true });
        grip?.closest(rowSelector)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else {
        grip?.focus();
      }
    }
  }

  container.addEventListener('keydown', event => {
    if (!(event.target instanceof Element) || !event.target.closest(handleSelector)) return;
    const back = horizontal ? 'ArrowLeft' : 'ArrowUp';
    const forward = horizontal ? 'ArrowRight' : 'ArrowDown';
    if (event.key !== back && event.key !== forward) return;
    event.stopPropagation();
    event.preventDefault();
    if (horizontal && container.dataset.gttReordering !== undefined) return;
    const row = event.target.closest<HTMLElement>(rowSelector);
    if (!row || row.hidden || event.target.matches(':disabled')) return;
    const rows = items(row);
    const rtl = horizontal && getComputedStyle(container).direction === 'rtl';
    const step = (event.key === back) !== rtl ? -1 : 1;
    const destination = rows[rows.indexOf(row) + step];
    if (destination) move(row, destination, true);
  });

  if (options.axis === 'horizontal') {
    bindHorizontalDrag({ ...options, rowSelector, items, move });
    return;
  }

  // Retain native drag events for the sidebar, settings and subtask lists.
  const { dragSelector = handleSelector, mimeType, payload } = options;
  let source: HTMLElement | null = null;
  let target: HTMLElement | null = null;
  function clear(): void {
    source?.removeAttribute('data-gtt-dragging');
    target?.removeAttribute('data-gtt-drop');
    source = target = null;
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
    event.dataTransfer.setData(mimeType, payload(row));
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
    if (from && row) move(from, row);
  });
  container.addEventListener('dragend', clear);
}
