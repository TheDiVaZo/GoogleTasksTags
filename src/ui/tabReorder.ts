import { t } from '../i18n/i18n';
import { isTabId, type TabId } from '../settings/tabs';
import { bindReorder } from './ReorderController';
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

export function createGrip(kind: 'tag' | 'subtask' | 'column', label: string): HTMLButtonElement {
  const grip = document.createElement('button');
  grip.type = 'button';
  grip.draggable = kind !== 'column';
  grip.title = label;
  grip.setAttribute('aria-label', grip.title);
  grip.setAttribute('aria-keyshortcuts', kind === 'column' ? 'ArrowLeft ArrowRight' : 'ArrowUp ArrowDown');
  grip.setAttribute(`data-gtt-${kind}-grip`, '');
  grip.append(dragGripIcon());
  grip.addEventListener('click', event => event.stopPropagation());
  return grip;
}

export function bindTabReorder(
  container: HTMLElement, onMove: (from: TabId, to: TabId) => void,
): void {
  bindListReorder(container, 'tab', (from, to) => {
    if (isTabId(from) && isTabId(to)) onMove(from, to);
  });
}

export function bindTagReorder(container: HTMLElement, onMove: (from: string, to: string) => void): void {
  bindListReorder(container, 'tag', onMove);
}

export function bindSubtaskReorder(container: HTMLElement, onMove: (from: string, to: string) => void): void {
  bindListReorder(container, 'subtask', onMove);
}

function bindListReorder(
  container: HTMLElement, kind: 'tab' | 'tag' | 'subtask', onMove: (from: string, to: string) => void,
): void {
  const handleSelector = `[data-gtt-${kind}-grip]`;
  bindReorder({
    container, axis: 'vertical', onMove, handleSelector,
    attribute: kind === 'tab' ? 'data-gtt-tab-id' : 'data-gtt-' + kind,
    dragSelector: kind === 'tab' ? '[data-gtt-tab-drag], ' + handleSelector : handleSelector,
    mimeType: 'application/x-tasktags-' + kind,
    payload: row => kind === 'tab' ? row.dataset.gttTabId! : kind,
  });
}

export function bindTagColumnReorder(container: HTMLElement, onMove: (from: string, to: string) => void): void {
  bindReorder({
    container, axis: 'horizontal', autoScroll: true, onMove,
    attribute: 'data-gtt-tag-column', handleSelector: '[data-gtt-column-grip]',
    dragPreview: column => {
      const preview = column.querySelector('.gtt-column-title-wrap')!.cloneNode(true) as HTMLElement;
      preview.querySelector('button')?.remove();
      preview.classList.add('gtt-column-preview');
      return preview;
    },
  });
}
