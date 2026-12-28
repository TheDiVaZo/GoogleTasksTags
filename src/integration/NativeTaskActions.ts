import type { NativeTaskLookup } from '../data/TaskStore';
import type { TaskEditTarget, TaskItem } from '../shared/types';
import { nativeEditTarget } from './NativeTaskEditButton';

/** A refresh can resolve a DOM alias differently. Preserve the click snapshot
 * for the service's content check, even if a newer version is now cached. */
export function nativeDeleteTarget(source: TaskItem | undefined, current: TaskItem): TaskItem | undefined {
  if (!source) return current;
  if (source.id !== current.id || source.listId !== current.listId ||
      source.parent !== current.parent || source.status !== current.status) return;
  return source;
}

/** Protect the lookup before a click reaches TaskDeletionService or TaskEditor.
 * Only one editor can open, but distinct rows may wait for the same read. */
export class NativeTaskActions {
  private readonly pending = new Map<string, symbol>();
  private editor?: symbol;
  private refreshing?: Promise<boolean>;

  constructor(private readonly load: () => Promise<boolean>) {}

  begin(lookup: NativeTaskLookup, action: TaskEditTarget | 'delete') {
    const key = JSON.stringify([lookup.domListId, lookup.domTaskId]);
    if (this.pending.has(key) || (action !== 'delete' && this.editor)) return;
    const token = Symbol();
    this.pending.set(key, token);
    if (action !== 'delete') this.editor = token;
    const active = () => this.pending.get(key) === token;
    return {
      active,
      matches: (trigger: HTMLButtonElement) => {
        const row = nativeEditTarget(trigger);
        return row?.domTaskId === lookup.domTaskId && row.domListId === lookup.domListId;
      },
      finish: () => {
        if (active()) this.pending.delete(key);
        if (this.editor === token) this.editor = undefined;
      },
    };
  }

  refresh(): Promise<boolean> {
    // Include the optional sign-in and retry in the shared operation.
    return this.refreshing ??= this.load().finally(() => { this.refreshing = undefined; });
  }

  cancel(): void {
    this.pending.clear();
    this.editor = undefined;
  }
}
