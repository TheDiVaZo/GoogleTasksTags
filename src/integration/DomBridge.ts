const STAR_LABEL_PATTERN = /зв[её]зд|помеч|избран|star/i;
const DATE_LABEL_PATTERN = /дат|срок|врем|date|time/i;

export interface DomActionResult {
  ok: boolean;
  nextValue?: boolean;
  reason?: string;
}

/**
 * Encapsulates all interactions with the native Google Tasks DOM.
 * Keeps fragile selector logic isolated in one place and strictly excludes `.gtt-root`.
 */
export class DomBridge {
  private readonly observedRootSelector = 'main, [role="main"]';

  /**
   * Finds the native DOM element representing a Google Task by its ID.
   */
  findNativeTaskElement(taskId: string, fallbackTitle?: string): HTMLElement | null {
    const escapedId = CSS.escape(taskId);
    const directSelectors = [
      `[data-task-id="${escapedId}"]`,
      `[data-id="${escapedId}"]`,
      `[data-item-id="${escapedId}"]`,
    ];

    for (const selector of directSelectors) {
      const candidates = document.querySelectorAll<HTMLElement>(selector);
      for (const el of candidates) {
        if (!el.closest('.gtt-root')) {
          return el;
        }
      }
    }

    // Fallback: match by exact visible task text inside native `[data-task-id]` nodes
    // (useful if Google Tasks encodes task IDs differently in DOM vs API).
    if (fallbackTitle) {
      const normalized = fallbackTitle.trim();
      const nativeTasks = document.querySelectorAll<HTMLElement>('[data-task-id], [data-id]');
      const matches: HTMLElement[] = [];
      for (const el of nativeTasks) {
        if (el.closest('.gtt-root')) {
          continue;
        }
        const text = (el.textContent ?? '').trim();
        if (text === normalized || text.startsWith(`${normalized}\n`) || text.startsWith(normalized)) {
          matches.push(el);
        }
      }
      if (matches.length === 1 && matches[0]) {
        return matches[0];
      }
    }

    return null;
  }

  /**
   * Scans the native Google Tasks DOM to collect IDs of starred tasks.
   * Needed because Google Tasks API v1 does not expose a `starred` field.
   */
  collectStarredTaskIds(): Set<string> {
    const starredIds = new Set<string>();
    const nodes = document.querySelectorAll<HTMLElement>('[data-task-id], [data-id]');

    for (const node of nodes) {
      if (node.closest('.gtt-root')) {
        continue;
      }
      const taskId = node.getAttribute('data-task-id') ?? node.getAttribute('data-id');
      if (!taskId) {
        continue;
      }
      const starBtn = this.findStarButton(node);
      if (starBtn && this.isStarButtonActive(starBtn)) {
        starredIds.add(taskId);
      }
    }

    return starredIds;
  }

  /**
   * Toggles the native Google Tasks star button for a task via DOM.
   */
  toggleStarInDom(taskId: string, fallbackTitle?: string): DomActionResult {
    const taskEl = this.findNativeTaskElement(taskId, fallbackTitle);
    if (!taskEl) {
      return {
        ok: false,
        reason:
          'Google Tasks API не поддерживает «Помеченные», а задача сейчас скрыта в нативном DOM. Откройте список задачи во вкладке «Все задачи», чтобы изменить статус звёздочки.',
      };
    }

    const starBtn = this.findStarButton(taskEl);
    if (!starBtn) {
      return {
        ok: false,
        reason: 'Не удалось найти кнопку «Помеченные» в нативном интерфейсе для этой задачи.',
      };
    }

    const wasStarred = this.isStarButtonActive(starBtn);
    starBtn.click();
    const nextStarred = this.isStarButtonActive(starBtn);

    return {
      ok: true,
      nextValue: nextStarred !== wasStarred ? nextStarred : !wasStarred,
    };
  }

  /**
   * Attempts to open the native Google Tasks date/time picker for a task.
   */
  openNativeDateTimePicker(taskId: string, fallbackTitle?: string): DomActionResult {
    const taskEl = this.findNativeTaskElement(taskId, fallbackTitle);
    if (!taskEl) {
      return {
        ok: false,
        reason:
          'Задача не отображена в нативном списке (возможно, её список скрыт). Дата сохранена через API; время можно указать во вкладке «Все задачи».',
      };
    }

    taskEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const dateBtn = this.findDateTimeButton(taskEl);
    if (dateBtn) {
      dateBtn.click();
      return { ok: true };
    }

    // Focus the native task element so Google Tasks reveals its inline date/time controls
    taskEl.click();
    return {
      ok: true,
      reason: 'Задача открыта в нативном интерфейсе — выберите дату и время в открывшейся карточке.',
    };
  }

  /**
   * Watches the native Google Tasks workspace for user edits made outside our extension tabs.
   */
  observeNativeChanges(onChange: () => void, isExtensionTabActive: () => boolean): () => void {
    let debounceTimer: number | null = null;

    const schedule = () => {
      if (isExtensionTabActive()) {
        return;
      }
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        onChange();
      }, 1500);
    };

    const isExtensionNode = (node: Node): boolean =>
      node instanceof Element &&
      node.matches(
        '[data-gtt-native-tags], [data-gtt-tag-picker], [data-gtt-nav-list], [data-gtt-nav-item], [data-gtt-tags-section], .gtt-root',
      );

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const target = mutation.target as Element | null;
        if (
          target?.closest?.(
            '.gtt-root, [data-gtt-nav-item], [data-gtt-nav-list], [data-gtt-tags-section], [data-gtt-native-tags], [data-gtt-tag-picker]',
          )
        ) {
          continue;
        }
        if (mutation.type === 'childList') {
          const nodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
          if (nodes.length > 0 && nodes.every(isExtensionNode)) {
            continue;
          }
        }
        schedule();
        break;
      }
    });

    const targetRoot =
      document.querySelector<HTMLElement>(this.observedRootSelector) ?? document.body;
    observer.observe(targetRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-pressed', 'aria-checked'],
    });

    return () => {
      observer.disconnect();
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
    };
  }

  private findStarButton(taskEl: HTMLElement): HTMLElement | null {
    const buttons = taskEl.querySelectorAll<HTMLElement>('button, [role="button"]');
    for (const btn of buttons) {
      const label = [
        btn.getAttribute('aria-label') ?? '',
        btn.getAttribute('data-tooltip') ?? '',
        btn.getAttribute('title') ?? '',
      ].join(' ');
      if (STAR_LABEL_PATTERN.test(label)) {
        return btn;
      }
    }
    return null;
  }

  private isStarButtonActive(starBtn: HTMLElement): boolean {
    if (starBtn.getAttribute('aria-pressed') === 'true') {
      return true;
    }
    if (starBtn.getAttribute('aria-checked') === 'true') {
      return true;
    }
    if (starBtn.getAttribute('data-starred') === 'true') {
      return true;
    }
    const label = (starBtn.getAttribute('aria-label') ?? '').toLowerCase();
    return (
      label.includes('убрать из помеченных') ||
      label.includes('удалить из помеченных') ||
      label.includes('remove from starred') ||
      label.includes('unstar')
    );
  }

  private findDateTimeButton(taskEl: HTMLElement): HTMLElement | null {
    const buttons = taskEl.querySelectorAll<HTMLElement>('button, [role="button"]');
    for (const btn of buttons) {
      const label = [
        btn.getAttribute('aria-label') ?? '',
        btn.getAttribute('data-tooltip') ?? '',
        btn.getAttribute('title') ?? '',
        btn.textContent ?? '',
      ].join(' ');
      if (DATE_LABEL_PATTERN.test(label)) {
        return btn;
      }
    }
    return null;
  }
}
