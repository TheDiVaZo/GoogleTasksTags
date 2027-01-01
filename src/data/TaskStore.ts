import { buildTaskTree, compareByPosition } from '../domain/TaskTreeBuilder';
import { mergeTaskUpdates } from './taskUpdates';
import type { TaskChangeEvent } from '../shared/messages';
import { changeHiddenTags } from '../settings/TagMetadata';
import type {
  GoogleTaskList,
  SidebarListVisibilityEntry,
  TaskItem,
  TaskSnapshot,
  TaskTreeNode,
} from '../shared/types';

export type StoreListener = (snapshot: TaskSnapshot) => void;

export interface NativeTaskLookup {
  domTaskId: string;
  domListId?: string;
  listTitle?: string;
  title?: string;
  rawNotes?: string;
}

function normalizeBase64(value: string): string {
  return value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
}

function tryDecodeBase64(value: string): string | null {
  if (!value || value.length < 4) {
    return null;
  }
  try {
    // atob accepts unpadded IDs. Avoid normalizing the common alphanumeric case.
    const normalized = /[-_=]/.test(value) ? normalizeBase64(value) : value;
    if (normalized.length % 4 === 1 || !/^[A-Za-z0-9+/]+$/.test(normalized)) {
      return null;
    }
    return atob(normalized);
  } catch {
    return null;
  }
}

function matchesDomId(apiId: string, domId: string): boolean {
  if (!domId || !apiId) {
    return false;
  }
  if (apiId === domId) {
    return true;
  }
  const decodedApi = tryDecodeBase64(apiId);
  if (decodedApi === domId) {
    return true;
  }
  const decodedDom = tryDecodeBase64(domId);
  if (decodedDom === apiId) {
    return true;
  }
  return false;
}

/** A title cannot disambiguate aliases for two different lists. */
export function findListByDomId(lists: GoogleTaskList[], domId: string): GoogleTaskList | undefined {
  const matching = lists.filter(list =>
    domId === '~default' ? list.isDefault : matchesDomId(list.id, domId));
  return matching.length === 1 ? matching[0] : undefined;
}

/** Keep row positions so a title, tag or ETag patch always returns the current object. */
class NativeTaskIndex {
  private source?: TaskItem[];
  private readonly raw = new Map<string, number[]>();
  private readonly decoded = new Map<string, number[]>();

  private update(tasks: TaskItem[]): void {
    const previous = this.source;
    if (previous === tasks) return;
    this.source = tasks;
    if (previous?.length === tasks.length && tasks.every((task, index) => {
      const old = previous[index]!;
      return task.id === old.id && task.webViewLink === old.webViewLink;
    })) return;

    this.raw.clear();
    this.decoded.clear();
    const add = (map: Map<string, number[]>, id: string, index: number) => {
      const rows = map.get(id);
      if (rows) rows.push(index);
      else map.set(id, [index]);
    };
    const indexId = (id: string, index: number) => {
      add(this.raw, id, index);
      const decoded = tryDecodeBase64(id);
      if (decoded) add(this.decoded, decoded, index);
    };
    tasks.forEach((task, index) => {
      indexId(task.id, index);
      const linkedId = task.webViewLink?.split(/[?#]/, 1)[0]?.split('/').filter(Boolean).pop();
      if (linkedId && linkedId !== task.id) indexId(linkedId, index);
    });
  }

  matches(tasks: TaskItem[], id: string): TaskItem[] {
    if (!id) return [];
    this.update(tasks);
    // Decode at most one side, just like matchesDomId. Multiple aliases may
    // identify the same row, and tag display uses the first parent in store order.
    const decoded = tryDecodeBase64(id);
    const rows = new Set([
      ...(this.raw.get(id) ?? []),
      ...(this.decoded.get(id) ?? []),
      ...(decoded ? this.raw.get(decoded) ?? [] : []),
    ]);
    return [...rows].sort((a, b) => a - b).map(index => tasks[index]!);
  }
}

function areVisibilityEntriesEqual(
  a: SidebarListVisibilityEntry[] | null,
  b: SidebarListVisibilityEntry[] | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      !left ||
      !right ||
      left.domListId !== right.domListId ||
      left.title !== right.title ||
      left.visible !== right.visible
    ) {
      return false;
    }
  }
  return true;
}

/**
 * In-memory reactive state store for Google Tasks.
 * Does NOT persist anything to localStorage, IndexedDB, or chrome.storage.
 * Guarantees that multi-column task representations stay strictly synchronized.
 */
export class TaskStore {
  private lists: GoogleTaskList[] = [];
  private tasks: TaskItem[] = [];
  private readonly nativeTasks = new NativeTaskIndex();
  private readonly pendingDeletes = new Set<string>();
  private readonly pendingSubtaskOrders = new Map<string, ReadonlyMap<string, number>>();
  private displayTasks?: TaskItem[];
  private sidebarListVisibility: SidebarListVisibilityEntry[] | null = null;
  private orderedLists: GoogleTaskList[] = [];
  private visibleLists: GoogleTaskList[] = [];
  private readonly hiddenListIds = new Set<string>();
  private hiddenTags = new Set<string>();
  private manualTags = new Set<string>();
  private lastSyncedAt = 0;
  private readonly listeners = new Set<StoreListener>();

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): TaskSnapshot {
    return {
      lists: this.lists,
      tasks: this.tasks,
      lastSyncedAt: this.lastSyncedAt,
    };
  }

  // Keep the authoritative rows available to refreshes and concurrent writes.
  // Undo simply lifts the mask, revealing the latest versions in their current order.
  getDisplaySnapshot(): TaskSnapshot {
    const snapshot = this.getSnapshot();
    if (!this.pendingDeletes.size) return snapshot;
    this.displayTasks ??= this.tasks.filter(task => !this.isPendingDelete(task));
    return { ...snapshot, tasks: this.displayTasks };
  }

  isPendingDelete(task: TaskItem): boolean {
    return this.pendingDeletes.has(JSON.stringify([task.listId, task.id])) ||
      (!!task.parent && this.pendingDeletes.has(JSON.stringify([task.listId, task.parent])));
  }

  hasPendingDeleteInTree(task: TaskItem): boolean {
    return this.pendingDeletes.size > 0 && (this.isPendingDelete(task) || this.tasks.some(child =>
      child.listId === task.listId && child.parent === task.id && this.isPendingDelete(child)));
  }

  setPendingDelete(listId: string, taskId: string, pending: boolean): void {
    const key = JSON.stringify([listId, taskId]);
    if (this.pendingDeletes.has(key) === pending) return;
    if (pending) this.pendingDeletes.add(key);
    else this.pendingDeletes.delete(key);
    this.emit();
  }

  setSidebarListVisibility(entries: SidebarListVisibilityEntry[] | null): void {
    const normalized = entries && entries.length > 0 ? entries : null;
    if (areVisibilityEntriesEqual(this.sidebarListVisibility, normalized)) {
      return;
    }
    this.sidebarListVisibility = normalized;
    this.updateListLayout();
    this.emit();
  }

  getHiddenTags(): ReadonlySet<string> {
    return this.hiddenTags;
  }

  getManualTags(): ReadonlySet<string> {
    return this.manualTags;
  }

  setManualTags(tags: ReadonlySet<string>): void {
    if (tags.size === this.manualTags.size && [...tags].every(tag => this.manualTags.has(tag))) return;
    this.manualTags = new Set(tags);
    this.emit();
  }

  applyRemoteChanges(event: TaskChangeEvent): TaskItem[] {
    const before = this.tasks;
    const { tasks, previous } = mergeTaskUpdates(before, event);
    this.tasks = tasks;
    if (event.type === 'TAGS_CHANGED' && event.complete) {
      const { from, to, merged } = event;
      this.hiddenTags = new Set(changeHiddenTags(this.hiddenTags, from, to, merged));
    }
    if (tasks !== before || event.type === 'TAGS_CHANGED') this.emit();
    return previous;
  }

  setHiddenTags(tags: ReadonlySet<string>): void {
    if (
      tags.size === this.hiddenTags.size &&
      Array.from(tags).every((tag) => this.hiddenTags.has(tag))
    ) {
      return;
    }
    this.hiddenTags = new Set(tags);
    this.emit();
  }

  toggleTagVisibility(tag: string): boolean {
    if (this.hiddenTags.has(tag)) {
      this.hiddenTags.delete(tag);
      this.emit();
      return true;
    }
    this.hiddenTags.add(tag);
    this.emit();
    return false;
  }

  /**
   * Counts active (non-completed) parent tasks per tag across all lists in store.
   * Manually created tags and tags on completed parents remain available at count 0.
   */
  getAllTagCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const tag of this.manualTags) counts.set(tag, 0);
    for (const task of this.getDisplaySnapshot().tasks) {
      if (task.parent || task.tags.length === 0) {
        continue;
      }
      const increment = task.status === 'completed' ? 0 : 1;
      for (const tag of task.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + increment);
      }
    }
    return counts;
  }

  /**
   * Returns parsed tags for a parent task by DOM or API taskId (used as fallback in native DOM views).
   */
  getTaskTagsById(taskId: string): string[] | null {
    const task = this.nativeTasks.matches(this.tasks, taskId).find(item => !item.parent);
    return task ? task.tags : null;
  }

  /** Editing requires a unique ID match, including for subtasks with identical titles. */
  findNativeTaskById(lookup: Pick<NativeTaskLookup, 'domTaskId' | 'domListId'>): TaskItem | undefined {
    const taskId = lookup.domTaskId.trim();
    const listId = lookup.domListId?.trim();
    if (!taskId) return undefined;

    // A globally unique ID cannot be inferred from just the first few lists.
    // Even the default-list alias needs a positively identified list here.
    const partialList = !this.lastSyncedAt && listId ? this.findListByDomId(listId) : undefined;
    if (!this.lastSyncedAt && !partialList) return undefined;
    let match: TaskItem | undefined;
    for (const task of this.nativeTasks.matches(this.tasks, taskId)) {
      if (partialList && task.listId !== partialList.id) continue;
      // Google uses an alias for the default list, so its task ID must be unique globally.
      if (listId && listId !== '~default' && !matchesDomId(task.listId, listId)) continue;
      if (match) return undefined;
      match = task;
    }
    if (match && listId === '~default' && this.lists.find(list => list.id === match.listId)?.isDefault === false) {
      return undefined;
    }
    return match;
  }

  /** Read-only fallback for opaque IDs. Writes must always use findNativeTaskById. */
  findNativeTask(lookup: NativeTaskLookup): TaskItem | undefined {
    const exact = this.findNativeTaskById(lookup);
    if (exact) return exact.parent ? undefined : exact;
    // Never override a conflicting or ambiguous ID with a text match.
    const taskId = lookup.domTaskId.trim();
    if (this.nativeTasks.matches(this.tasks, taskId).length) return undefined;

    const title = lookup.title?.trim();
    const listId = lookup.domListId?.trim();
    const listTitle = lookup.listTitle?.trim();
    if (!title || (!listId && !listTitle)) return undefined;
    const list = listId ? this.findListByDomId(listId) : undefined;
    const notes = lookup.rawNotes?.trim() ?? '';
    const matches = this.tasks.filter(item =>
      !item.parent && item.title.trim() === title && item.notes.trim() === notes &&
      (listId ? item.listId === list?.id : item.listTitle.trim() === listTitle));
    return matches.length === 1 ? matches[0] : undefined;
  }

  /** Compare against confirmed Google positions, independent of previews and board filters. */
  hasSubtaskOrder(parent: TaskItem, ids: readonly string[]): boolean {
    const siblings = this.tasks.filter(t => t.listId === parent.listId && t.parent === parent.id);
    return siblings.length === ids.length && siblings.sort(compareByPosition).every((task, i) => task.id === ids[i]);
  }

  /** Keep optimistic order out of task records, version checks and editor drafts. */
  previewSubtaskOrder(parent: TaskItem, ids?: readonly string[]): void {
    const key = JSON.stringify([parent.listId, parent.id]);
    if (ids) {
      this.pendingSubtaskOrders.set(key, new Map(ids.map((id, i) => [id, i])));
    } else {
      const previous = this.pendingSubtaskOrders.get(key);
      this.pendingSubtaskOrders.delete(key);
      if (!previous || this.hasSubtaskOrder(parent, [...previous.keys()])) return;
    }
    this.emit();
  }

  /** Bypass only sidebar visibility. Pending deletions stay masked even in global search. */
  getTaskTree(showHiddenTasks = false): TaskTreeNode[] {
    const { tasks } = this.getDisplaySnapshot();
    const hasHidden = this.hiddenListIds.size || this.hiddenTags.size;
    const hidden = (task: TaskItem) => this.isListHiddenBySidebar(task.listId) ||
      (!task.parent && task.tags.some(tag => this.hiddenTags.has(tag)));
    const tree = buildTaskTree(hasHidden && !showHiddenTasks ? tasks.filter(task => !hidden(task)) : tasks);
    if (hasHidden && showHiddenTasks) {
      for (const node of tree) {
        if (hidden(node.task)) node.hiddenBySidebar = true;
      }
    }
    if (this.pendingSubtaskOrders.size) {
      for (const { task, subtasks } of tree) {
        const order = this.pendingSubtaskOrders.get(JSON.stringify([task.listId, task.id]));
        if (order && order.size === subtasks.length && subtasks.every(child => order.has(child.id))) {
          subtasks.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
        }
      }
    }
    return tree;
  }

  getVisibleLists(showHiddenTasks = false): readonly GoogleTaskList[] {
    return showHiddenTasks ? this.orderedLists : this.visibleLists;
  }

  /** Use the same sidebar-to-API mapping for column order, empty lists and task visibility. */
  private updateListLayout(): void {
    this.hiddenListIds.clear();
    const entries = this.sidebarListVisibility;
    if (!entries) {
      this.orderedLists = this.lists;
      this.visibleLists = this.lists;
      return;
    }

    const remaining = new Map(this.lists.map(list => [list.id, list]));
    const matches = new Map<SidebarListVisibilityEntry, GoogleTaskList>();
    const match = (lookup: (entry: SidebarListVisibilityEntry) => GoogleTaskList | undefined) => {
      for (const entry of entries) {
        if (matches.has(entry)) continue;
        const list = lookup(entry);
        if (!list) continue;
        matches.set(entry, list);
        remaining.delete(list.id);
      }
    };

    // Resolve IDs before titles so that lists with the same name remain distinct.
    match(entry => remaining.get(entry.domListId));
    match(entry => this.lists.find(list => remaining.has(list.id) && matchesDomId(list.id, entry.domListId)));
    match(entry => entry.domListId === '~default'
      ? this.lists.find(list => remaining.has(list.id) && list.isDefault) : undefined);
    match(entry => this.lists.find(list => remaining.has(list.id) && list.title.trim() === entry.title.trim()));
    match(entry => entry.domListId === '~default' ? remaining.values().next().value : undefined);

    this.orderedLists = [];
    for (const entry of entries) {
      const list = matches.get(entry);
      if (!list) continue;
      this.orderedLists.push(list);
      if (!entry.visible) this.hiddenListIds.add(list.id);
    }
    // Newly created lists can reach the store before Google renders their sidebar entries.
    this.orderedLists.push(...remaining.values());
    this.visibleLists = this.orderedLists.filter(list => !this.hiddenListIds.has(list.id));
  }

  getTaskById(listId: string, taskId: string): TaskItem | undefined {
    return this.tasks.find((item) => item.listId === listId && item.id === taskId);
  }

  /** Follow only a current, visible relationship within the same Google list. */
  getParentTask(child: TaskItem): TaskItem | undefined {
    if (!child.parent || this.isPendingDelete(child)) return;
    if (this.getTaskById(child.listId, child.id)?.parent !== child.parent) return;
    return this.getTopLevelTask(child.listId, child.parent);
  }

  getTopLevelTask(listId: string, id: string): TaskItem | undefined {
    const task = this.getTaskById(listId, id);
    if (task && !task.parent && !this.isPendingDelete(task)) return task;
  }

  findTaskById(taskId: string): TaskItem | undefined {
    return this.tasks.find((item) => item.id === taskId);
  }

  replaceAll(lists: GoogleTaskList[], tasks: TaskItem[], complete = true): void {
    this.lists = lists;
    this.updateListLayout();
    this.tasks = tasks;
    if (complete) this.lastSyncedAt = Date.now();
    this.emit();
  }

  /** An insert without a previous sibling puts the new task first in its list. */
  insertTaskFirst(created: TaskItem): void {
    const next = this.tasks.filter(item => item.listId !== created.listId || item.id !== created.id);
    const first = next.findIndex(item => item.listId === created.listId);
    next.splice(first < 0 ? next.length : first, 0, created);
    this.tasks = next;
    this.emit();
  }

  upsertTask(updated: TaskItem): void {
    const idx = this.tasks.findIndex(
      (item) => item.listId === updated.listId && item.id === updated.id,
    );
    if (idx >= 0) {
      this.tasks = [...this.tasks.slice(0, idx), updated, ...this.tasks.slice(idx + 1)];
    } else {
      this.tasks = [...this.tasks, updated];
    }
    this.emit();
  }

  patchTaskLocal(listId: string, taskId: string, patch: Partial<TaskItem>): void {
    let changed = false;
    this.tasks = this.tasks.map((item) => {
      if (item.listId === listId && item.id === taskId) {
        changed = true;
        return { ...item, ...patch };
      }
      return item;
    });
    if (changed) {
      this.emit();
    }
  }

  isListHiddenBySidebar(listId: string): boolean {
    return this.hiddenListIds.has(listId);
  }

  addList(list: GoogleTaskList): void {
    if (this.lists.some((item) => item.id === list.id)) {
      return;
    }
    this.lists = [...this.lists, list];
    this.updateListLayout();
    this.emit();
  }

  /** Destructive actions must never resolve an ambiguous list by its display name. */
  findListByDomId(domId: string): GoogleTaskList | undefined {
    return findListByDomId(this.lists, domId);
  }

  updateList(list: GoogleTaskList): void {
    if (!this.lists.some(item => item.id === list.id)) return;
    this.lists = this.lists.map(item => item.id === list.id ? { ...item, ...list } : item);
    this.tasks = this.tasks.map(task => task.listId === list.id ? { ...task, listTitle: list.title } : task);
    this.updateListLayout();
    this.emit();
  }

  removeList(id: string): void {
    if (!this.lists.some(item => item.id === id)) return;
    this.lists = this.lists.filter(item => item.id !== id);
    this.tasks = this.tasks.filter(task => task.listId !== id);
    this.updateListLayout();
    this.emit();
  }

  moveTaskLocal(sourceListId: string, taskId: string, destinationList: GoogleTaskList): boolean {
    let changed = false;
    this.tasks = this.tasks.map((item) => {
      if (item.listId === sourceListId && (item.id === taskId || item.parent === taskId)) {
        changed = true;
        return {
          ...item,
          listId: destinationList.id,
          listTitle: destinationList.title,
        };
      }
      return item;
    });
    if (changed) {
      this.emit();
    }
    return changed;
  }

  commitMovedTask(
    sourceListId: string,
    previousTaskId: string,
    movedTask: TaskItem,
    optimistic = false,
  ): void {
    // A refresh can restore the source row or even read both lists on opposite
    // sides of the move. Prefer the family already loaded with its final IDs.
    if (sourceListId !== movedTask.listId && this.getTaskById(movedTask.listId, movedTask.id)) {
      this.tasks = this.tasks.filter(item => item.listId !== sourceListId ||
        (item.id !== previousTaskId && item.parent !== previousTaskId));
      this.upsertTask(movedTask);
      return;
    }

    // The destination may contain an unrelated task with the same old ID.
    const currentListId = optimistic && !this.getTaskById(sourceListId, previousTaskId)
      ? movedTask.listId : sourceListId;
    let updatedParent = false;
    this.tasks = this.tasks.map((item) => {
      if (item.listId === currentListId && item.id === previousTaskId) {
        updatedParent = true;
        return movedTask;
      }
      if (item.listId === currentListId && item.parent === previousTaskId) {
        return {
          ...item,
          listId: movedTask.listId,
          listTitle: movedTask.listTitle,
          parent: movedTask.id,
        };
      }
      return item;
    });
    if (!updatedParent) {
      this.tasks = [...this.tasks, movedTask];
    }
    this.emit();
  }

  removeTask(listId: string, taskId: string): void {
    const wasPending = this.pendingDeletes.delete(JSON.stringify([listId, taskId]));
    const next = this.tasks.filter(
      (item) => !(item.listId === listId && (item.id === taskId || item.parent === taskId)),
    );
    if (wasPending || next.length !== this.tasks.length) {
      this.tasks = next;
      this.emit();
    }
  }

  applyStarredStates(resolve: (task: TaskItem) => boolean | undefined): void {
    let changed = false;
    const next = this.tasks.map((item) => {
      const nextStarred = resolve(item);
      if (nextStarred !== undefined && item.starred !== nextStarred) {
        changed = true;
        return { ...item, starred: nextStarred };
      }
      return item;
    });
    if (changed) {
      this.tasks = next;
      this.emit();
    }
  }

  private emit(): void {
    this.displayTasks = undefined;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
