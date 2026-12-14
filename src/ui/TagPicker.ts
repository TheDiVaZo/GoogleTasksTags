import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import { Icons } from './icons';
import { bindTagColor } from './tagColors';
import {
  closeOtherFloatingPopups,
  type FloatingPopupController,
  registerFloatingPopup,
} from './popupManager';

export interface TagPickerOptions {
  anchorKey: string;
  anchorEl: HTMLElement;
  triggerEl: HTMLElement;
  currentTags: string[];
  availableTags: string[];
  isDark: boolean;
  onSelectTag: (tag: string) => void | Promise<void>;
  onClose?: () => void;
}

export interface TagPickerHandle {
  readonly element: HTMLElement;
  readonly anchorKey: string;
  close: () => void;
}

interface ActivePickerState {
  anchorKey: string;
  element: HTMLElement;
  close: () => void;
}

let activePicker: ActivePickerState | null = null;

export function getActiveTagPickerKey(): string | null {
  if (activePicker && !activePicker.element.isConnected) {
    activePicker.close();
    return null;
  }
  return activePicker?.anchorKey ?? null;
}

export function closeActiveTagPicker(): void {
  activePicker?.close();
}

export function syncActiveTagPickerTheme(isDark: boolean): void {
  if (!activePicker) {
    return;
  }
  activePicker.element.classList.toggle('gtt-theme-dark', isDark);
  activePicker.element.classList.toggle('gtt-theme-light', !isDark);
}

const tagPopupController: FloatingPopupController = {
  close: closeActiveTagPicker,
  syncTheme: syncActiveTagPickerTheme,
};

registerFloatingPopup(tagPopupController);

/**
 * Opens a floating Material 3 tag picker popup mounted on `document.body` (`position: fixed`)
 * anchored directly below the task card / "+" trigger button (automatically flipping above
 * near the bottom of the viewport).
 *
 * Mounting on `document.body` avoids clipping and stacking-context overlap caused by Google Tasks'
 * virtualized `position: absolute; transform: translateY(...)` list rows and column overflow,
 * and prevents `<input>` focus from triggering Google Tasks' inline task edit mode.
 */
export function openTagPickerPopup(options: TagPickerOptions): TagPickerHandle | null {
  const wasSameAnchor =
    activePicker !== null &&
    activePicker.element.isConnected &&
    activePicker.anchorKey === options.anchorKey;

  closeActiveTagPicker();
  closeOtherFloatingPopups(tagPopupController);
  if (wasSameAnchor) {
    return null;
  }

  const currentTagSet = new Set(options.currentTags);
  const candidateTags = Array.from(new Set(options.availableTags))
    .filter((tag) => !currentTagSet.has(tag))
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  const pickerEl = document.createElement('div');
  pickerEl.className = options.isDark
    ? 'gtt-tag-picker gtt-theme-dark'
    : 'gtt-tag-picker gtt-theme-light';
  pickerEl.dataset.gttTagPicker = 'true';
  pickerEl.setAttribute('role', 'dialog');
  pickerEl.setAttribute('aria-label', t('tag_picker.dialog_aria'));

  // Keep interactions isolated from underlying page handlers
  const stopBubble = (event: Event): void => {
    event.stopPropagation();
  };
  pickerEl.addEventListener('pointerdown', stopBubble);
  pickerEl.addEventListener('mousedown', stopBubble);
  pickerEl.addEventListener('click', stopBubble);
  pickerEl.addEventListener('keydown', stopBubble);
  pickerEl.addEventListener('keyup', stopBubble);
  pickerEl.addEventListener('keypress', stopBubble);

  // Header row: custom tag input + right-side cancel "×" button
  const header = document.createElement('div');
  header.className = 'gtt-tag-picker-header';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'gtt-tag-picker-input';
  input.placeholder = t('tag_picker.placeholder');
  input.setAttribute('aria-label', t('tag_picker.input_aria'));
  input.autocomplete = 'off';
  input.spellcheck = false;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gtt-tag-picker-close';
  closeBtn.title = t('tag_picker.cancel');
  closeBtn.setAttribute('aria-label', t('tag_picker.close_aria'));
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
    // Close if the anchor scrolled completely out of the viewport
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

    const baseLeft = hasAnchorRect ? anchorRect.left : refRect.left;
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
    if (activePicker?.element === pickerEl) {
      activePicker = null;
    }
    options.triggerEl.removeAttribute('aria-expanded');
    pickerEl.remove();
    options.onClose?.();
  };

  const selectTag = (tag: string): void => {
    const trimmed = tag.trim();
    if (!trimmed || !TagParser.isValidTag(trimmed) || currentTagSet.has(trimmed)) {
      return;
    }
    close();
    void options.onSelectTag(trimmed);
  };

  const renderList = (): void => {
    const trimmed = input.value.trim();
    const lowerQuery = trimmed.toLowerCase();

    const filtered = lowerQuery
      ? candidateTags.filter((tag) => tag.toLowerCase().includes(lowerQuery))
      : candidateTags;

    const alreadyAssigned = trimmed.length > 0 && currentTagSet.has(trimmed);
    const hasExactAvailable =
      trimmed.length > 0 && candidateTags.some((tag) => tag === trimmed);
    const isValidCustom = trimmed.length > 0 && TagParser.isValidTag(trimmed);

    if (trimmed.length > 0 && !isValidCustom) {
      hintEl.textContent = t('tag_picker.hint.invalid');
      hintEl.className = 'gtt-tag-picker-hint gtt-tag-picker-hint-error';
      hintEl.hidden = false;
    } else if (alreadyAssigned) {
      hintEl.textContent = t('tag_picker.hint.exists', { tag: trimmed });
      hintEl.className = 'gtt-tag-picker-hint';
      hintEl.hidden = false;
    } else {
      hintEl.hidden = true;
      hintEl.textContent = '';
    }

    const fragment = document.createDocumentFragment();

    if (trimmed.length > 0 && isValidCustom && !alreadyAssigned && !hasExactAvailable) {
      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'gtt-tag-picker-option gtt-tag-picker-create';
      createBtn.setAttribute('role', 'option');
      createBtn.appendChild(Icons.plus(14));
      const label = document.createElement('span');
      label.className = 'gtt-tag-picker-option-label';
      label.textContent = t('tag_picker.create', { tag: trimmed });
      createBtn.appendChild(label);
      createBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      createBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectTag(trimmed);
      });
      fragment.appendChild(createBtn);
    }

    for (const tag of filtered) {
      const optionBtn = document.createElement('button');
      optionBtn.type = 'button';
      optionBtn.className = 'gtt-tag-picker-option';
      optionBtn.setAttribute('role', 'option');
      optionBtn.appendChild(Icons.labelTag(14));
      const label = document.createElement('span');
      label.className = 'gtt-tag-picker-option-label';
      label.textContent = tag;
      bindTagColor(label, tag);
      optionBtn.appendChild(label);
      optionBtn.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      optionBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        selectTag(tag);
      });
      fragment.appendChild(optionBtn);
    }

    if (fragment.childElementCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'gtt-tag-picker-empty';
      if (trimmed.length > 0) {
        empty.textContent = alreadyAssigned
          ? t('tag_picker.empty.other')
          : t('tag_picker.empty.no_matches');
      } else if (options.availableTags.length === 0) {
        empty.textContent = t('tag_picker.empty.type_new');
      } else {
        empty.textContent = t('tag_picker.empty.all_added');
      }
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
      if (!trimmed) {
        return;
      }
      if (TagParser.isValidTag(trimmed) && !currentTagSet.has(trimmed)) {
        selectTag(trimmed);
        return;
      }
      const lower = trimmed.toLowerCase();
      const firstMatch = candidateTags.find((tag) => tag.toLowerCase().includes(lower));
      if (firstMatch) {
        selectTag(firstMatch);
      }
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

  activePicker = {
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
