import { buildTaskTree } from '../domain/TaskTreeBuilder';
import type { GoogleTaskList, TaskItem, TaskSnapshot, TaskTreeNode } from '../shared/types';

export type StoreListener = (snapshot: TaskSnapshot) => void;

/**
 * In-memory reactive state store for Google Tasks.
 * Does NOT persist anything to localStorage, IndexedDB, or chrome.storage.
 * Guarantees that multi-column task representations stay strictly synchronized.
 */
export class TaskStore {
  private lists: GoogleTaskList[] = [];
  private tasks: TaskItem[] = [];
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

  getTaskTree(): TaskTreeNode[] {
    return buildTaskTree(this.tasks);
  }

  getTaskById(listId: string, taskId: string): TaskItem | undefined {
    return this.tasks.find((item) => item.listId === listId && item.id === taskId);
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
      const nextStarred = starredIds.has(item.id);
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
