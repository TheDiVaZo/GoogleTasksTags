import { parseAttachmentNotes } from '../domain/AttachmentNotes';
import { planSubtaskMove } from '../domain/SubtaskOrder';
import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { TaskPatch } from '../shared/messages';
import { sameTaskForDeletion } from '../shared/taskDeletion';
import type { TaskItem, TaskTreeNode } from '../shared/types';
import { RepositoryError, type TaskRepository } from './TaskRepository';
import type { TaskStore } from './TaskStore';

const TAG_DELAY_MS = 350;

function key(task: TaskItem): string {
  return JSON.stringify([task.listId, task.id]);
}

function conflict(): RepositoryError {
  return new RepositoryError(t('editor.conflict'), 'CONFLICT');
}

// Star state comes from the page and can change independently of the API resource.
function sameVersion(a: TaskItem, b: TaskItem): boolean {
  return a.id === b.id && a.listId === b.listId && (!a.etag || !b.etag || a.etag === b.etag) &&
    (!a.updated || !b.updated || a.updated === b.updated) &&
    a.parent === b.parent && (!a.parent || a.position === b.position) &&
    a.title === b.title && a.notes === b.notes &&
    a.due === b.due && a.deadline === b.deadline && a.status === b.status;
}

function apply(task: TaskItem, patch: TaskPatch): TaskItem {
  const result = { ...task };
  if (patch.title !== undefined) result.title = patch.title;
  if (patch.due !== undefined) result.due = patch.due ?? undefined;
  if (patch.deadline !== undefined) result.deadline = patch.deadline ?? undefined;
  if (patch.status !== undefined) result.status = patch.status;
  if (patch.completed !== undefined) result.completed = patch.completed ?? undefined;
  if (patch.notes !== undefined) {
    result.notes = patch.notes;
    if (task.parent) result.displayNotes = parseAttachmentNotes(patch.notes).description;
    else Object.assign(result, TagParser.parse(patch.notes));
  }
  return result;
}

class Batch {
  readonly patch: TaskPatch = {};
  resolve!: (updated: TaskItem) => void;
  reject!: (reason: unknown) => void;
  readonly promise = new Promise<TaskItem>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });
}

interface Pending {
  confirmed: TaskItem;
  visible: TaskItem;
  sending?: Batch;
  queued?: Batch;
  timer?: ReturnType<typeof setTimeout>;
}

/** Each task has at most one PATCH in flight and one batch waiting for its ETag. */
export class TaskMutationService {
  private readonly pending = new Map<string, Pending>();
  private readonly siblingMoves = new Map<string, Promise<void>>();
  // A draft can be opened from an optimistic card before its server version arrives.
  private readonly acknowledged = new WeakMap<TaskItem, TaskItem>();

  constructor(
    private readonly repository: TaskRepository,
    private readonly store: TaskStore,
    private readonly onTagChange?: (previous: TaskItem) => void,
  ) {}

  hasPending(task: TaskItem): boolean {
    return this.pending.has(key(task));
  }

  /** A quick edit may have been acknowledged since the editor took its snapshot. */
  matchesVersion(original: TaskItem, current: TaskItem): boolean {
    return sameVersion(this.baseline(original), current);
  }

  /** Include our own quick edits, but never silently accept a replacement from a refresh. */
  deletionSource(clicked: TaskItem): TaskItem {
    const entry = this.pending.get(key(clicked));
    if (entry && sameVersion(clicked, entry.confirmed)) return entry.visible;
    return this.baseline(clicked);
  }

  /** An overlapping refresh may confirm the old version before the PATCH completes. */
  overlay(tasks: TaskItem[]): TaskItem[] {
    if (!this.pending.size) return tasks;
    return tasks.map(task => {
      const entry = this.pending.get(key(task));
      if (!entry || !sameVersion(task, entry.confirmed)) return task;
      if (task.starred !== entry.visible.starred || task.listTitle !== entry.visible.listTitle) {
        this.advance(entry, { ...entry.visible, starred: task.starred, listTitle: task.listTitle });
      }
      return entry.visible;
    });
  }

  updateTags(task: TaskItem, notes: string): Promise<TaskItem> {
    if (notes.length > 8192) return Promise.reject(new Error(t('editor.notesLimit')));
    return this.enqueue(task, { notes }, true);
  }

  /** Explicit Save and other direct actions send any pending tag changes immediately. */
  patch(task: TaskItem, patch: TaskPatch): Promise<TaskItem> {
    const moving = task.parent && this.pendingSubtaskMove(task);
    if (moving) return moving.then(() => this.patch(task, patch));
    return this.enqueue(this.baseline(task), patch, false);
  }

  private baseline(task: TaskItem): TaskItem {
    let current = task;
    while (this.acknowledged.has(current)) current = this.acknowledged.get(current)!;
    return current;
  }

  private advance(entry: Pending, next: TaskItem): void {
    this.acknowledged.set(entry.visible, next);
    entry.visible = next;
  }

  private enqueue(task: TaskItem, patch: TaskPatch, delay: boolean): Promise<TaskItem> {
    const id = key(task);
    const current = this.store.getTaskById(task.listId, task.id);
    const entry: Pending = this.pending.get(id) ?? { confirmed: task, visible: task };
    if (!current || !sameVersion(current, task) || !sameVersion(entry.visible, current)) {
      return Promise.reject(conflict());
    }

    const batch = entry.queued ??= new Batch();
    Object.assign(batch.patch, patch);
    entry.visible = apply(current, patch);
    this.pending.set(id, entry);
    this.store.upsertTask(entry.visible);
    clearTimeout(entry.timer);
    if (delay) entry.timer = setTimeout(() => this.flush(entry), TAG_DELAY_MS);
    else this.flush(entry);
    return batch.promise;
  }

  /** Dispatch without waiting for the timer when the tab is hidden or unloading. */
  flushAll(): void {
    for (const entry of this.pending.values()) this.flush(entry);
  }

  /** A tag can occur in any list, including lists currently hidden on the board. */
  async settle(): Promise<void> {
    const writes = Array.from(this.pending.values(), entry => (entry.queued ?? entry.sending)!.promise);
    this.flushAll();
    await Promise.all(writes);
  }

  /** Finish quick edits before a move or deletion changes IDs for the whole family. */
  async flushTree(task: TaskItem): Promise<void> {
    await this.waitForSubtaskMoves(task);
    await this.flushEdits(task);
  }

  private async flushEdits(task: TaskItem): Promise<void> {
    while (this.pending.size) {
      const writes: Promise<TaskItem>[] = [];
      for (const entry of this.pending.values()) {
        const row = entry.visible;
        if (row.listId !== task.listId || (row.id !== task.id && row.parent !== task.id)) continue;
        writes.push((entry.queued ?? entry.sending)!.promise);
        this.flush(entry);
      }
      if (!writes.length) return;
      await Promise.all(writes);
    }
  }

  /** Preflight each resource in a multi-step edit before applying the first change. */
  async verify(task: TaskItem, purpose: 'edit' | 'delete' = 'edit'): Promise<TaskItem> {
    task = this.baseline(task);
    const entry = this.pending.get(key(task));
    if (entry) {
      if (!sameVersion(task, entry.visible)) throw conflict();
      const batch = (entry.queued ?? entry.sending)!;
      this.flush(entry);
      task = await batch.promise;
    }
    const latest = await this.repository.getTask(task);
    if (purpose === 'delete') {
      if (!latest.etag || !sameTaskForDeletion(task, latest)) throw conflict();
      return latest;
    }
    if (!sameVersion(task, latest)) throw conflict();
    return !task.etag && latest.etag ? { ...task, etag: latest.etag } : task;
  }

  private pendingSubtaskMove(task: TaskItem): Promise<void> | undefined {
    return this.siblingMoves.get(JSON.stringify([task.listId, task.parent ?? task.id]));
  }

  async waitForSubtaskMoves(task: TaskItem): Promise<void> {
    let moving = this.pendingSubtaskMove(task);
    while (moving) {
      await moving;
      moving = this.pendingSubtaskMove(task);
    }
  }

  /** Queue only siblings of the same parent. A rapid second drop is relative to
   * the first preview, so cancel dependent moves if its write fails. */
  async reorderSubtask(node: TaskTreeNode, from: string, to: string): Promise<void> {
    if (from === to) return;
    const parent = node.task;
    const plan = planSubtaskMove(node, from, to);
    if (!plan) throw conflict();
    if (this.store.hasPendingDeleteInTree(parent)) throw new Error(t('task.delete.movePending'));
    const id = key(parent);
    const previous = this.siblingMoves.get(id) ?? Promise.resolve();
    const write = previous.then(async () => {
      await this.flushEdits(parent);
      let source = this.store.getTaskById(parent.listId, from);
      if (!source || source.parent !== parent.id) throw conflict();
      if (!source.etag) source = await this.verify(source);
      if (!source.etag || !this.store.getParentTask(source) || this.store.hasPendingDeleteInTree(parent) ||
          !this.store.hasSubtaskOrder(parent, plan.before)) throw conflict();
      await this.moveSubtask(source, plan.previousId);
      if (!this.store.hasSubtaskOrder(parent, plan.order)) throw conflict();
    });
    this.siblingMoves.set(id, write);
    this.store.previewSubtaskOrder(parent, plan.order);
    try {
      await write;
    } finally {
      if (this.siblingMoves.get(id) === write) {
        this.siblingMoves.delete(id);
        this.store.previewSubtaskOrder(parent, undefined);
      }
    }
  }

  /** Do not resurrect a row removed in another tab while Google was moving it. */
  async moveSubtask(task: TaskItem, previousId?: string): Promise<TaskItem> {
    const current = () => this.store.getTaskById(task.listId, task.id);
    const before = current();
    if (!before || !sameVersion(before, task) || this.hasPending(task)) throw conflict();
    const moved = await this.repository.moveSubtask(task, previousId);
    const latest = current();
    if (!latest || (!sameVersion(latest, task) && !sameVersion(latest, moved))) throw conflict();
    const confirmed = { ...moved, starred: latest.starred, listTitle: latest.listTitle };
    this.acknowledged.set(before, confirmed);
    this.store.upsertTask(confirmed);
    return confirmed;
  }

  private flush(entry: Pending): void {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.sending || !entry.queued) return;
    entry.sending = entry.queued;
    entry.queued = undefined;
    void this.send(entry, entry.sending);
  }

  private async send(entry: Pending, batch: Batch): Promise<void> {
    const base = entry.confirmed;
    const current = () => this.store.getTaskById(base.listId, base.id);
    try {
      const local = current();
      if (!local || !sameVersion(local, entry.visible)) throw conflict();
      let updated = base;
      const cancelled = Object.keys(batch.patch).every(field => {
        const name = field as keyof TaskPatch;
        return (batch.patch[name] ?? undefined) === base[name];
      });
      if (!cancelled) {
        const source = base.etag ? base : await this.repository.getTask(base);
        if (!source.etag || !sameVersion(source, base)) throw conflict();
        updated = await this.repository.patchTask(base.listId, base.listTitle, base.id, batch.patch, source.etag);
      }

      // Never recreate a removed task or overwrite a newer edit from another tab.
      const latest = current();
      if (!latest || (!sameVersion(latest, entry.visible) && !sameVersion(latest, updated))) throw conflict();
      updated = { ...updated, starred: latest.starred, listTitle: latest.listTitle };
      entry.confirmed = updated;
      entry.sending = undefined;
      // Advance the ETag, but keep any edits made while this request was in flight.
      if (!entry.queued) this.pending.delete(key(base));
      this.advance(entry, entry.queued ? apply(updated, entry.queued.patch) : updated);
      this.store.upsertTask(entry.visible);
      if (!base.parent && base.tags.join(',') !== updated.tags.join(',')) this.onTagChange?.(base);
      batch.resolve(updated);
      if (entry.queued && !entry.timer) this.flush(entry);
    } catch (error) {
      // A queued notes replacement was composed on top of the failed write.
      // Sending it with a new ETag could silently overwrite a concurrent edit.
      let rollback = base;
      const local = current();
      if (base.etag && error instanceof RepositoryError && error.code === 'CONFLICT' &&
          local && sameVersion(local, entry.visible)) {
        // Recover just this card so the next user action can use its current
        // version. Never replay the rejected notes over somebody else's edit.
        rollback = await this.repository.getTask(base).catch(() => base);
      }
      this.pending.delete(key(base));
      clearTimeout(entry.timer);
      const latest = current();
      if (latest && sameVersion(latest, entry.visible)) {
        this.store.upsertTask({ ...rollback, starred: latest.starred, listTitle: latest.listTitle });
        if (!base.parent && base.tags.join(',') !== rollback.tags.join(',')) this.onTagChange?.(base);
      }
      batch.reject(error);
      entry.queued?.reject(error);
    }
  }
}
