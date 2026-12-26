import { t } from '../i18n/i18n';
import { addDaysYmd, extractYmdFromDue } from './dateUtils';
import { taskDateIcons, type TaskDateField } from './DueDateChip';
import { Icons } from './icons';
import {
  closeOtherFloatingPopups,
  type FloatingPopupController,
  registerFloatingPopup,
} from './popupManager';

interface TaskDatePickerOptions {
  field: TaskDateField;
  anchorKey: string;
  triggerEl: HTMLElement;
  currentDate?: string;
  isDark: boolean;
  onSelect: (dateYmd: string | null) => void | Promise<void>;
  onOpenNativeDateTime?: () => void | Promise<void>;
  onClose?: () => void;
}

interface TaskDatePickerHandle {
  readonly element: HTMLElement;
  readonly anchorKey: string;
  close: () => void;
}

let activePicker: TaskDatePickerHandle | null = null;

const datePopupController: FloatingPopupController = {
  close: () => activePicker?.close(),
  syncTheme: isDark => {
    activePicker?.element.classList.toggle('gtt-theme-dark', isDark);
    activePicker?.element.classList.toggle('gtt-theme-light', !isDark);
  },
};

registerFloatingPopup(datePopupController);

/**
 * The scheduled date and the deadline share one floating picker anchored to a button or chip.
 * Mounting on `document.body` prevents clipping inside scrollable `.gtt-column-body` containers
 * and automatically flips above the trigger near the bottom of the viewport.
 */
export function openTaskDatePicker(options: TaskDatePickerOptions): TaskDatePickerHandle | null {
  const wasSameAnchor =
    activePicker?.element.isConnected && activePicker.anchorKey === options.anchorKey;

  activePicker?.close();
  closeOtherFloatingPopups(datePopupController);
  if (wasSameAnchor) {
    return null;
  }

  const popover = document.createElement('div');
  const heading = options.field === 'deadline'
    ? t(options.currentDate ? 'task.deadline.edit_title' : 'task.deadline.set_title')
    : t('date.picker.title');
  popover.className = options.isDark
    ? 'gtt-due-popover gtt-theme-dark'
    : 'gtt-due-popover gtt-theme-light';
  popover.dataset.gttDuePicker = 'true';
  popover.dataset.dateField = options.field;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', heading);

  const stopBubble = (event: Event): void => {
    event.stopPropagation();
  };
  popover.addEventListener('pointerdown', stopBubble);
  popover.addEventListener('mousedown', stopBubble);
  popover.addEventListener('click', stopBubble);
  popover.addEventListener('keydown', stopBubble);

  let closed = false;
  let preferredPlacement: 'below' | 'above' | null = null;

  const positionPopup = (): void => {
    if (closed || !popover.isConnected) {
      return;
    }
    if (!options.triggerEl.isConnected) {
      close();
      return;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 8;
    const gap = 6;

    const triggerRect = options.triggerEl.getBoundingClientRect();
    if (triggerRect.width === 0 && triggerRect.height === 0) {
      close();
      return;
    }

    if (
      triggerRect.bottom < 0 ||
      triggerRect.top > viewportH ||
      triggerRect.right < 0 ||
      triggerRect.left > viewportW
    ) {
      close();
      return;
    }

    const desiredWidth = Math.min(256, viewportW - margin * 2);
    popover.style.width = `${desiredWidth}px`;

    const popupHeight = popover.offsetHeight || 168;
    const spaceBelow = viewportH - triggerRect.bottom - gap - margin;
    const spaceAbove = triggerRect.top - gap - margin;

    if (preferredPlacement === null) {
      preferredPlacement =
        spaceBelow >= popupHeight || spaceBelow >= spaceAbove ? 'below' : 'above';
    }

    let top: number;
    if (preferredPlacement === 'above' && spaceAbove >= 80) {
      top = Math.max(margin, triggerRect.top - popupHeight - gap);
    } else {
      top = Math.max(margin, Math.min(triggerRect.bottom + gap, viewportH - popupHeight - margin));
    }

    const baseLeft =
      triggerRect.left + desiredWidth <= viewportW - margin
        ? triggerRect.left
        : triggerRect.right - desiredWidth;
    const left = Math.max(margin, Math.min(baseLeft, viewportW - desiredWidth - margin));

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  };

  const handleOutsidePointerDown = (event: PointerEvent): void => {
    if (closed) {
      return;
    }
    if (!popover.isConnected) {
      close();
      return;
    }
    const target = event.target as Node | null;
    if (!target) {
      return;
    }
    if (popover.contains(target) || options.triggerEl.contains(target)) {
      return;
    }
    close();
  };

  const handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (closed) {
      return;
    }
    if (!popover.isConnected || event.key === 'Escape') {
      close();
    }
  };

  const handleViewportChange = (event: Event): void => {
    if (closed) {
      return;
    }
    const target = event.target as Node | null;
    if (target && popover.contains(target)) {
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
    if (activePicker?.element === popover) {
      activePicker = null;
    }
    options.triggerEl.removeAttribute('aria-expanded');
    popover.remove();
    options.onClose?.();
  };

  // Header
  const header = document.createElement('div');
  header.className = 'gtt-popover-header';

  const title = document.createElement('div');
  title.className = 'gtt-popover-title';
  title.append(taskDateIcons[options.field](16), heading);
  header.appendChild(title);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'gtt-tag-picker-close';
  closeBtn.title = t('date.picker.close');
  closeBtn.setAttribute('aria-label', t('date.picker.close_aria'));
  closeBtn.appendChild(Icons.close(16));
  closeBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  header.appendChild(closeBtn);
  popover.appendChild(header);

  // Quick presets
  const quickRow = document.createElement('div');
  quickRow.className = 'gtt-popover-quick';

  const quickPresets: Array<{ label: string; ymd: string }> = [
    { label: t('date.today'), ymd: addDaysYmd(0) },
    { label: t('date.tomorrow'), ymd: addDaysYmd(1) },
    { label: t('date.plus_7_days'), ymd: addDaysYmd(7) },
  ];

  for (const preset of quickPresets) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gtt-btn gtt-btn-subtle';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      close();
      void options.onSelect(preset.ymd);
    });
    quickRow.appendChild(btn);
  }
  popover.appendChild(quickRow);

  // Date input
  const dateRow = document.createElement('div');
  dateRow.className = 'gtt-popover-date-row';

  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.className = 'gtt-date-input';
  dateInput.setAttribute('aria-label', t('board.field.' + options.field));
  dateInput.min = '0001-01-01';
  dateInput.max = '9999-12-31';
  dateInput.value = extractYmdFromDue(options.currentDate) ?? '';
  dateInput.addEventListener('change', () => {
    if (!dateInput.reportValidity()) return;
    const value = dateInput.value || null;
    close();
    void options.onSelect(value);
  });
  dateInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  dateRow.appendChild(dateInput);
  popover.appendChild(dateRow);

  // Footer
  const footer = document.createElement('div');
  footer.className = 'gtt-popover-footer';

  const openNativeDateTime = options.onOpenNativeDateTime;
  if (openNativeDateTime) {
    const nativeTimeBtn = document.createElement('button');
    nativeTimeBtn.type = 'button';
    nativeTimeBtn.className = 'gtt-btn gtt-btn-text';
    nativeTimeBtn.appendChild(Icons.schedule(15));
    const span = document.createElement('span');
    span.textContent = t('date.picker.native_time');
    nativeTimeBtn.appendChild(span);
    nativeTimeBtn.addEventListener('click', () => {
      close();
      void openNativeDateTime();
    });
    footer.appendChild(nativeTimeBtn);
  }

  if (options.currentDate) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'gtt-btn gtt-btn-text gtt-btn-danger-text';
    clearBtn.textContent = t('date.picker.clear');
    clearBtn.setAttribute('aria-label', t('editor.' + options.field + '.clear'));
    clearBtn.addEventListener('click', () => {
      close();
      void options.onSelect(null);
    });
    footer.appendChild(clearBtn);
  }

  if (footer.childElementCount > 0) {
    popover.appendChild(footer);
  }

  document.body.appendChild(popover);
  positionPopup();
  options.triggerEl.setAttribute('aria-expanded', 'true');

  activePicker = {
    anchorKey: options.anchorKey,
    element: popover,
    close,
  };

  document.addEventListener('pointerdown', handleOutsidePointerDown, true);
  document.addEventListener('keydown', handleDocumentKeyDown, true);
  window.addEventListener('resize', handleViewportChange);
  window.addEventListener('scroll', handleViewportChange, true);

  window.requestAnimationFrame(() => {
    if (!closed && popover.isConnected) {
      positionPopup();
    }
  });

  return activePicker;
}
