import { t } from '../i18n/i18n';
import type { TaskItem } from '../shared/types';

const STAR_LABEL_PATTERN = /зв[её]зд|помеч|помет|избран|star/i;
const DATE_TIME_DIALOG_PATTERN =
  /дат|врем|календар|запланир|просроч|повтор|date|time|calendar|schedul|overdue|repeat|recurr/i;
// The target icon edits a separate deadline and cannot schedule a time.
const DEADLINE_LABEL_PATTERN = /(?:^|[^а-яё])срок|deadline/i;
const CLEAR_DATE_LABEL_PATTERN = /удал|очист|убрать|сброс|clear|remove|delete/i;
const QUICK_DATE_PRESET_PATTERN = /^(сегодня|завтра|today|tomorrow)$/i;
const NON_DATE_BUTTON_JSNAMES = new Set(['vR0ALe', 'uMAeE', 'pzCKEc']);
const EXTENSION_NODE_SELECTOR =
  '[data-gtt-native-tags], [data-gtt-native-edit], [data-gtt-native-delete], [data-gtt-native-column-count], [data-gtt-list-actions], [data-gtt-native-lists-toolbar], [data-gtt-tag-picker], [data-gtt-list-picker], [data-gtt-due-picker], [data-gtt-nav-list], [data-gtt-nav-item], [data-gtt-tags-section], .gtt-root, .gtt-editor';
const TRANSIENT_UI = `${EXTENSION_NODE_SELECTOR}, [role="menu"], [role="tooltip"]`;
const NATIVE_ROWS = '[data-task-id], [data-task-list-id]';
const LIST_LABELS = 'h2, [jsname="K4r5Ff"]';
const TASK_FIELDS =
  '[jsname="GYcwYe"], [jsname="NorrI"], .tpCEjc, .lRTrVc, [jsname="o1L2mb"], [jsname="LM4p8e"], [data-first-date-el]';

/** Google also rebuilds links, textareas and menu controls on hover/focus.
 * Only changes to rows and their data should invalidate a full API snapshot. */
function changesNativeData(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (!target) return false;
  const attr = record.attributeName;
  if (attr === 'class') {
    // Completion can change in place without replacing the button or row.
    if (!target.matches('[data-task-id]')) return false;
    const completed = /(?:^|\s)(?:meoBpd|hH0tic)(?:\s|$)/;
    if (completed.test(record.oldValue ?? '') === target.matches('.meoBpd, .hH0tic')) return false;
  }
  if (target.closest(TRANSIENT_UI)) return false;
  if (attr) {
    if (target.getAttribute(attr) === record.oldValue) return false;
    if (attr === 'data-task-id' || attr === 'data-task-list-id') return true;
    return !!target.closest(attr === 'data-title' ? '[data-task-list-id]' : '[data-task-id]');
  }

  const inTask = !!target.closest('[data-task-id]');
  const inList = !inTask && !!target.closest('[data-task-list-id]');
  // The rendered value is authoritative. Repainting the links or mounting an
  // inline editor inside that field does not mean its text has changed.
  if (inTask && target.closest('[data-rendered-value]')) return false;
  const inField = (inTask && !!target.closest(TASK_FIELDS)) || (inList && !!target.closest(LIST_LABELS));
  if (record.type !== 'childList') return inField;

  // New/deleted cards and columns often arrive inside a detached wrapper.
  const fields = inTask ? `${TASK_FIELDS}, [data-rendered-value], [aria-pressed], [aria-checked]` :
    inList ? LIST_LABELS : '';
  const selector = fields ? `${NATIVE_ROWS}, ${fields}` : NATIVE_ROWS;
  const changed = (node: Node) => node instanceof Element
    ? !node.matches(TRANSIENT_UI) && (inField || node.matches(selector) || !!node.querySelector(selector))
    : inField;
  for (const node of record.addedNodes) if (changed(node)) return true;
  for (const node of record.removedNodes) if (changed(node)) return true;
  return false;
}

export function isDateTimeDialogButtonLabel(ariaLabel: string, text: string): boolean {
  const trimmedAria = ariaLabel.trim();
  const trimmedText = text.trim();
  const combined = `${trimmedAria} ${trimmedText}`.trim();
  if (!combined) {
    return false;
  }
  if (STAR_LABEL_PATTERN.test(combined) || CLEAR_DATE_LABEL_PATTERN.test(combined) || DEADLINE_LABEL_PATTERN.test(combined)) {
    return false;
  }
  if (QUICK_DATE_PRESET_PATTERN.test(trimmedText) && !DATE_TIME_DIALOG_PATTERN.test(trimmedAria)) {
    return false;
  }
  return DATE_TIME_DIALOG_PATTERN.test(combined);
}

export interface DomActionResult {
  ok: boolean;
  nextValue?: boolean;
  reason?: string;
}

export interface NativeTaskDomMatchOptions {
  fallbackTitle?: string;
  listTitle?: string;
  webViewLink?: string;
  /**
   * Optional callback that switches Google Tasks' native sidebar back to "Все задачи"
   * if the task is not rendered in the currently active native tab (e.g., "Помеченные").
   * Should return true when a native tab switch was triggered.
   */
  ensureAllTasksVisible?: () => boolean;
}

export function simulateUserClick(
  el: HTMLElement,
  options?: { focusTarget?: HTMLElement | null },
): void {
  const rect = el.getBoundingClientRect();
  const clientX = rect.width > 0 ? Math.round(rect.left + rect.width / 2) : 0;
  const clientY = rect.height > 0 ? Math.round(rect.top + rect.height / 2) : 0;

  const baseInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  };

  if (typeof PointerEvent !== 'undefined') {
    el.dispatchEvent(
      new PointerEvent('pointerdown', {
        ...baseInit,
        buttons: 1,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
  }
  el.dispatchEvent(new MouseEvent('mousedown', { ...baseInit, buttons: 1 }));

  if (options?.focusTarget) {
    try {
      options.focusTarget.focus({ preventScroll: true });
    } catch {
      options.focusTarget.focus();
    }
  }

  if (typeof PointerEvent !== 'undefined') {
    el.dispatchEvent(
      new PointerEvent('pointerup', {
        ...baseInit,
        buttons: 0,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      }),
    );
  }
  el.dispatchEvent(new MouseEvent('mouseup', { ...baseInit, buttons: 0 }));
  el.dispatchEvent(new MouseEvent('click', { ...baseInit, buttons: 0, detail: 1 }));
}

function normalizeBase64(value: string): string {
  return value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
}

function tryDecodeBase64Ascii(value: string): string | null {
  if (!value || value.length < 4) {
    return null;
  }
  try {
    const normalized = normalizeBase64(value);
    if (!/^[A-Za-z0-9+/]+$/.test(normalized)) {
      return null;
    }
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const decoded = atob(padded);
    return /^[\x21-\x7E]+$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function tryEncodeBase64Unpadded(value: string): string | null {
  if (!value || !/^[\x21-\x7E]+$/.test(value)) {
    return null;
  }
  try {
    return btoa(value).replace(/=+$/g, '');
  } catch {
    return null;
  }
}

/**
 * Collects all plausible DOM `data-task-id` values corresponding to a Google Tasks REST API task.
 * Google Tasks API v1 returns unpadded Base64 IDs while the web UI renders raw 16-char task IDs
 * in `data-task-id` (and at the end of `webViewLink`).
 */
export function collectCandidateDomIds(taskId: string, webViewLink?: string): string[] {
  const candidates = new Set<string>();
  const addWithVariants = (raw: string | null | undefined): void => {
    const trimmed = raw?.trim();
    if (!trimmed) {
      return;
    }
    candidates.add(trimmed);
    const decoded = tryDecodeBase64Ascii(trimmed);
    if (decoded) {
      candidates.add(decoded);
    }
    const encoded = tryEncodeBase64Unpadded(trimmed);
    if (encoded) {
      candidates.add(encoded);
    }
  };

  addWithVariants(taskId);

  if (webViewLink) {
    const cleanUrl = webViewLink.split('?')[0]?.split('#')[0] ?? '';
    const lastSegment = cleanUrl.split('/').filter(Boolean).pop();
    addWithVariants(lastSegment);
  }

  return Array.from(candidates);
}

export function matchesTaskInDomIdSet(
  taskId: string,
  webViewLink: string | undefined,
  domIdSet: ReadonlySet<string>,
): boolean {
  if (domIdSet.size === 0) {
    return false;
  }
  return collectCandidateDomIds(taskId, webViewLink).some((candidate) => domIdSet.has(candidate));
}

/**
 * Encapsulates all interactions with the native Google Tasks DOM.
 * Keeps fragile selector logic isolated in one place and strictly excludes `.gtt-root`.
 */
export class DomBridge {
  private disposed = false;

  dispose(): void {
    this.disposed = true;
    this.clearPendingStars();
  }

  private readonly observedRootSelector = 'main, [role="main"]';
  // Each ID variant points to the same group, held only for the lifetime of this Tasks page.
  private readonly pendingStars = new Map<string, readonly string[]>();

  queueCreatedStar(task: Pick<TaskItem, 'id' | 'webViewLink'>): void {
    if (this.disposed) return;
    const ids = collectCandidateDomIds(task.id, task.webViewLink);
    for (const id of ids) this.pendingStars.set(id, ids);
  }

  cancelPendingStar(taskId: string): boolean {
    const ids = this.pendingStars.get(taskId);
    if (!ids) return false;
    for (const id of ids) this.pendingStars.delete(id);
    return true;
  }

  clearPendingStars(): void {
    this.pendingStars.clear();
  }

  /** Called by the existing native board observer when Google mounts or changes a card. */
  syncNativeStar(card: HTMLElement): boolean | undefined {
    const id = card.dataset.taskId;
    if (!id || !this.pendingStars.has(id)) return this.readStarredState(card);
    const button = this.findStarButton(card);
    if (!button || button.matches(':disabled, [aria-disabled="true"]')) return true;
    // A click can itself cause mutations. Consume the request before invoking Google.
    this.cancelPendingStar(id);
    if (!this.isStarButtonActive(button)) button.click();
    return true;
  }

  /**
   * Finds the outermost native DOM element representing a Google Task.
   * Resolves both Base64 API IDs and raw 16-char DOM IDs, with a title + list fallback.
   */
  findNativeTaskElement(
    taskId: string,
    optionsOrTitle?: string | NativeTaskDomMatchOptions,
  ): HTMLElement | null {
    if (this.disposed) return null;
    const options: NativeTaskDomMatchOptions =
      typeof optionsOrTitle === 'string' ? { fallbackTitle: optionsOrTitle } : (optionsOrTitle ?? {});

    // Pass 1: exact match across raw, Base64-decoded, and webViewLink candidate IDs
    const candidateIds = collectCandidateDomIds(taskId, options.webViewLink);
    for (const candidateId of candidateIds) {
      const escapedId = CSS.escape(candidateId);
      const directSelectors = [
        `[data-task-id="${escapedId}"]`,
        `[data-id="${escapedId}"]`,
        `[data-item-id="${escapedId}"]`,
      ];

      for (const selector of directSelectors) {
        const nodes = document.querySelectorAll<HTMLElement>(selector);
        for (const el of nodes) {
          if (el.closest('.gtt-root')) {
            continue;
          }
          const outer = this.resolveOutermostTaskElement(el);
          if (outer) {
            return outer;
          }
        }
      }
    }

    // Pass 2: fallback by visible task title (+ list title disambiguation) across outermost task cards
    const normalizedTitle = options.fallbackTitle?.trim();
    if (normalizedTitle) {
      const nativeTasks = document.querySelectorAll<HTMLElement>('[data-task-id]');
      const matches: HTMLElement[] = [];

      for (const el of nativeTasks) {
        if (el.closest('.gtt-root')) {
          continue;
        }
        if (el.parentElement?.closest('[data-task-id]')) {
          continue;
        }
        const extractedTitle = this.extractNativeTitle(el);
        if (extractedTitle === normalizedTitle) {
          matches.push(el);
        }
      }

      if (matches.length === 1 && matches[0]) {
        return matches[0];
      }

      const normalizedListTitle = options.listTitle?.trim();
      if (matches.length > 1 && normalizedListTitle) {
        const listMatches = matches.filter(
          (el) => this.extractNativeListTitle(el) === normalizedListTitle,
        );
        if (listMatches.length === 1 && listMatches[0]) {
          return listMatches[0];
        }
      }
    }

    return null;
  }

  /**
   * Scans the native Google Tasks DOM to collect IDs of starred tasks.
   * Includes both raw DOM IDs and Base64-encoded variants so API `raw.id` lookups match reliably.
   */
  collectStarredTaskIds(): Set<string> {
    // Keep a newly starred task in the custom board while Google is loading its card.
    const starredIds = new Set(this.pendingStars.keys());
    const nodes = document.querySelectorAll<HTMLElement>('[data-task-id], [data-id]');

    for (const node of nodes) {
      if (node.closest('.gtt-root')) {
        continue;
      }
      if (node.parentElement?.closest('[data-task-id]')) {
        continue;
      }
      const taskId = node.getAttribute('data-task-id') ?? node.getAttribute('data-id');
      if (!taskId) {
        continue;
      }
      if (this.readStarredState(node)) {
        for (const variant of collectCandidateDomIds(taskId)) {
          starredIds.add(variant);
        }
      }
    }

    return starredIds;
  }

  private editorStarButton(task: TaskItem, trigger?: HTMLElement): HTMLElement | null {
    // A title can change while a draft is open. Never click a similarly named task.
    if (this.disposed || task.parent) return null;
    const card = trigger?.closest<HTMLElement>('[data-task-id]');
    const row = card?.dataset.taskId && !card.closest('.gtt-root') &&
      collectCandidateDomIds(task.id, task.webViewLink).includes(card.dataset.taskId)
      ? card : this.findNativeTaskElement(task.id, { webViewLink: task.webViewLink });
    const button = row && this.findStarButton(row);
    return button && !button.matches(':disabled, [aria-disabled="true"]') ? button : null;
  }

  editorStar(task: TaskItem, trigger?: HTMLElement): boolean | undefined {
    if (this.pendingStars.has(task.id)) return true;
    const button = this.editorStarButton(task, trigger);
    return button ? this.isStarButtonActive(button) : undefined;
  }

  setEditorStar(task: TaskItem, desired: boolean): DomActionResult {
    if (this.pendingStars.has(task.id)) {
      if (!desired) this.cancelPendingStar(task.id);
      return { ok: true, nextValue: desired };
    }
    const button = this.editorStarButton(task);
    if (!button) return { ok: false, reason: t('editor.starUnavailable') };
    if (this.isStarButtonActive(button) !== desired) button.click();
    return { ok: true, nextValue: desired };
  }

  /** Toggles the native Google Tasks star button for a task via DOM. */
  toggleStarInDom(
    taskId: string,
    optionsOrTitle?: string | NativeTaskDomMatchOptions,
  ): DomActionResult {
    if (this.cancelPendingStar(taskId)) return { ok: true, nextValue: false };
    const taskEl = this.findNativeTaskElement(taskId, optionsOrTitle);
    if (!taskEl) {
      return {
        ok: false,
        reason: t('dom.error.star_hidden'),
      };
    }

    const starBtn = this.findStarButton(taskEl);
    if (!starBtn) {
      return {
        ok: false,
        reason: t('dom.error.star_button_missing'),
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
   * Attempts to open the native Google Tasks date/time/recurrence dialog for a task.
   * Waits for the native workspace to become visible, switches to "Все задачи" if needed,
   * clicks existing date chips directly, or activates Google Tasks' inline edit mode
   * using full pointer/mouse/focus events and clicks the mounted Date & Time button.
   */
  async openNativeDateTimePicker(
    taskId: string,
    optionsOrTitle?: string | NativeTaskDomMatchOptions,
  ): Promise<DomActionResult> {
    const options: NativeTaskDomMatchOptions =
      typeof optionsOrTitle === 'string' ? { fallbackTitle: optionsOrTitle } : (optionsOrTitle ?? {});

    const cancelled = { ok: false, reason: t('auth.error.account_changed') };
    await this.nextAnimationFrame();
    if (this.disposed) return cancelled;

    let taskEl = this.findNativeTaskElement(taskId, options);
    if (!taskEl && options.ensureAllTasksVisible?.()) {
      taskEl = await this.waitForNativeTaskElement(taskId, options, 1200);
    }

    if (this.disposed) return cancelled;
    if (!taskEl) {
      return {
        ok: false,
        reason: t('dom.error.native_task_hidden'),
      };
    }

    this.scrollElementIntoViewInstant(taskEl);
    await this.nextAnimationFrame();
    if (this.disposed) return cancelled;

    const activeEl = this.findNativeTaskElement(taskId, options) ?? taskEl;
    if (!activeEl.isConnected) {
      return {
        ok: false,
        reason: t('dom.error.native_task_open'),
      };
    }

    // 1. If the task already shows a date chip (or is already in edit mode), click it directly
    const directDateBtn = this.findDateTimeButton(activeEl);
    if (directDateBtn) {
      simulateUserClick(directDateBtn);
      return { ok: true };
    }

    // 2. Otherwise activate native inline edit mode so Google Tasks mounts its "Дата и время" button
    const titleGroup = activeEl.querySelector<HTMLElement>('[jsname="GYcwYe"]');
    const clickTarget = this.findEditableClickTarget(activeEl);
    simulateUserClick(clickTarget, { focusTarget: titleGroup ?? activeEl });

    let revealedDateBtn = await this.waitForDateTimeButton(taskId, options, activeEl, 220);
    if (this.disposed) return cancelled;

    // Fallback A: click the outer .KYeDle task row directly if title click didn't activate edit mode
    if (!revealedDateBtn) {
      const reboundEl = this.findNativeTaskElement(taskId, options) ?? activeEl;
      if (reboundEl.isConnected && !this.isTaskInEditMode(reboundEl)) {
        simulateUserClick(reboundEl, { focusTarget: reboundEl });
        revealedDateBtn = await this.waitForDateTimeButton(taskId, options, reboundEl, 200);
        if (this.disposed) return cancelled;
      }
    }

    // Fallback B: focus the task row / title wrapper and press Enter (per Google Tasks aria-label)
    if (!revealedDateBtn) {
      const reboundEl = this.findNativeTaskElement(taskId, options) ?? activeEl;
      if (reboundEl.isConnected && !this.isTaskInEditMode(reboundEl)) {
        const keyTarget =
          reboundEl.querySelector<HTMLElement>('[jsname="qxu9vd"]') ?? reboundEl;
        try {
          keyTarget.focus({ preventScroll: true });
        } catch {
          keyTarget.focus();
        }
        keyTarget.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
            composed: true,
          }),
        );
        revealedDateBtn = await this.waitForDateTimeButton(taskId, options, reboundEl, 220);
        if (this.disposed) return cancelled;
      }
    }

    if (revealedDateBtn && revealedDateBtn.isConnected) {
      simulateUserClick(revealedDateBtn);
      return { ok: true };
    }

    return {
      ok: true,
      reason: t('dom.info.native_task_opened'),
    };
  }

  /**
   * Watches the native Google Tasks workspace for user edits made outside our extension tabs.
   */
  observeNativeChanges(onChange: () => void, isExtensionTabActive: () => boolean): () => void {
    let debounceTimer: number | null = null;

    const observer = new MutationObserver((mutations) => {
      if (isExtensionTabActive() || !mutations.some(changesNativeData)) return;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        onChange();
      }, 1500);
    });

    const targetRoot =
      document.querySelector<HTMLElement>(this.observedRootSelector) ?? document.body;
    observer.observe(targetRoot, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: [
        'aria-pressed', 'aria-checked', 'data-starred', 'data-is-starred', 'data-rendered-value',
        'data-task-id', 'data-task-list-id', 'data-parent-task-id', 'data-is-subtask', 'data-title', 'class',
      ],
    });

    return () => {
      observer.disconnect();
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
    };
  }

  private resolveOutermostTaskElement(el: HTMLElement): HTMLElement {
    let current = el;
    let parentMatch = current.parentElement?.closest<HTMLElement>('[data-task-id]');
    while (parentMatch && !parentMatch.closest('.gtt-root')) {
      current = parentMatch;
      parentMatch = current.parentElement?.closest<HTMLElement>('[data-task-id]');
    }
    return current;
  }

  private extractNativeTitle(taskEl: HTMLElement): string {
    const titleGroup = taskEl.querySelector<HTMLElement>('[jsname="GYcwYe"]');
    if (titleGroup) {
      const rendered = titleGroup.getAttribute('data-rendered-value');
      if (rendered !== null) {
        return rendered.trim();
      }
      const blob = titleGroup.querySelector<HTMLElement>('[jsname="ok3btb"]');
      if (blob) {
        return (blob.textContent ?? '').trim();
      }
    }

    const starredTitle = taskEl.querySelector<HTMLElement>('.tpCEjc');
    if (starredTitle) {
      return (starredTitle.textContent ?? '').trim();
    }

    const firstLine = (taskEl.textContent ?? '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return firstLine ?? '';
  }

  private extractNativeListTitle(taskEl: HTMLElement): string | undefined {
    const column = taskEl.closest<HTMLElement>('.bRcSk[data-task-list-id]');
    if (!column) {
      return undefined;
    }
    const headerWithTitle = column.querySelector<HTMLElement>('[data-title]');
    return (
      headerWithTitle?.getAttribute('data-title')?.trim() ||
      column.querySelector<HTMLElement>('h2')?.textContent?.trim() ||
      undefined
    );
  }

  private findEditableClickTarget(taskEl: HTMLElement): HTMLElement {
    const candidates = [
      taskEl.querySelector<HTMLElement>('[jsname="GYcwYe"] [jsname="ok3btb"]'),
      taskEl.querySelector<HTMLElement>('[jsname="GYcwYe"]'),
      taskEl.querySelector<HTMLElement>('.tpCEjc'),
      taskEl.querySelector<HTMLElement>('.KYeDle'),
      taskEl.querySelector<HTMLElement>('.Vc4gZd'),
    ];
    for (const candidate of candidates) {
      if (candidate && !candidate.closest('.gtt-native-tags')) {
        return candidate;
      }
    }
    return taskEl;
  }

  readStarredState(taskEl: HTMLElement): boolean | undefined {
    const button = this.findStarButton(taskEl);
    return button ? this.isStarButtonActive(button) : undefined;
  }

  private findStarButton(taskEl: HTMLElement): HTMLElement | null {
    const buttons = taskEl.querySelectorAll<HTMLElement>('button, [role="button"]');
    let iconFallback: HTMLElement | null = null;
    let labelFallback: HTMLElement | null = null;

    for (const btn of buttons) {
      if (btn.closest('.gtt-native-tags, [data-gtt-native-edit], [data-gtt-native-delete]')) {
        continue;
      }
      const name = btn.getAttribute('jsname');
      if (name === 'uMAeE') return btn;
      // Completion and menu labels can contain the task title, including the word "star".
      if (name === 'vR0ALe' || name === 'pzCKEc' || name === 'nUV0Pd') continue;
      if (labelFallback) continue;
      const label = [
        btn.getAttribute('aria-label') ?? '',
        btn.getAttribute('data-tooltip') ?? '',
        btn.getAttribute('title') ?? '',
      ].join(' ');
      if (STAR_LABEL_PATTERN.test(label)) {
        labelFallback = btn;
        continue;
      }
      if (!iconFallback) {
        const iconText = this.extractMaterialIconLigature(btn);
        if (
          iconText === 'star' ||
          iconText === 'star_border' ||
          iconText === 'star_outline'
        ) {
          iconFallback = btn;
        }
      }
    }
    return labelFallback ?? iconFallback;
  }

  private isStarButtonActive(starBtn: HTMLElement): boolean {
    const ariaPressed = starBtn.getAttribute('aria-pressed');
    if (ariaPressed === 'true') {
      return true;
    }
    if (ariaPressed === 'false') {
      return false;
    }

    const ariaChecked = starBtn.getAttribute('aria-checked');
    if (ariaChecked === 'true') {
      return true;
    }
    if (ariaChecked === 'false') {
      return false;
    }

    const dataStarred =
      starBtn.getAttribute('data-starred') ?? starBtn.getAttribute('data-is-starred');
    if (dataStarred === 'true') {
      return true;
    }
    if (dataStarred === 'false') {
      return false;
    }

    const label = [
      starBtn.getAttribute('aria-label') ?? '',
      starBtn.getAttribute('data-tooltip') ?? '',
      starBtn.getAttribute('title') ?? '',
    ]
      .join(' ')
      .toLowerCase();
    if (
      label.includes('убрать из помеченных') ||
      label.includes('удалить из помеченных') ||
      label.includes('снять пометку') ||
      label.includes('убрать пометку') ||
      label.includes('удалить пометку') ||
      label.includes('remove from starred') ||
      label.includes('unstar')
    ) {
      return true;
    }
    if (
      label.includes('добавить в помеченные') ||
      label.includes('пометить') ||
      label.includes('add to starred')
    ) {
      return false;
    }

    const ligature = this.extractMaterialIconLigature(starBtn);
    if (ligature === 'star') {
      return true;
    }
    if (ligature === 'star_border' || ligature === 'star_outline') {
      return false;
    }

    return false;
  }

  private extractMaterialIconLigature(btn: HTMLElement): string | null {
    const icons = btn.querySelectorAll<HTMLElement>('i, span');
    for (const el of icons) {
      const text = (el.textContent ?? '').trim().toLowerCase();
      if (text === 'star' || text === 'star_border' || text === 'star_outline') {
        return text;
      }
    }
    return null;
  }

  private findDateTimeButton(taskEl: HTMLElement): HTMLElement | null {
    // 1. Existing due-date chip (opens Date/Time/Recurrence modal directly on click)
    const existingDateChips = taskEl.querySelectorAll<HTMLElement>(
      '[jsname="LM4p8e"] [role="button"], [jsname="LM4p8e"] button, [jsaction*="vCaJwf"], [data-first-date-el="true"]',
    );
    for (const chip of existingDateChips) {
      if (!this.shouldSkipAsDateTimeDialogButton(chip)) return chip;
    }

    // 2. Explicit Date & Time button (mounted when the task card enters edit mode)
    const buttons = taskEl.querySelectorAll<HTMLElement>('button, [role="button"]');
    for (const btn of buttons) {
      if (this.shouldSkipAsDateTimeDialogButton(btn)) {
        continue;
      }
      const { ariaLabel, text } = this.getButtonLabelInfo(btn);
      if (isDateTimeDialogButtonLabel(ariaLabel, text)) {
        return btn;
      }
    }

    // 3. Dedicated date container ([jsname="o1L2mb"]) fallback for icon-only calendar button
    const dateContainer = taskEl.querySelector<HTMLElement>('[jsname="o1L2mb"]');
    if (dateContainer) {
      const containerButtons = dateContainer.querySelectorAll<HTMLElement>(
        'button, [role="button"]',
      );
      for (const btn of containerButtons) {
        if (this.shouldSkipAsDateTimeDialogButton(btn)) {
          continue;
        }
        const { ariaLabel, text } = this.getButtonLabelInfo(btn);
        if (QUICK_DATE_PRESET_PATTERN.test(text) || QUICK_DATE_PRESET_PATTERN.test(ariaLabel)) {
          continue;
        }
        return btn;
      }
    }

    return null;
  }

  private getButtonLabelInfo(btn: HTMLElement): {
    ariaLabel: string;
    text: string;
    combined: string;
  } {
    const siblingTooltip =
      btn.parentElement?.querySelector<HTMLElement>(':scope > [role="tooltip"]')?.textContent ?? '';
    const ariaLabel = [
      btn.getAttribute('aria-label') ?? '',
      btn.getAttribute('data-tooltip') ?? '',
      btn.getAttribute('title') ?? '',
      siblingTooltip,
    ]
      .join(' ')
      .trim();
    const text = (btn.textContent ?? '').trim();
    return {
      ariaLabel,
      text,
      combined: `${ariaLabel} ${text}`.trim(),
    };
  }

  private shouldSkipAsDateTimeDialogButton(btn: HTMLElement): boolean {
    if (btn.closest('.gtt-native-tags, [data-gtt-native-edit], [data-gtt-native-delete], [data-has-deadline]') ||
        btn.querySelector('[data-has-deadline]')) {
      return true;
    }
    const jsname = btn.getAttribute('jsname') ?? '';
    if (NON_DATE_BUTTON_JSNAMES.has(jsname)) {
      return true;
    }
    const { combined } = this.getButtonLabelInfo(btn);
    if (STAR_LABEL_PATTERN.test(combined) || CLEAR_DATE_LABEL_PATTERN.test(combined) || DEADLINE_LABEL_PATTERN.test(combined)) {
      return true;
    }
    return false;
  }

  private isTaskInEditMode(taskEl: HTMLElement): boolean {
    if (taskEl.querySelector('[data-is-editing="true"]')) {
      return true;
    }
    if (taskEl.querySelector('textarea, input, [contenteditable="true"]')) {
      return true;
    }
    return taskEl.querySelector('[jsname="o1L2mb"] button, [jsname="o1L2mb"] [role="button"]') !== null;
  }

  private scrollElementIntoViewInstant(el: HTMLElement): void {
    try {
      el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center' });
    } catch {
      el.scrollIntoView({ block: 'center' });
    }
  }

  private nextAnimationFrame(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => resolve());
      } else {
        window.setTimeout(resolve, 16);
      }
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  private async waitForNativeTaskElement(
    taskId: string,
    options: NativeTaskDomMatchOptions,
    timeoutMs: number,
  ): Promise<HTMLElement | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.sleep(50);
      if (this.disposed) return null;
      const found = this.findNativeTaskElement(taskId, options);
      if (found) {
        return found;
      }
    }
    return this.findNativeTaskElement(taskId, options);
  }

  private async waitForDateTimeButton(
    taskId: string,
    options: NativeTaskDomMatchOptions,
    fallbackEl: HTMLElement,
    timeoutMs: number,
  ): Promise<HTMLElement | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.sleep(45);
      if (this.disposed) return null;
      const reboundEl = this.findNativeTaskElement(taskId, options) ?? fallbackEl;
      if (!reboundEl.isConnected) {
        continue;
      }
      const btn = this.findDateTimeButton(reboundEl);
      if (btn) {
        return btn;
      }
    }
    const reboundEl = this.findNativeTaskElement(taskId, options) ?? fallbackEl;
    return reboundEl.isConnected ? this.findDateTimeButton(reboundEl) : null;
  }
}
