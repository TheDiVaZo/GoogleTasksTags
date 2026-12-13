import { t } from '../i18n/i18n';
import type { GoogleTaskList } from '../shared/types';
import { Icons } from './icons';
import {
  closeOtherFloatingPopups,
  type FloatingPopupController,
  registerFloatingPopup,
} from './popupManager';

export interface ListPickerOptions {
  anchorKey: string;
  anchorEl: HTMLElement;
  triggerEl: HTMLElement;
  currentListId: string;
  availableLists: GoogleTaskList[];
  isDark: boolean;
  onSelectList: (list: GoogleTaskList) => void | Promise<void>;
  onCreateList: (title: string) => void | Promise<void>;
  onClose?: () => void;
}

export interface ListPickerHandle {
  readonly element: HTMLElement;
  readonly anchorKey: string;
  close: () => void;
}

interface ActiveListPickerState {
  anchorKey: string;
  element: HTMLElement;
  close: () => void;
}

const MAX_LIST_TITLE_LENGTH = 1024;
let activeListPicker: ActiveListPickerState | null = null;

export function closeActiveListPicker(): void {
  activeListPicker?.close();
}

export function syncActiveListPickerTheme(isDark: boolean): void {
  if (!activeListPicker) {
    return;
  }
  activeListPicker.element.classList.toggle('gtt-theme-dark', isDark);
  activeListPicker.element.classList.toggle('gtt-theme-light', !isDark);
}

const listPopupController: FloatingPopupController = {
  close: closeActiveListPicker,
  syncTheme: syncActiveListPickerTheme,
};

registerFloatingPopup(listPopupController);

/**
 * Opens a floating Material 3 list picker popup mounted on `document.body` (`position: fixed`)
 * anchored to the task's list badge. Allows moving a task to another existing Google Tasks list
 * or creating a brand-new list directly from the search query.
 */
export function openListPickerPopup(options: ListPickerOptions): ListPickerHandle | null {
  const wasSameAnchor =
    activeListPicker !== null &&
    activeListPicker.element.isConnected &&
    activeListPicker.anchorKey === options.anchorKey;

  closeActiveListPicker();
  closeOtherFloatingPopups(listPopupController);
  if (wasSameAnchor) {
    return null;
  }

  const lists = [...options.availableLists];

  const pickerEl = document.createElement('div');
  pickerEl.className = options.isDark
    ? 'gtt-tag-picker gtt-list-picker gtt-theme-dark'
    : 'gtt-tag-picker gtt-list-picker gtt-theme-light';
  pickerEl.dataset.gttListPicker = 'true';
  pickerEl.setAttribute('role', 'dialog');
  pickerEl.setAttribute('aria-label', t('list_picker.dialog_aria'));

  const stopBubble = (event: Event): void => {
    event.stopPropagation();
  };
  pickerEl.addEventListener('pointerdown', stopBubble);
  pickerEl.addEventListener('mousedown', stopBubble);
  pickerEl.addEventListener('click', stopBubble);
  pickerEl.addEventListener('keydown', stopBubble);
  pickerEl.addEventListener('keyup', stopBubble);
  pickerEl.addEventListener('keypress', stopBubble);

  // Header row: search/create input + right-side cancel "×" button
  const header = document.createElement('div');
  header.className = 'gtt-tag-picker-header';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'gtt-tag-picker-input';
  input.placeholder = t('list_picker.placeholder');
  input.setAttribute('aria-label', t('list_picker.input_aria'));
  input.autocomplete = 'off';
  input.spellcheck = false;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gtt-tag-picker-close';
  closeBtn.title = t('list_picker.cancel');
  closeBtn.setAttribute('aria-label', t('list_picker.close_aria'));
  closeBtn.appendChild(Icons.close(16));

  header.appendChild(input);
  header.appendChild(closeBtn);
  pickerEl.appendChild(header);

  const hintEl = document.createElement('div');
  hintEl.className = 'gtt-tag-picker-hint';
  hintEl.hidden = true;
  pickerEl.appendChild(hintEl);

  const listEl = document.createElement('div');
  listEl.className = 'gtt-tag-picker-list';
  listEl.setAttribute('role', 'listbox');
  pickerEl.appendChild(listEl);

  let closed = false;
  let preferredPlacement: 'below' | 'above' | null = null;

  const positionPopup = (): void => {
    if (closed || !pickerEl.isConnected) {
      return;
    }
    if (!options.triggerEl.isConnected && !options.anchorEl.isConnected) {
      close();
      return;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 8;
    const gap = 6;

    const triggerRect = options.triggerEl.getBoundingClientRect();
    const anchorRect = options.anchorEl.getBoundingClientRect();
    const hasTriggerRect = triggerRect.width > 0 || triggerRect.height > 0;
    const hasAnchorRect = anchorRect.width > 0 || anchorRect.height > 0;

    if (!hasTriggerRect && !hasAnchorRect) {
      close();
      return;
    }

    const refRect = hasTriggerRect ? triggerRect : anchorRect;
    if (
      refRect.bottom < 0 ||
      refRect.top > viewportH ||
      refRect.right < 0 ||
      refRect.left > viewportW
    ) {
      close();
      return;
    }

    const desiredWidth = Math.min(
      264,
      Math.max(224, hasAnchorRect ? Math.round(anchorRect.width) : 240),
      viewportW - margin * 2,
    );
    pickerEl.style.width = `${desiredWidth}px`;

    const popupHeight = pickerEl.offsetHeight || 160;
    const anchorBottom = hasAnchorRect
      ? Math.max(refRect.bottom, anchorRect.bottom)
      : refRect.bottom;
    const anchorTop = hasAnchorRect
      ? Math.min(refRect.top, anchorRect.top)
      : refRect.top;

    const spaceBelow = viewportH - anchorBottom - gap - margin;
    const spaceAbove = anchorTop - gap - margin;

    if (preferredPlacement === null) {
      preferredPlacement =
        spaceBelow >= popupHeight || spaceBelow >= spaceAbove ? 'below' : 'above';
    }

    let top: number;
    if (preferredPlacement === 'above' && spaceAbove >= 80) {
      top = Math.max(margin, anchorTop - popupHeight - gap);
    } else {
      top = Math.max(margin, Math.min(anchorBottom + gap, viewportH - popupHeight - margin));
    }

    const baseLeft = hasTriggerRect ? triggerRect.left : anchorRect.left;
    const left = Math.max(margin, Math.min(baseLeft, viewportW - desiredWidth - margin));

    pickerEl.style.left = `${Math.round(left)}px`;
    pickerEl.style.top = `${Math.round(top)}px`;
  };

  const handleOutsidePointerDown = (event: PointerEvent): void => {
    if (closed) {
      return;
    }
    if (!pickerEl.isConnected) {
      close();
      return;
    }
    const target = event.target as Node | null;
    if (!target) {
      return;
    }
    if (pickerEl.contains(target) || options.triggerEl.contains(target)) {
      return;
    }
    close();
  };

  const handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (closed) {
      return;
    }
    if (!pickerEl.isConnected || event.key === 'Escape') {
      close();
    }
  };

  const handleViewportChange = (event: Event): void => {
    if (closed) {
      return;
    }
    const target = event.target as Node | null;
    if (target && pickerEl.contains(target)) {
      return;
    }
    positionPopup();
  };

  const cleanupListeners = (): void => {
    document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    document.removeEventListener('keydown', handleDocumentKeyDown, true);
    window.removeEventListener('resize', handleViewportChange);
    window.removeEventListener('scroll', handleViewportChange, true);
  };

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    cleanupListeners();
    if (activeListPicker?.element === pickerEl) {
      activeListPicker = null;
    }
    options.triggerEl.removeAttribute('aria-expanded');
    pickerEl.remove();
    options.onClose?.();
  };

  const selectList = (list: GoogleTaskList): void => {
    close();
    if (list.id === options.currentListId) {
      return;
    }
    void options.onSelectList(list);
  };

  const createList = (rawTitle: string): void => {
    const title = rawTitle.trim();
    if (!title || title.length > MAX_LIST_TITLE_LENGTH) {
      return;
    }
    close();
    void options.onCreateList(title);
  };

  const renderList = (): void => {
    const trimmed = input.value.trim();
    const lowerQuery = trimmed.toLowerCase();

    const filtered = lowerQuery
      ? lists.filter((list) => list.title.toLowerCase().includes(lowerQuery))
      : lists;

    const exactMatch =
      trimmed.length > 0
        ? lists.find((list) => list.title.trim().toLowerCase() === lowerQuery)
        : undefined;
    const isTooLong = trimmed.length > MAX_LIST_TITLE_LENGTH;

    if (isTooLong) {
      hintEl.textContent = t('list_picker.hint.max_length', { max: MAX_LIST_TITLE_LENGTH });
      hintEl.className = 'gtt-tag-picker-hint gtt-tag-picker-hint-error';
      hintEl.hidden = false;
    } else {
      hintEl.hidden = true;
      hintEl.textContent = '';
    }

    const fragment = document.createDocumentFragment();

    if (trimmed.length > 0 && !isTooLong && !exactMatch) {
      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'gtt-tag-picker-option gtt-tag-picker-create';
      createBtn.setAttribute('role', 'option');
      createBtn.appendChild(Icons.plus(14));

      const label = document.createElement('span');
      label.className = 'gtt-tag-picker-option-label';
      label.textContent = t('list_picker.create', { title: trimmed });
      createBtn.appendChild(label);

      createBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      createBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        createList(trimmed);
      });
      fragment.appendChild(createBtn);
    }

    for (const list of filtered) {
      const isCurrent = list.id === options.currentListId;
      const optionBtn = document.createElement('button');
      optionBtn.type = 'button';
      optionBtn.className = isCurrent
        ? 'gtt-tag-picker-option gtt-list-picker-current'
        : 'gtt-tag-picker-option';
      optionBtn.setAttribute('role', 'option');
      optionBtn.setAttribute('aria-selected', String(isCurrent));
      optionBtn.appendChild(Icons.list(14));

      const label = document.createElement('span');
      label.className = 'gtt-tag-picker-option-label';
      label.textContent = list.title;
      optionBtn.appendChild(label);

      if (isCurrent) {
        const checkWrap = document.createElement('span');
        checkWrap.className = 'gtt-list-picker-check';
        checkWrap.appendChild(Icons.checkboxChecked(15));
        optionBtn.appendChild(checkWrap);
      }

      optionBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      optionBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectList(list);
      });
      fragment.appendChild(optionBtn);
    }

    if (fragment.childElementCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'gtt-tag-picker-empty';
      empty.textContent =
        trimmed.length > 0 ? t('list_picker.empty.no_matches') : t('list_picker.empty.no_lists');
      fragment.appendChild(empty);
    }

    listEl.replaceChildren(fragment);
    if (pickerEl.isConnected) {
      positionPopup();
    }
  };

  input.addEventListener('input', () => {
    renderList();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      const trimmed = input.value.trim();
      if (!trimmed || trimmed.length > MAX_LIST_TITLE_LENGTH) {
        return;
      }
      const lower = trimmed.toLowerCase();
      const exactMatch = lists.find((list) => list.title.trim().toLowerCase() === lower);
      if (exactMatch) {
        selectList(exactMatch);
        return;
      }
      createList(trimmed);
    }
  });

  closeBtn.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  closeBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    close();
  });

  renderList();
  document.body.appendChild(pickerEl);
  positionPopup();
  options.triggerEl.setAttribute('aria-expanded', 'true');

  activeListPicker = {
    anchorKey: options.anchorKey,
    element: pickerEl,
    close,
  };

  document.addEventListener('pointerdown', handleOutsidePointerDown, true);
  document.addEventListener('keydown', handleDocumentKeyDown, true);
  window.addEventListener('resize', handleViewportChange);
  window.addEventListener('scroll', handleViewportChange, true);

  window.requestAnimationFrame(() => {
    if (!closed && input.isConnected) {
      positionPopup();
      input.focus({ preventScroll: true });
    }
  });

  return {
    element: pickerEl,
    anchorKey: options.anchorKey,
    close,
  };
}
