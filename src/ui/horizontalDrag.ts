interface DragOptions {
  container: HTMLElement;
  attribute: string;
  handleSelector: string;
  rowSelector: string;
  autoScroll: boolean;
  items(source: HTMLElement): HTMLElement[];
  dragPreview(item: HTMLElement): HTMLElement;
  move(from: HTMLElement, to: HTMLElement): void;
}

/** Speed in CSS pixels per second. Scroll continuously even if the pointer stops. */
export function edgeSpeed(x: number, width: number): number {
  const edge = Math.min(64, width / 4);
  if (!edge || x < 0 || x > width) return 0;
  if (x < edge) return -900 * (1 - x / edge);
  if (x > width - edge) return 900 * (1 - (width - x) / edge);
  return 0;
}

/** A move inserts at the target's old index. Count the midpoints crossed
 * from the source, so both sides of a gap yield the same insertion point. */
export function dropIndex(source: number, centers: readonly number[], x: number): number {
  let index = source;
  while (index > 0 && x <= centers[index - 1]!) index--;
  while (index + 1 < centers.length && x >= centers[index + 1]!) index++;
  return index;
}

// Measure in scroll coordinates once per render. Moving the pointer or scrolling
// then needs only the container bounds, even on boards with hundreds of tags.
function measure(rows: HTMLElement[], offset: number, direction: number) {
  const rects = rows.map(row => row.getBoundingClientRect());
  const gap = Math.abs(rects[1]!.left - rects[0]!.left) - rects[0]!.width;
  const centers = rects.map(rect => direction * ((rect.left + rect.right) / 2 + offset));
  const next = rows[rows.length - 1]!.nextElementSibling?.getBoundingClientRect();
  const limit = next ? direction * ((direction > 0 ? next.left : next.right) + offset) : Infinity;
  return { rects, centers, offset, gap, limit };
}

/** Capture on the stable scroll container. Nothing is written to the native
 * drag payload, and a board redraw cannot turn a release into a card click. */
export function bindHorizontalDrag(options: DragOptions): void {
  const { container, attribute, handleSelector, rowSelector, items } = options;
  let active = false;
  container.addEventListener('pointerdown', event => {
    if (active || !event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
    const grip = event.target.closest<HTMLElement>(handleSelector);
    const item = grip?.closest<HTMLElement>(rowSelector);
    if (!grip || grip.matches(':disabled') || !item || !container.contains(item)) return;
    let rows = items(item);
    const index = rows.indexOf(item);
    if (index < 0 || rows.length < 2) return;

    // Focus also commits an in-progress rename in another column before capture.
    grip.focus({ preventScroll: true });
    if (!container.contains(item)) return;
    event.preventDefault();
    event.stopPropagation();
    const { pointerId, clientX: startX, clientY: startY } = event;
    container.setPointerCapture(pointerId);
    active = true;
    const session = new AbortController();
    const { signal } = session;
    const ids = rows.map(row => row.getAttribute(attribute));
    const direction = getComputedStyle(container).direction === 'rtl' ? -1 : 1;
    const marker = document.createElement('div');
    marker.className = 'gtt-reorder-line';
    marker.setAttribute('aria-hidden', 'true');
    let preview: HTMLElement | undefined;
    let x = startX;
    let y = startY;
    let layout: ReturnType<typeof measure> | undefined;
    let frame = 0;
    let last = performance.now();

    function cancel(): void {
      session.abort();
      active = false;
      cancelAnimationFrame(frame);
      if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
      rows[index]!.removeAttribute('data-gtt-dragging');
      container.removeAttribute('data-gtt-reordering');
      marker.remove();
      preview?.remove();
    }

    function locate(elapsed: number): HTMLElement | undefined {
      const area = container.getBoundingClientRect();
      if (!container.isConnected || !area.width || !area.height) {
        cancel();
        return;
      }
      // A background refresh can replace all nodes. Continue only when the
      // very same items are still visible in the same order.
      if (!container.contains(rows[index]!)) {
        const next = items(rows[index]!);
        if (next.length !== ids.length || next.some((row, i) => row.getAttribute(attribute) !== ids[i])) {
          cancel();
          return;
        }
        rows = next;
        layout = undefined;
        rows[index]!.dataset.gttDragging = '';
      }
      if (x < area.left || x > area.right || y < area.top || y > area.bottom) return;
      if (options.autoScroll && elapsed > 0) {
        const speed = edgeSpeed(x - area.left, area.width);
        if (speed) container.scrollLeft += speed * Math.min(elapsed, 40) / 1000;
      }
      const offset = container.scrollLeft - area.left;
      layout ??= measure(rows, offset, direction);
      const pointer = direction * (x + offset);
      if (pointer >= layout.limit) return; // A fixed trailing column is not a drop target.
      const target = dropIndex(index, layout.centers, pointer);
      if (target === index) return;
      const rect = layout.rects[target]!;
      const after = (target > index) === (direction > 0);
      const edge = after ? rect.right + layout.gap / 2 : rect.left - layout.gap / 2;
      const line = edge + layout.offset - offset;
      marker.style.left = Math.max(area.left, Math.min(line, area.right - 3)) + 'px';
      marker.style.top = area.top + 'px';
      marker.style.height = container.clientHeight + 'px';
      return rows[target];
    }

    function draw(now: number): void {
      const target = locate(now - last);
      if (signal.aborted) return;
      last = now;
      if (marker.hidden !== !target) marker.hidden = !target;
      const left = Math.max(4, Math.min(x - 18, window.innerWidth - preview!.offsetWidth - 4));
      const top = Math.max(4, Math.min(y - 18, window.innerHeight - preview!.offsetHeight - 4));
      preview!.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      frame = requestAnimationFrame(draw);
    }

    container.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (preview || Math.hypot(x - startX, y - startY) < 5) return;
      preview = options.dragPreview(rows[index]!);
      preview.inert = true;
      preview.setAttribute('aria-hidden', 'true');
      marker.hidden = true;
      container.dataset.gttReordering = '';
      rows[index]!.dataset.gttDragging = '';
      container.parentElement!.append(preview, marker);
      draw(performance.now());
    }, { signal });
    container.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      const target = preview ? locate(0) : undefined;
      if (signal.aborted) return;
      cancel();
      if (target) options.move(rows[index]!, target);
    }, { signal });
    for (const type of ['lostpointercapture', 'pointercancel'] as const) {
      // When the board is detached, capture is lost on document itself.
      document.addEventListener(type, e => { if (e.pointerId === pointerId) cancel(); }, { capture: true, signal });
    }
    window.addEventListener('blur', cancel, { signal });
    document.addEventListener('visibilitychange', cancel, { signal });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      cancel();
    }, { capture: true, signal });
  });
}
