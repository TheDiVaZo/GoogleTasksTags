import type { NativeTaskLookup } from '../data/TaskStore';
import { TagParser } from '../domain/TagParser';
import { parseAttachmentNotes } from '../domain/AttachmentNotes';
import { attachmentBadge } from '../ui/AttachmentBadge';
import type { GoogleTaskList, TaskItem, TaskSnapshot } from '../shared/types';
import { BoardToolbar, type BoardToolbarOptions } from '../ui/BoardToolbar';
import { collectCandidateDomIds } from './DomBridge';
import { isEditorMutation } from './editorMutations';
import { NativeBoard, NATIVE_COLUMN, NATIVE_LISTS_SCROLLER } from './NativeBoard';
import type { NativeRow } from './NativeBoardTasks';
import { NATIVE_DELETE, NATIVE_EDIT, NativeTaskActionButtons, nativeEditTarget, type NativeEditHandler } from './NativeTaskEditButton';
import { isVisibleBoardPart } from './NativeVisibility';
import { i18n, t } from '../i18n/i18n';
import { Icons } from '../ui/icons';
import { bindTagColor } from '../ui/tagColors';
import {
  closeActiveTagPicker,
  getActiveTagPickerKey,
  openTagPickerPopup,
  syncActiveTagPickerTheme,
} from '../ui/TagPicker';
import type { ThemeAdapter } from './ThemeAdapter';

const TITLE_FIELD_PATTERN = /название|title/i;
const NOTES_FIELD_PATTERN = /описан|информац|detail|note|desc/i;
const OPTIMISTIC_OVERRIDE_TTL_MS = 15_000;
const BOARD_PARTS = `.ieAuaf, .Hm4iQb, ${NATIVE_COLUMN}`;
const VISIBILITY_ATTRIBUTES = ['hidden', 'aria-hidden', 'inert', 'class', 'style'];
const LISTS_TOOLBAR = '[data-gtt-native-lists-toolbar]';
const NATIVE_CONTENT = '.Hm4iQb, .NbVwSc, [data-task-list-id], [data-task-id]';

function containsNativeContent(element: HTMLElement): boolean {
  return element.matches(NATIVE_CONTENT) || !!element.querySelector(NATIVE_CONTENT);
}

function ownedListsToolbars(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(LISTS_TOOLBAR)).filter((element) => {
    if (!containsNativeContent(element)) return true;
    // Google's renderer can turn an injected node into its new scroller in place.
    // Release our marker without removing the scroller or any of its descendants.
    delete element.dataset.gttNativeListsToolbar;
    element.classList.remove('gtt-native-lists-toolbar', 'gtt-theme-dark', 'gtt-theme-light');
    return false;
  });
}

function findListsBoard(columns: readonly HTMLElement[]): { host: HTMLElement; count: number } | null {
  // During a Google Tasks view transition multiple boards can be mounted at once.
  let host: HTMLElement | null = null;
  const ids = new Set<string>();
  for (const column of columns) {
    const id = column.dataset.taskListId;
    const filtered = column.dataset.gttBoardHidden !== undefined;
    // Keep the search controls reachable when the final list is filtered out.
    const part = filtered ? column.parentElement : column;
    if (!id || !part || !isVisibleBoardPart(part)) continue;
    const owner =
      column.closest<HTMLElement>('.ieAuaf') ?? column.closest<HTMLElement>('.Hm4iQb')?.parentElement;
    if (!owner) continue;
    host ??= owner;
    if (owner === host && !filtered) ids.add(id);
  }
  if (host) return { host, count: ids.size };

  // All lists can be unchecked while the native board is still open.
  const empty = Array.from(document.querySelectorAll<HTMLElement>(NATIVE_LISTS_SCROLLER))
    .find(isVisibleBoardPart);
  return empty?.parentElement ? { host: empty.parentElement, count: 0 } : null;
}

interface PendingTagOverride {
  tags: string[];
  baseRawNotes: string;
  expiresAt: number;
}

function nativeKey(listId: string, taskId: string): string {
  return JSON.stringify([listId, taskId]);
}

function isOwnTagNode(node: Node): boolean {
  // A cloned or relocated lists toolbar must trigger reconciliation even on its own.
  return (
    node instanceof Element &&
    node.matches(
      `[data-gtt-native-tags], [data-gtt-tag-picker], [data-gtt-native-column-count], ${NATIVE_EDIT}, ${NATIVE_DELETE}`,
    )
  );
}

function isOnlyOwnTagMutation(
  mutation: MutationRecord,
  editButtons?: NativeTaskActionButtons,
  deleteButtons?: NativeTaskActionButtons,
): boolean {
  if (mutation.type !== 'childList') {
    return false;
  }
  const changedCount = mutation.addedNodes.length + mutation.removedNodes.length;
  if (changedCount === 0) {
    return false;
  }
  for (const node of Array.from(mutation.addedNodes)) {
    if (!isOwnTagNode(node)) {
      return false;
    }
    if (node instanceof HTMLElement && node.matches(NATIVE_EDIT) && !editButtons?.owns(node)) {
      return false;
    }
    if (node instanceof HTMLElement && node.matches(NATIVE_DELETE) && !deleteButtons?.owns(node)) {
      return false;
    }
  }
  for (const node of Array.from(mutation.removedNodes)) {
    if (!isOwnTagNode(node)) {
      return false;
    }
  }
  return true;
}

export interface NativeTagRendererSettings {
  showNativeTags: boolean;
  showNativeTaskEditor: boolean;
  showNativeQuickDelete?: boolean;
  showStarredTags: boolean;
  showNativeColumnCounts: boolean;
  showNativeListsToolbar: boolean;
}

export interface NativeTagRendererOptions {
  board?: BoardToolbarOptions;
  getStoredParentId?: (lookup: NativeTaskLookup) => string | undefined;
  onEdit?: NativeEditHandler;
  onDelete?: NativeEditHandler;
  isDeleted?: (domTaskId: string, domListId?: string) => boolean;
  getSnapshot?: () => TaskSnapshot;
  syncNativeStar?: (el: HTMLElement) => boolean | undefined;
  onDomStarsChange?: (changes: ReadonlyMap<string, boolean>) => void;
  includeInCatalog?: (taskId: string) => boolean;
  onDomTagsChange?: (counts: Map<string, number>) => void;
  getFallbackTagsByTaskId?: (taskId: string) => string[] | null;
  getAvailableTags?: () => string[];
  onAddTag?: (lookup: NativeTaskLookup, tag: string) => Promise<boolean>;
  onRemoveTag?: (lookup: NativeTaskLookup, tag: string) => Promise<boolean>;
}

/**
 * Renders interactive `.gtt-tag-chip` badges and add-tag controls on native Google Tasks cards
 * in both "Все задачи" (`A2loib`) and "Помеченные" (`dtz5Jf` / `Vc4gZd`) views,
 * hides tasks (and their subtasks) whose tags are disabled in the sidebar "Теги" section,
 * and reports DOM-discovered tags without altering Google's raw task description DOM directly.
 */
export class NativeTagRenderer {
  private readonly board?: NativeBoard;
  private readonly editButtons?: NativeTaskActionButtons;
  private readonly deleteButtons?: NativeTaskActionButtons;
  private controls?: BoardToolbar;
  private observer: MutationObserver | null = null;
  private unsubscribeTheme: (() => void) | null = null;
  private rafId: number | null = null;
  private isDarkTheme = false;
  private started = false;
  private hiddenTags = new Set<string>();
  private hiddenListIds = new Set<string>();
  private settings: NativeTagRendererSettings = {
    showNativeTags: true,
    showNativeTaskEditor: true,
    showNativeQuickDelete: true,
    showStarredTags: true,
    showNativeColumnCounts: true,
    showNativeListsToolbar: true,
  };
  private lastDomTagsSignature = '';
  private readonly tagOwners = new WeakMap<HTMLElement, { taskEl: HTMLElement; taskId: string }>();
  private readonly nativeParents = new Map<string, string>();
  private readonly cardCompletion = new WeakMap<HTMLElement, boolean>();
  private readonly pendingTagOverrides = new Map<string, PendingTagOverride>();
  private readonly staleNativeTags = new Map<string, Set<string>>();

  constructor(
    private readonly themeAdapter: ThemeAdapter,
    private readonly options: NativeTagRendererOptions = {},
  ) {
    if (options.board) this.board = new NativeBoard(options.board);
    if (options.onEdit) this.editButtons = new NativeTaskActionButtons(NATIVE_EDIT, options.onEdit);
    if (options.onDelete) this.deleteButtons = new NativeTaskActionButtons(NATIVE_DELETE, options.onDelete);
  }

  getNativeLists(): GoogleTaskList[] {
    return this.board?.getLists() ?? [];
  }

  setHiddenLists(domIds: string[]): void {
    this.hiddenListIds = new Set(domIds);
    this.scheduleSync();
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;

    this.unsubscribeTheme = this.themeAdapter.subscribe((isDark) => {
      this.isDarkTheme = isDark;
      this.syncThemeClasses();
    });

    this.syncAll();

    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        // Google can remove our tag row or buttons on focus, star or menu changes.
        // Repair every removal before paint, even if another record queued a full sync.
        if (mutation.type === 'childList') {
          for (const node of mutation.removedNodes) {
            if (node instanceof HTMLElement && !node.parentNode) {
              this.restoreTagRow(node);
              if (this.settings.showNativeTaskEditor) this.editButtons?.restore(node);
              if (this.settings.showNativeQuickDelete !== false) this.deleteButtons?.restore(node);
            }
          }
        }
        if (
          this.rafId !== null ||
          isOnlyOwnTagMutation(mutation, this.editButtons, this.deleteButtons) ||
          isEditorMutation(mutation)
        ) {
          continue;
        }
        const target =
          mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        if (
          (mutation.attributeName === 'disabled' || mutation.attributeName === 'aria-disabled') &&
          !target?.closest(NATIVE_COLUMN)
        ) continue;
        if (
          (mutation.attributeName === 'role' || mutation.attributeName === 'tabindex') &&
          !target?.matches('[jsname="rymPhb"]')
        ) continue;
        const toolbar = target?.closest<HTMLElement>(LISTS_TOOLBAR);
        if (toolbar && !containsNativeContent(toolbar)) {
          // Ignore control updates but reconcile a replaced heading or search bar.
          if (mutation.type !== 'childList' || (target !== toolbar && target?.parentElement !== toolbar)) continue;
        }
        // Google can toggle completion on the same card before replacing its
        // header. Ignore hover/focus classes without missing that transition.
        if (
          target &&
          mutation.attributeName &&
          VISIBILITY_ATTRIBUTES.includes(mutation.attributeName) &&
          !target.matches(BOARD_PARTS) &&
          !target.querySelector(BOARD_PARTS)
        ) {
          if (mutation.attributeName === 'class' && target instanceof HTMLElement) {
            const previous = this.cardCompletion.get(target);
            if (previous !== undefined && previous !== this.isCompletedTaskElement(target)) this.scheduleSync();
          }
          continue;
        }
        if (
          target?.closest(
            '.gtt-root, [data-gtt-nav-list], [data-gtt-nav-item], [data-gtt-tags-section], [data-gtt-native-tags], [data-gtt-native-edit], [data-gtt-native-delete], [data-gtt-native-column-count], [data-gtt-tag-picker]',
          )
        ) {
          continue;
        }
        this.scheduleSync();
      }
    });

    if (document.body) {
      this.observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          ...VISIBILITY_ATTRIBUTES,
          'role',
          'tabindex',
          'aria-pressed',
          'aria-checked',
          'disabled',
          'aria-disabled',
          'data-starred',
          'data-is-starred',
          'data-task-id',
          'data-task-list-id',
          'data-gtt-list-deleted',
          'data-type',
          'data-gtt-native-lists-toolbar',
          'data-rendered-value',
          'data-is-empty',
          'data-is-editing',
          'data-parent-task-id',
          'data-is-subtask',
          'title',
        ],
      });
    }

    document.addEventListener('input', this.handleNativeInput, true);
  }

  stop(): void {
    if (!this.started) {
      return;
    }
    this.started = false;

    document.removeEventListener('input', this.handleNativeInput, true);
    this.observer?.disconnect();
    this.observer = null;
    this.board?.stop();
    this.editButtons?.clear();
    this.deleteButtons?.clear();
    this.controls?.dispose();
    this.controls = undefined;
    ownedListsToolbars().forEach((toolbar) => toolbar.remove());
    this.hiddenListIds.clear();
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = null;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    closeActiveTagPicker();
    this.pendingTagOverrides.clear();
    this.staleNativeTags.clear();
    this.nativeParents.clear();
    this.lastDomTagsSignature = '';
    document
      .querySelectorAll(
        '[data-gtt-native-tags], [data-gtt-native-column-count], [data-gtt-tag-picker]',
      )
      .forEach((el) => {
        el.remove();
      });
    document.querySelectorAll<HTMLElement>('[data-gtt-picker-open]').forEach((el) => {
      delete el.dataset.gttPickerOpen;
    });
    document.querySelectorAll('.gtt-native-task-hidden').forEach((el) => {
      el.classList.remove('gtt-native-task-hidden');
    });
  }

  setHiddenTags(hiddenTags: ReadonlySet<string>): void {
    this.hiddenTags = new Set(hiddenTags);
    if (this.started) {
      this.syncAll();
    }
  }

  reconcileBulkChange(previous: TaskItem[]): void {
    for (const task of previous) {
      for (const id of collectCandidateDomIds(task.id, task.webViewLink)) {
        const stale = this.staleNativeTags.get(id) ?? new Set<string>();
        stale.add(task.tags.join(','));
        const override = this.pendingTagOverrides.get(id);
        if (override) stale.add(TagParser.extractTags(override.baseRawNotes).join(','));
        this.staleNativeTags.set(id, stale);
        this.pendingTagOverrides.delete(id);
      }
    }
    this.scheduleSync();
  }

  setSettings(settings: NativeTagRendererSettings): void {
    const changed =
      this.settings.showNativeTags !== settings.showNativeTags ||
      this.settings.showNativeTaskEditor !== settings.showNativeTaskEditor ||
      this.settings.showNativeQuickDelete !== settings.showNativeQuickDelete ||
      this.settings.showStarredTags !== settings.showStarredTags ||
      this.settings.showNativeColumnCounts !== settings.showNativeColumnCounts ||
      this.settings.showNativeListsToolbar !== settings.showNativeListsToolbar;
    if (!changed) {
      return;
    }
    this.settings = { ...settings };
    if (this.started) {
      this.syncAll();
    }
  }

  refreshLocale(): void {
    if (this.started) {
      this.syncAll();
    }
  }

  hasPendingOverride(taskId: string): boolean {
    const override = this.pendingTagOverrides.get(taskId);
    if (!override) {
      return false;
    }
    if (Date.now() > override.expiresAt) {
      this.pendingTagOverrides.delete(taskId);
      return false;
    }
    return true;
  }

  scheduleSync(): void {
    if (!this.started || this.rafId !== null) {
      return;
    }
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.syncAll();
    });
  }

  private readonly handleNativeInput = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) {
      return;
    }
    if (target.closest('.gtt-root, [data-gtt-tag-picker]')) {
      return;
    }
    const taskId = target.closest('[data-task-id]')?.getAttribute('data-task-id');
    if (taskId) {
      this.staleNativeTags.delete(taskId);
      this.scheduleSync();
    }
  };

  private syncThemeClasses(): void {
    document
      .querySelectorAll<HTMLElement>(
        '[data-gtt-native-tags], [data-gtt-native-column-count], gtt-lists-toolbar[data-gtt-native-lists-toolbar]',
      )
      .forEach((el) => {
        el.classList.toggle('gtt-theme-dark', this.isDarkTheme);
        el.classList.toggle('gtt-theme-light', !this.isDarkTheme);
      });
    syncActiveTagPickerTheme(this.isDarkTheme);
  }

  private syncAll(): void {
    this.board?.tasks.update(this.options.getSnapshot?.());
    if (!this.settings.showNativeTaskEditor) this.editButtons?.clear();
    if (this.settings.showNativeQuickDelete === false) this.deleteButtons?.clear();
    const taskNodes = document.querySelectorAll<HTMLElement>('[data-task-id]');
    const parentTasks: HTMLElement[] = [];
    const subtasks: HTMLElement[] = [];

    for (const taskEl of taskNodes) {
      if (taskEl.closest('.gtt-root, [data-gtt-list-deleted]')) {
        continue;
      }
      // Google Tasks attaches `data-task-id` to nested date/menu sub-controllers as well;
      // only process the outermost task card element.
      if (taskEl.parentElement?.closest('[data-task-id]')) {
        continue;
      }
      if (this.isSubtaskElement(taskEl)) {
        subtasks.push(taskEl);
      } else {
        parentTasks.push(taskEl);
      }
    }

    // Google can keep Starred mounted alongside All Tasks. Only list columns opt out of tag hiding.
    const showHiddenInLists = this.options.board?.getSettings().showHiddenTasks;
    const hiddenParentIds = new Set<string>();
    const domTagCounts = new Map<string, number>();
    const rows = new Map<HTMLElement, NativeRow[]>();

    for (const taskEl of parentTasks) {
      const taskId = taskEl.getAttribute('data-task-id')?.trim() ?? '';
      const column = taskEl.closest<HTMLElement>(NATIVE_COLUMN);
      const isCompleted = this.isCompletedTaskElement(taskEl);
      // Google flattens completed subtasks and drops data-parent-task-id. Recover
      // their actions only, keeping each row in the native completed section.
      const domListId = column?.dataset.taskListId;
      const completedSubtask = !!taskId && !!domListId &&
        this.trackCompletedParent(taskId, domListId, isCompleted);
      this.syncTaskActions(taskEl, completedSubtask, isCompleted);
      if (this.options.isDeleted?.(taskId, domListId)) {
        this.setTaskHidden(taskEl, true);
        continue;
      }
      const isEditing = this.isActivelyEditingTask(taskEl);

      if (isEditing && taskId && getActiveTagPickerKey() === `native:${taskId}`) {
        closeActiveTagPicker();
      }

      const { tags, rawNotes } = completedSubtask
        ? { tags: [], rawNotes: this.extractDescriptionText(taskEl) }
        : this.resolveTagsForElement(taskEl, taskId);
      this.syncCardDetails(taskEl, taskId, tags, rawNotes);

      if (tags.length > 0 && (this.options.includeInCatalog?.(taskId) ?? true)) {
        const increment = isCompleted ? 0 : 1;
        for (const tag of tags) {
          domTagCounts.set(tag, (domTagCounts.get(tag) ?? 0) + increment);
        }
      }

      const hiddenByTag =
        this.hiddenTags.size > 0 &&
        tags.some((tag) => this.hiddenTags.has(tag)) &&
        !isEditing;
      const shouldHide = hiddenByTag && !(showHiddenInLists && column);

      this.setTaskHidden(taskEl, shouldHide);
      if (this.board && column && taskId) {
        this.collectBoardRow(rows, column, taskEl, {
          id: taskId,
          notes: rawNotes,
          tags,
          completed: isCompleted,
          editing: isEditing,
          hidden: shouldHide,
          revealed: hiddenByTag && !shouldHide,
        });
      }
      if (shouldHide && taskId) {
        hiddenParentIds.add(taskId);
      }
    }

    for (const subtaskEl of subtasks) {
      const isCompleted = this.isCompletedTaskElement(subtaskEl);
      this.syncTaskActions(subtaskEl, true, isCompleted);
      const parentId = subtaskEl.getAttribute('data-parent-task-id')?.trim() ?? '';
      const id = subtaskEl.dataset.taskId;
      const column = subtaskEl.closest<HTMLElement>(NATIVE_COLUMN);
      const listId = column?.dataset.taskListId;
      if (parentId && id && listId) this.nativeParents.set(nativeKey(listId, id), parentId);
      if ((parentId && this.options.isDeleted?.(parentId, listId)) || (id && this.options.isDeleted?.(id, listId))) {
        this.setTaskHidden(subtaskEl, true);
        continue;
      }
      const hidden = !(showHiddenInLists && column) && parentId.length > 0 && hiddenParentIds.has(parentId);
      this.setTaskHidden(subtaskEl, hidden);
      const rawNotes = this.extractDescriptionText(subtaskEl);
      this.syncCardDetails(subtaskEl, id ?? '', [], rawNotes);
      if (this.board && column && id && parentId) {
        this.collectBoardRow(rows, column, subtaskEl, {
          id,
          parentId,
          notes: rawNotes,
          tags: [],
          completed: isCompleted,
          editing: this.isActivelyEditingTask(subtaskEl),
          hidden,
        });
      }
    }

    this.syncNativeColumnCounts(rows);

    if (this.board && this.options.onDomStarsChange) {
      const changes = this.board.tasks.starChanges(rows.values());
      if (changes.size) this.options.onDomStarsChange(changes);
    }

    if (this.options.onDomTagsChange) {
      const signature = Array.from(domTagCounts.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([tag, count]) => `${tag}:${count}`)
        .join('|');
      if (signature !== this.lastDomTagsSignature) {
        this.lastDomTagsSignature = signature;
        this.options.onDomTagsChange(domTagCounts);
      }
    }
  }

  // Google replaces the DOM card on every completion and undo. Retain only
  // IDs for navigation, never an old task or a version usable for writing.
  private trackCompletedParent(domTaskId: string, domListId: string, completed: boolean): boolean {
    const key = nativeKey(domListId, domTaskId);
    if (!completed) {
      this.nativeParents.delete(key);
      return false;
    }
    const parent = this.options.getStoredParentId?.({ domTaskId, domListId });
    if (parent) this.nativeParents.set(key, parent);
    return this.nativeParents.has(key);
  }

  parentLookup({ domTaskId, domListId }: NativeTaskLookup): NativeTaskLookup | undefined {
    if (!domListId) return;
    const parent = this.nativeParents.get(nativeKey(domListId, domTaskId));
    if (parent) return { domTaskId: parent, domListId };
  }

  completionChanged(trigger: HTMLElement, task: TaskItem): boolean {
    const card = trigger.closest<HTMLElement>('[data-task-id]');
    return !!card && this.isCompletedTaskElement(card) !== (task.status === 'completed');
  }

  private syncTaskActions(taskEl: HTMLElement, isSubtask: boolean, completed: boolean): void {
    this.cardCompletion.set(taskEl, completed);
    if (this.settings.showNativeTaskEditor) this.editButtons?.sync(taskEl, isSubtask);
    if (this.settings.showNativeQuickDelete === false) return;
    // Google supplies its own trash button once a task is completed.
    if (completed) this.deleteButtons?.clear(taskEl);
    else this.deleteButtons?.sync(taskEl, isSubtask);
  }

  private collectBoardRow(
    rows: Map<HTMLElement, NativeRow[]>,
    column: HTMLElement,
    element: HTMLElement,
    fields: Omit<NativeRow, 'element' | 'title'>,
  ): void {
    const group = rows.get(column) ?? [];
    group.push({
      ...fields,
      element,
      title: this.extractTitleText(element),
      starred: fields.parentId ? undefined : this.options.syncNativeStar?.(element),
    });
    rows.set(column, group);
  }

  private resolveTagsForElement(taskEl: HTMLElement, taskId: string): {
    tags: string[];
    rawNotes: string;
  } {
    const rawNotes = this.extractDescriptionText(taskEl);
    const override = taskId ? this.pendingTagOverrides.get(taskId) : undefined;

    if (override) {
      if (Date.now() > override.expiresAt || rawNotes !== override.baseRawNotes) {
        this.pendingTagOverrides.delete(taskId);
      } else {
        return { tags: override.tags, rawNotes };
      }
    }

    let { tags } = TagParser.parse(rawNotes);

    // Google's native DOM may still show the old notes after an API edit.
    if (this.staleNativeTags.get(taskId)?.has(tags.join(',')) && !this.isActivelyEditingTask(taskEl)) {
      const current = this.fallbackTags(taskId);
      if (current) tags = current;
    }

    if (tags.length === 0 && !rawNotes.trim() && taskId) {
      const fallback = this.fallbackTags(taskId);
      if (fallback && fallback.length > 0) {
        tags = fallback;
      }
    }

    return { tags, rawNotes };
  }

  private fallbackTags(taskId: string): string[] | null | undefined {
    // During a live search avoid scanning the entire snapshot for every row.
    return this.board?.tasks.getTags(taskId) ?? this.options.getFallbackTagsByTaskId?.(taskId);
  }

  private restoreTagRow(node: HTMLElement): void {
    const owner = this.tagOwners.get(node);
    if (!owner) return;
    const { taskEl, taskId } = owner;
    if (
      !taskEl.isConnected || taskEl.dataset.taskId?.trim() !== taskId ||
      taskEl.closest('.gtt-root') || taskEl.parentElement?.closest('[data-task-id]') ||
      this.isSubtaskElement(taskEl)
    ) {
      this.scheduleSync();
      return;
    }
    const { tags, rawNotes } = this.resolveTagsForElement(taskEl, taskId);
    this.syncCardDetails(taskEl, taskId, tags, rawNotes, node);
  }

  private syncCardDetails(
    taskEl: HTMLElement, taskId: string, tags: string[], rawNotes: string, detached?: HTMLElement,
  ): void {
    const column = taskEl.closest<HTMLElement>(NATIVE_COLUMN);
    const listId = column?.dataset.taskListId;
    const showTags = !this.isSubtaskElement(taskEl) && !(listId && this.nativeParents.has(nativeKey(listId, taskId))) &&
      (column ? this.settings.showNativeTags : this.settings.showStarredTags);
    // A confirmed API edit can reach the store before Google's own view repaints.
    const count = column && taskId && this.settings.showNativeTaskEditor && this.options.onEdit
      ? parseAttachmentNotes(this.board?.tasks.getNotes(taskId) ?? rawNotes).attachments.length : 0;
    if (!showTags) {
      if (getActiveTagPickerKey() === `native:${taskId}`) closeActiveTagPicker();
      tags = [];
    }

    const canEditTags = Boolean(showTags && taskId && (this.options.onAddTag || this.options.onRemoveTag));

    if (!count && tags.length === 0 && !canEditTags) {
      this.removeTagsContainer(taskEl);
      return;
    }

    const mount = this.findMountTarget(taskEl);
    if (!mount) {
      if (detached) this.scheduleSync();
      return;
    }

    const tagsKey = `${i18n.getLocale()}|${tags.join('\0')}|${canEditTags ? '1' : '0'}|${count}`;
    const container = taskEl.querySelector<HTMLElement>('[data-gtt-native-tags]') ?? detached ?? document.createElement('div');
    const owner = this.tagOwners.get(container);
    // Cloned and recycled cards need fresh listeners even if their tags match.
    if (owner?.taskEl === taskEl && owner.taskId === taskId && container.dataset.gttTagsKey === tagsKey) {
      container.classList.toggle('gtt-theme-dark', this.isDarkTheme);
      container.classList.toggle('gtt-theme-light', !this.isDarkTheme);
      container.classList.toggle('gtt-native-tags-empty', tags.length === 0 && !count);
    } else {
      this.renderTags(container, taskEl, canEditTags ? taskId : '', tags, tagsKey, count);
      this.tagOwners.set(container, { taskEl, taskId });
    }

    if (container.parentElement !== mount.parent) {
      if (mount.afterElement) mount.afterElement.insertAdjacentElement('afterend', container);
      else mount.parent.appendChild(container);
    }
  }

  private renderTags(
    container: HTMLElement, taskEl: HTMLElement, taskId: string, tags: string[], tagsKey: string, count: number,
  ): void {
    container.className = this.isDarkTheme
      ? 'gtt-native-tags gtt-theme-dark'
      : 'gtt-native-tags gtt-theme-light';
    if (tags.length === 0 && !count) {
      container.classList.add('gtt-native-tags-empty');
    }
    container.dataset.gttNativeTags = 'true';
    container.dataset.gttTagsKey = tagsKey;

    const fragment = document.createDocumentFragment();
    for (const tag of tags) {
      const chip = document.createElement('span');
      chip.className = 'gtt-tag-chip';
      bindTagColor(chip, tag);

      const chipLabel = document.createElement('span');
      chipLabel.className = 'gtt-tag-chip-label';
      chipLabel.textContent = tag;
      chip.appendChild(chipLabel);

      if (taskId && this.options.onRemoveTag) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'gtt-tag-remove-btn';
        removeBtn.title = t('task.tag.remove_title', { tag });
        removeBtn.setAttribute('aria-label', t('task.tag.remove_aria', { tag }));
        removeBtn.appendChild(Icons.close(12));

        const blockNativeFocus = (event: Event): void => {
          event.preventDefault();
          event.stopPropagation();
        };
        removeBtn.addEventListener('pointerdown', blockNativeFocus);
        removeBtn.addEventListener('mousedown', blockNativeFocus);
        removeBtn.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          void this.changeTag(taskEl, taskId, tag, 'remove');
        });
        chip.appendChild(removeBtn);
      }

      fragment.appendChild(chip);
    }

    if (count) {
      fragment.appendChild(attachmentBadge(count, trigger => {
        const lookup = nativeEditTarget(trigger);
        if (lookup) void this.options.onEdit?.(lookup, trigger);
      }));
    }

    if (taskId && this.options.onAddTag) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'gtt-tag-add-btn';
      addBtn.title = t('task.tag.add');
      addBtn.setAttribute('aria-label', t('task.tag.add'));
      addBtn.appendChild(Icons.plus(13));

      const blockNativeFocus = (event: Event): void => {
        event.preventDefault();
        event.stopPropagation();
      };
      addBtn.addEventListener('pointerdown', blockNativeFocus);
      addBtn.addEventListener('mousedown', blockNativeFocus);
      addBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.openTagPickerForNativeTask(taskEl, container, addBtn, taskId);
      });
      fragment.appendChild(addBtn);
    }

    container.replaceChildren(fragment);
  }

  private openTagPickerForNativeTask(
    taskEl: HTMLElement,
    tagsContainer: HTMLElement,
    triggerBtn: HTMLElement,
    taskId: string,
  ): void {
    const { tags: currentTags } = this.resolveTagsForElement(taskEl, taskId);
    const availableTags = this.options.getAvailableTags?.() ?? [];

    const handle = openTagPickerPopup({
      anchorKey: `native:${taskId}`,
      anchorEl: tagsContainer,
      triggerEl: triggerBtn,
      currentTags,
      availableTags,
      isDark: this.isDarkTheme,
      onSelectTag: async (tag) => {
        await this.changeTag(taskEl, taskId, tag, 'add');
      },
      onClose: () => {
        delete taskEl.dataset.gttPickerOpen;
      },
    });

    if (handle) {
      taskEl.dataset.gttPickerOpen = 'true';
    } else {
      delete taskEl.dataset.gttPickerOpen;
    }
  }

  private async changeTag(taskEl: HTMLElement, taskId: string, tag: string, mode: 'add' | 'remove'): Promise<void> {
    const change = mode === 'add' ? this.options.onAddTag : this.options.onRemoveTag;
    if (!change) return;
    const { tags, rawNotes } = this.resolveTagsForElement(taskEl, taskId);
    if (tags.includes(tag) === (mode === 'add')) return;

    const lookup = this.buildTaskLookup(taskEl, taskId, rawNotes);
    const override = {
      tags: mode === 'add' ? [...tags, tag] : tags.filter(item => item !== tag),
      baseRawNotes: rawNotes,
      expiresAt: Date.now() + OPTIMISTIC_OVERRIDE_TTL_MS,
    };
    this.pendingTagOverrides.set(taskId, override);
    this.syncAll();

    const ok = await change(lookup, tag);
    // Several clicks can share a single failed PATCH. Only the last one may
    // roll back the row, and none of the intermediate overrides were saved.
    if (!ok && this.pendingTagOverrides.get(taskId) === override) {
      this.pendingTagOverrides.delete(taskId);
      this.syncAll();
    }
  }

  private buildTaskLookup(
    taskEl: HTMLElement,
    domTaskId: string,
    rawNotes: string,
  ): NativeTaskLookup {
    const title = this.extractTitleText(taskEl);
    const { domListId, listTitle } = this.extractListContext(taskEl);
    return {
      domTaskId,
      domListId,
      listTitle,
      title,
      rawNotes,
    };
  }

  private extractTitleText(taskEl: HTMLElement): string {
    // 1. "Все задачи" layout (`[jsname="GYcwYe"]`)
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

    // 2. "Помеченные" layout (`.tpCEjc`)
    const starredTitle = taskEl.querySelector<HTMLElement>('.tpCEjc');
    if (starredTitle) {
      return (starredTitle.textContent ?? '').trim();
    }

    return '';
  }

  private extractListContext(taskEl: HTMLElement): { domListId?: string; listTitle?: string } {
    // 1. "Все задачи" column card (`.bRcSk[data-task-list-id]`)
    const column = taskEl.closest<HTMLElement>('.bRcSk[data-task-list-id]');
    if (column) {
      const domListId = column.getAttribute('data-task-list-id')?.trim() || undefined;
      const headerWithTitle = column.querySelector<HTMLElement>('[data-title]');
      const listTitle =
        headerWithTitle?.getAttribute('data-title')?.trim() ||
        column.querySelector<HTMLElement>('h2')?.textContent?.trim() ||
        undefined;
      return { domListId, listTitle };
    }

    // 2. Fallback: nearest ancestor with non-empty data-task-list-id (skipping outer `.N6pmG[data-task-list-id=""]`)
    let cursor: HTMLElement | null = taskEl.parentElement;
    while (cursor) {
      const id = cursor.getAttribute('data-task-list-id')?.trim();
      if (id) {
        const listTitle = cursor.querySelector<HTMLElement>('[data-title]')?.getAttribute('data-title')?.trim();
        return { domListId: id, listTitle: listTitle || undefined };
      }
      cursor = cursor.parentElement;
    }

    return {};
  }

  private setTaskHidden(taskEl: HTMLElement, hidden: boolean): void {
    const host = taskEl.closest<HTMLElement>('[role="listitem"]') ?? taskEl;
    if (host.classList.contains('gtt-native-task-hidden') !== hidden) {
      host.classList.toggle('gtt-native-task-hidden', hidden);
    }
  }

  private isCompletedTaskElement(taskEl: HTMLElement): boolean {
    return (
      taskEl.classList.contains('meoBpd') ||
      taskEl.classList.contains('hH0tic') ||
      taskEl.closest('.meoBpd, .hH0tic') !== null ||
      taskEl.closest('[jsname="wRRJxb"], [jsname="kjS44"]') !== null
    );
  }

  private syncNativeColumnCounts(rows: ReadonlyMap<HTMLElement, NativeRow[]>): void {
    const columns = Array.from(document.querySelectorAll<HTMLElement>(NATIVE_COLUMN)).filter(
      (column) => !column.closest('.gtt-root, [data-gtt-list-deleted]'),
    );
    this.board?.sync(columns, rows, this.hiddenListIds);

    if (!this.settings.showNativeColumnCounts) {
      document.querySelectorAll('[data-gtt-native-column-count]').forEach((el) => {
        el.remove();
      });
    } else {
      for (const column of columns) {
        const heading = column.querySelector<HTMLElement>('.TlMQ8b > h2.kaBGi, .TlMQ8b > h2, h2.kaBGi');
        const headerRow = heading?.parentElement;
        if (!heading || !headerRow) {
          continue;
        }

        const activeCount = this.board?.counts.get(column) ?? this.countVisibleActiveTasksInColumn(column);
        let badge = headerRow.querySelector<HTMLElement>(':scope > [data-gtt-native-column-count]');
        if (!badge) {
          badge = document.createElement('span');
          badge.className = this.isDarkTheme
            ? 'gtt-column-count gtt-native-column-count gtt-theme-dark'
            : 'gtt-column-count gtt-native-column-count gtt-theme-light';
          badge.dataset.gttNativeColumnCount = 'true';
          heading.insertAdjacentElement('afterend', badge);
        } else {
          badge.classList.toggle('gtt-theme-dark', this.isDarkTheme);
          badge.classList.toggle('gtt-theme-light', !this.isDarkTheme);
        }

        const nextText = String(activeCount);
        if (badge.textContent !== nextText) {
          badge.textContent = nextText;
        }
        const nextLabel = t(this.board ? 'board.task_count' : 'column.active_tasks_aria', { count: activeCount });
        if (badge.getAttribute('aria-label') !== nextLabel) {
          badge.setAttribute('aria-label', nextLabel);
        }
      }
    }

    this.syncNativeListsToolbar(columns);
  }

  private syncNativeListsToolbar(columns: readonly HTMLElement[]): void {
    const board = this.settings.showNativeListsToolbar || this.board ? findListsBoard(columns) : null;
    let toolbar: HTMLElement | null = null;
    for (const existing of ownedListsToolbars()) {
      if (
        board && !toolbar && existing.parentElement === board.host &&
        existing.querySelector(':scope > .gtt-tags-toolbar-left > .gtt-tags-toolbar-status')
      ) {
        toolbar = existing;
      } else {
        existing.remove();
      }
    }
    if (!board) {
      this.controls?.dispose();
      this.controls = undefined;
      return;
    }

    if (!toolbar) {
      // Keep Google's first child in place. CSS puts this distinct tag above the scroller.
      toolbar = document.createElement('gtt-lists-toolbar');
      toolbar.className = this.isDarkTheme
        ? 'gtt-native-lists-toolbar gtt-theme-dark'
        : 'gtt-native-lists-toolbar gtt-theme-light';
      toolbar.dataset.gttNativeListsToolbar = 'true';

      const headingGroup = document.createElement('div');
      headingGroup.className = 'gtt-tags-toolbar-left';

      const iconWrap = document.createElement('span');
      iconWrap.className = 'gtt-tags-toolbar-icon';
      iconWrap.appendChild(Icons.list(18));
      headingGroup.appendChild(iconWrap);

      const status = document.createElement('span');
      status.className = 'gtt-tags-toolbar-status';
      headingGroup.appendChild(status);

      toolbar.appendChild(headingGroup);
      board.host.appendChild(toolbar);
    } else {
      toolbar.classList.toggle('gtt-theme-dark', this.isDarkTheme);
      toolbar.classList.toggle('gtt-theme-light', !this.isDarkTheme);
    }

    const statusEl = toolbar.querySelector<HTMLElement>('.gtt-tags-toolbar-status');
    const nextStatusText = t('column.list.count_title', { number: board.count });
    if (statusEl && statusEl.textContent !== nextStatusText) {
      statusEl.textContent = nextStatusText;
    }
    if (this.options.board) {
      const heading = toolbar.querySelector<HTMLElement>(':scope > .gtt-tags-toolbar-left')!;
      heading.toggleAttribute('hidden', !this.settings.showNativeListsToolbar);
      // Recreate controls from board state. Never move an old DOM reference into a new host.
      if (!this.controls?.isMountedIn(toolbar)) {
        this.controls?.dispose();
        toolbar.querySelectorAll(':scope > .gtt-board-toolbar').forEach((el) => el.remove());
        this.controls = new BoardToolbar({ ...this.options.board, allowSorting: false });
        heading.after(this.controls.getElement());
      } else {
        this.controls.update();
      }
      let hint = toolbar.querySelector<HTMLElement>('.gtt-native-board-empty');
      if (!hint) {
        hint = document.createElement('div');
        hint.className = 'gtt-native-board-empty';
        hint.setAttribute('role', 'status');
        toolbar.appendChild(hint);
      }
      hint.toggleAttribute('hidden', board.count > 0 || columns.length === 0);
      const label = t('board.empty');
      if (hint.textContent !== label) hint.textContent = label;
    }
  }

  private countVisibleActiveTasksInColumn(column: HTMLElement): number {
    const activeContainer = column.querySelector<HTMLElement>('[jsname="dITKB"]') ?? column;
    const taskNodes = activeContainer.querySelectorAll<HTMLElement>('[data-task-id]');
    let count = 0;

    for (const taskEl of taskNodes) {
      if (taskEl.closest('.gtt-root')) {
        continue;
      }
      if (taskEl.parentElement?.closest('[data-task-id]')) {
        continue;
      }
      const taskId = taskEl.getAttribute('data-task-id')?.trim();
      if (!taskId) {
        continue;
      }
      if (this.isCompletedTaskElement(taskEl)) {
        continue;
      }
      const host = taskEl.closest<HTMLElement>('[role="listitem"]') ?? taskEl;
      if (host.classList.contains('gtt-native-task-hidden')) {
        continue;
      }
      count += 1;
    }

    return count;
  }

  private isActivelyEditingTask(taskEl: HTMLElement): boolean {
    if (taskEl.querySelector('[data-is-editing="true"]')) {
      return true;
    }
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      taskEl.contains(active) &&
      !active.closest('[data-gtt-tag-picker]') &&
      active.matches('textarea, input, [contenteditable="true"]')
    ) {
      return true;
    }
    return false;
  }

  private removeTagsContainer(taskEl: HTMLElement): void {
    taskEl.querySelectorAll<HTMLElement>('[data-gtt-native-tags], [data-gtt-tag-picker]').forEach((el) => {
      this.tagOwners.delete(el);
      el.remove();
    });
    delete taskEl.dataset.gttPickerOpen;
  }

  private isSubtaskElement(taskEl: HTMLElement): boolean {
    const parentId = taskEl.getAttribute('data-parent-task-id');
    if (parentId && parentId.trim().length > 0) {
      return true;
    }
    return taskEl.getAttribute('data-is-subtask') === 'true';
  }

  /**
   * Reads the raw task description from native Google Tasks DOM without modifying it.
   * Supports both "Все задачи" (`A2loib`) and "Помеченные" (`Vc4gZd`) card structures,
   * in read mode and live inline edit mode.
   */
  private extractDescriptionText(taskEl: HTMLElement): string {
    // 1. "Все задачи" layout (`[jsname="ij8cu"]` / `[jsname="NorrI"]`)
    const allTasksDescBox = taskEl.querySelector<HTMLElement>('[jsname="ij8cu"]');
    if (allTasksDescBox) {
      const descGroup = allTasksDescBox.querySelector<HTMLElement>('[jsname="NorrI"]');
      if (descGroup?.getAttribute('data-is-editing') === 'true') {
        const activeTextarea = descGroup.querySelector<HTMLTextAreaElement>('textarea');
        if (activeTextarea) {
          return activeTextarea.value;
        }
      }
      if (allTasksDescBox.getAttribute('data-is-empty') === 'true') {
        return '';
      }
      if (descGroup) {
        const rendered = descGroup.getAttribute('data-rendered-value');
        if (rendered !== null) {
          return rendered;
        }
        const blob = descGroup.querySelector<HTMLElement>('[jsname="ok3btb"]');
        if (blob) {
          return blob.textContent ?? '';
        }
      }
      const fallbackTextarea = allTasksDescBox.querySelector<HTMLTextAreaElement>('textarea');
      if (fallbackTextarea && !fallbackTextarea.closest('[data-is-editing="false"]')) {
        return fallbackTextarea.value;
      }
      return allTasksDescBox.textContent ?? '';
    }

    // 2. "Помеченные" layout (`.Vc4gZd` / `.lRTrVc` / inline edit `<textarea>`)
    const starredDesc = taskEl.querySelector<HTMLElement>('.lRTrVc');
    if (starredDesc) {
      const textarea = starredDesc.querySelector<HTMLTextAreaElement>('textarea');
      return textarea ? textarea.value : (starredDesc.textContent ?? '');
    }

    // Live edit textarea in "Помеченные" or alternative layout
    const textareas = taskEl.querySelectorAll<HTMLTextAreaElement>('textarea');
    for (const ta of textareas) {
      const label = `${ta.getAttribute('aria-label') ?? ''} ${ta.placeholder ?? ''}`;
      if (TITLE_FIELD_PATTERN.test(label)) {
        continue;
      }
      if (NOTES_FIELD_PATTERN.test(label) || ta.value.includes(':tags:')) {
        return ta.value;
      }
    }

    // Resilient fallback if Google renames `.lRTrVc` in "Помеченные":
    // look inside the text column (`.Im3aY` / `.jl0T2c`), skipping title, chips, and menus.
    const textColumn = taskEl.querySelector<HTMLElement>('.Im3aY, .jl0T2c');
    if (textColumn) {
      for (const child of Array.from(textColumn.children)) {
        if (!(child instanceof HTMLElement)) {
          continue;
        }
        if (
          child.classList.contains('tpCEjc') ||
          child.classList.contains('IBSSZb') ||
          child.classList.contains('rLmHQ') ||
          child.hasAttribute('data-gtt-native-tags') ||
          child.matches('button, [role="menu"]')
        ) {
          continue;
        }
        const ariaLabel = child.getAttribute('aria-label') ?? '';
        if (TITLE_FIELD_PATTERN.test(ariaLabel)) {
          continue;
        }
        const text = child.textContent ?? '';
        if (text.includes(':tags:')) {
          return text;
        }
      }
    }

    return '';
  }

  private findMountTarget(
    taskEl: HTMLElement,
  ): { parent: HTMLElement; afterElement: HTMLElement | null } | null {
    // 1. "Все задачи" layout: mount inside `.bZ0Lef` right after `[jsname="o1L2mb"]` (or `[jsname="ij8cu"]`)
    const allTasksMeta = taskEl.querySelector<HTMLElement>('[jsname="o1L2mb"]');
    if (allTasksMeta?.parentElement) {
      return { parent: allTasksMeta.parentElement, afterElement: allTasksMeta };
    }
    const allTasksDesc = taskEl.querySelector<HTMLElement>('[jsname="ij8cu"]');
    if (allTasksDesc?.parentElement) {
      return { parent: allTasksDesc.parentElement, afterElement: allTasksDesc };
    }

    // 2. "Помеченные" layout: mount inside `.Im3aY` right after `.IBSSZb` (or at end of `.Im3aY`)
    const starredBody = taskEl.querySelector<HTMLElement>('.Im3aY');
    if (starredBody) {
      const chipsRow = starredBody.querySelector<HTMLElement>('.IBSSZb');
      return {
        parent: starredBody,
        afterElement: chipsRow && chipsRow.parentElement === starredBody ? chipsRow : null,
      };
    }

    const starredColumn = taskEl.querySelector<HTMLElement>('.jl0T2c');
    if (starredColumn) {
      return { parent: starredColumn, afterElement: null };
    }

    return null;
  }
}
