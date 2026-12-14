import { TagParser } from '../domain/TagParser';
import type { AllTasksPayload } from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';

export interface TagTarget {
  key: string;
  listId: string;
  task: GoogleTaskRaw;
}

// A task ID is scoped to a list. Keep the same encoding for confirmation digests.
function keyOf(listId: string, taskId: string): string {
  return JSON.stringify([listId, taskId]);
}

/** Full catalog membership in worker memory. Neither map holds task descriptions. */
export class TagIndex {
  private readonly byTag = new Map<string, Set<string>>();
  private readonly byTask = new Map<string, string[]>();
  readonly scannedAt = Date.now();

  /** Only the current operation needs the raw rows to build conditional PATCHes. */
  static scan(data: AllTasksPayload) {
    const index = new TagIndex();
    // Keep this snapshot independent from live membership edits. Another tab
    // can add a tagged task between the scan and the confirmation check.
    const targets = new Map<string, TagTarget[]>();
    for (const [listId, tasks] of Object.entries(data.tasksByList)) {
      for (const task of tasks) {
        const tags = index.upsert(listId, task);
        if (!tags.length) continue;
        const target = { key: keyOf(listId, task.id), listId, task };
        for (const tag of tags) {
          const rows = targets.get(tag) ?? [];
          rows.push(target);
          targets.set(tag, rows);
        }
      }
    }
    return { index, targets };
  }

  names(): Iterable<string> {
    return this.byTag.keys();
  }

  has(tag: string): boolean {
    return this.byTag.has(tag);
  }

  keysFor(tag: string): string[] {
    return Array.from(this.byTag.get(tag) ?? []);
  }

  upsert(listId: string, task: GoogleTaskRaw): string[] {
    const tags = task.parent || task.deleted ? [] : TagParser.extractTags(task.notes);
    const key = keyOf(listId, task.id);
    this.drop(key);
    if (tags.length) this.byTask.set(key, tags);
    for (const tag of tags) {
      const members = this.byTag.get(tag) ?? new Set<string>();
      members.add(key);
      this.byTag.set(tag, members);
    }
    return tags;
  }

  remove(listId: string, taskId: string): void {
    this.drop(keyOf(listId, taskId));
  }

  private drop(key: string): void {
    const tags = this.byTask.get(key);
    if (!tags) return;
    for (const tag of tags) {
      const members = this.byTag.get(tag)!;
      members.delete(key);
      if (!members.size) this.byTag.delete(tag);
    }
    this.byTask.delete(key);
  }
}
