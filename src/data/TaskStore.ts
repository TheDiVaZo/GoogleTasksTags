import { buildTaskTree } from '../domain/TaskTreeBuilder';
import { TagParser } from '../domain/TagParser';
import type { TagChangeEvent } from '../shared/messages';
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
    const normalized = normalizeBase64(value);
    if (!/^[A-Za-z0-9+/]+$/.test(normalized)) {
      return null;
    }
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return atob(padded);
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

function matchesDomTaskId(task: TaskItem, domTaskId: string): boolean {
  if (!domTaskId) {
    return false;
  }
  if (matchesDomId(task.id, domTaskId)) {
    return true;
  }
  if (task.webViewLink) {
    const cleanUrl = task.webViewLink.split('?')[0]?.split('#')[0] ?? '';
    if (cleanUrl.endsWith(`/${domTaskId}`)) {
      return true;
    }
  }
  return false;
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
  private sidebarListVisibility: SidebarListVisibilityEntry[] | null = null;
  private hiddenTags = new Set<string>();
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

  setSidebarListVisibility(entries: SidebarListVisibilityEntry[] | null): void {
    const normalized = entries && entries.length > 0 ? entries : null;
    if (areVisibilityEntriesEqual(this.sidebarListVisibility, normalized)) {
      return;
    }
    this.sidebarListVisibility = normalized;
    this.emit();
  }

  getHiddenTags(): ReadonlySet<string> {
    return this.hiddenTags;
  }

  applyTagChange(event: TagChangeEvent): TaskItem[] {
    const { from, to, changed, merged, complete } = event;
    const previous: TaskItem[] = [];
    const ids = new Set(changed.map(({ listId, taskId }) => JSON.stringify([listId, taskId])));
    this.tasks = this.tasks.map(task => {
      if (task.parent || !ids.has(JSON.stringify([task.listId, task.id]))) return task;
      previous.push(task);
      const notes = TagParser.replaceTag(task.notes, from, to);
      return { ...task, notes, ...TagParser.parse(notes) };
    });
    if (complete) {
      this.hiddenTags = new Set(changeHiddenTags(this.hiddenTags, from, to, merged));
    }
    this.emit();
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
   * Tags that exist only on completed parent tasks are still included with count 0.
   */
  getAllTagCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const task of this.tasks) {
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
    const task = this.tasks.find((item) => !item.parent && matchesDomTaskId(item, taskId));
    return task ? task.tags : null;
  }

  /**
   * Resolves a native DOM task card to its TaskStore item across Google Tasks' ID encoding
   * differences (DOM `data-task-id` uses raw 16-char IDs while Tasks REST API v1 uses base64 IDs).
   */
  findNativeTask(lookup: NativeTaskLookup): TaskItem | undefined {
    const parentTasks = this.tasks.filter((item) => !item.parent);

    // Pass 1 & 2: exact ID, base64/base64url decode equivalence, or webViewLink suffix
    if (lookup.domTaskId) {
      const byId = parentTasks.find((item) => matchesDomTaskId(item, lookup.domTaskId));
      if (byId) {
        return byId;
      }
    }

    const normalizedTitle = (lookup.title ?? '').trim();
    if (!normalizedTitle) {
      return undefined;
    }

    const normalizedListTitle = (lookup.listTitle ?? '').trim();
    const domListId = (lookup.domListId ?? '').trim();
    const normalizedNotes = (lookup.rawNotes ?? '').trim();

    const matchesList = (item: TaskItem): boolean => {
      if (domListId && domListId !== '~default' && matchesDomId(item.listId, domListId)) {
        return true;
      }
      if (normalizedListTitle && item.listTitle.trim() === normalizedListTitle) {
        return true;
      }
      return false;
    };

    const titleMatches = parentTasks.filter((item) => item.title.trim() === normalizedTitle);
    if (titleMatches.length === 0) {
      return undefined;
    }

    const scopedMatches =
      domListId || normalizedListTitle ? titleMatches.filter(matchesList) : titleMatches;
    const pool = scopedMatches.length > 0 ? scopedMatches : titleMatches;

    // Pass 3: match exact notes within list-scoped title matches
    if (normalizedNotes) {
      const exactNotesMatch = pool.find((item) => item.notes.trim() === normalizedNotes);
      if (exactNotesMatch) {
        return exactNotesMatch;
      }
    } else {
      const emptyNotesMatch = pool.find((item) => item.notes.trim() === '');
      if (emptyNotesMatch) {
        return emptyNotesMatch;
      }
    }

    // Pass 4: unambiguous title match in list (or globally)
    if (pool.length === 1) {
      return pool[0];
    }

    return pool[0];
  }

  getTaskTree(): TaskTreeNode[] {
    const hiddenListIds = this.getHiddenListIds();
    const hasHiddenLists = hiddenListIds.size > 0;
    const hasHiddenTags = this.hiddenTags.size > 0;

    if (!hasHiddenLists && !hasHiddenTags) {
      return buildTaskTree(this.tasks);
    }

    const filtered = this.tasks.filter((task) => {
      if (hasHiddenLists && hiddenListIds.has(task.listId)) {
        return false;
      }
      if (hasHiddenTags && !task.parent && task.tags.some((tag) => this.hiddenTags.has(tag))) {
        return false;
      }
      return true;
    });

    return buildTaskTree(filtered);
  }

  private getHiddenListIds(): Set<string> {
    const hidden = new Set<string>();
    const entries = this.sidebarListVisibility;
    if (!entries || entries.length === 0 || this.lists.length === 0) {
      return hidden;
    }

    const matchedEntryIndices = new Set<number>();
    const resolvedVisibility = new Map<string, boolean>();

    // Pass 1: exact DOM list ID === API list ID
    for (const list of this.lists) {
      const idx = entries.findIndex(
        (entry, i) => !matchedEntryIndices.has(i) && entry.domListId === list.id,
      );
      if (idx >= 0) {
        matchedEntryIndices.add(idx);
        const matched = entries[idx];
        if (matched) {
          resolvedVisibility.set(list.id, matched.visible);
        }
      }
    }

    // Pass 2: exact trimmed title match (covers `~default` and any DOM/API ID encoding mismatch)
    for (const list of this.lists) {
      if (resolvedVisibility.has(list.id)) {
        continue;
      }
      const normalizedTitle = list.title.trim();
      const idx = entries.findIndex(
        (entry, i) => !matchedEntryIndices.has(i) && entry.title.trim() === normalizedTitle,
      );
      if (idx >= 0) {
        matchedEntryIndices.add(idx);
        const matched = entries[idx];
        if (matched) {
          resolvedVisibility.set(list.id, matched.visible);
        }
      }
    }

    // Pass 3: fallback for `~default` DOM entry → first unmatched list (API returns @default first)
    const defaultEntryIdx = entries.findIndex(
      (entry, i) => !matchedEntryIndices.has(i) && entry.domListId === '~default',
    );
    if (defaultEntryIdx >= 0) {
      const firstUnmatchedList = this.lists.find((list) => !resolvedVisibility.has(list.id));
      const defaultEntry = entries[defaultEntryIdx];
      if (firstUnmatchedList && defaultEntry) {
        matchedEntryIndices.add(defaultEntryIdx);
        resolvedVisibility.set(firstUnmatchedList.id, defaultEntry.visible);
      }
    }

    for (const [listId, visible] of resolvedVisibility) {
      if (!visible) {
        hidden.add(listId);
      }
    }

    return hidden;
  }

  getTaskById(listId: string, taskId: string): TaskItem | undefined {
    return this.tasks.find((item) => item.listId === listId && item.id === taskId);
  }

  findTaskById(taskId: string): TaskItem | undefined {
    return this.tasks.find((item) => item.id === taskId);
  }

  replaceAll(lists: GoogleTaskList[], tasks: TaskItem[]): void {
    this.lists = lists;
    this.tasks = tasks;
    this.lastSyncedAt = Date.now();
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
    return this.getHiddenListIds().has(listId);
  }

  addList(list: GoogleTaskList): void {
    if (this.lists.some((item) => item.id === list.id)) {
      return;
    }
    this.lists = [...this.lists, list];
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
    currentListId: string,
    previousTaskId: string,
    movedTask: TaskItem,
  ): void {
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
    const next = this.tasks.filter(
      (item) => !(item.listId === listId && (item.id === taskId || item.parent === taskId)),
    );
    if (next.length !== this.tasks.length) {
      this.tasks = next;
      this.emit();
    }
  }

  applyStarredStates(starredIds: ReadonlySet<string>): void {
    let changed = false;
    this.tasks = this.tasks.map((item) => {
      let nextStarred = starredIds.has(item.id);
      if (!nextStarred && starredIds.size > 0) {
        for (const starredId of starredIds) {
          if (matchesDomTaskId(item, starredId)) {
            nextStarred = true;
            break;
          }
        }
      }
      if (item.starred !== nextStarred) {
        changed = true;
        return { ...item, starred: nextStarred };
      }
      return item;
    });
    if (changed) {
      this.emit();
    }
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }
}
