import { parseAttachmentNotes } from '../domain/AttachmentNotes';
import { TagParser } from '../domain/TagParser';
import type { GoogleTaskList, TaskItem, TaskSnapshot, TaskTreeNode } from '../shared/types';
import { collectCandidateDomIds } from './DomBridge';

export interface NativeRow {
  element: HTMLElement;
  id: string;
  parentId?: string;
  title: string;
  notes: string;
  tags: string[];
  completed: boolean;
  starred?: boolean;
  editing: boolean;
  hidden: boolean;
  /** The parent is visible only because the board includes hidden tags. */
  revealed?: boolean;
}

export interface NativeCard {
  row: NativeRow;
  children: NativeRow[];
  node: TaskTreeNode;
}

/**
 * Link mounted rows to the latest API snapshot. Native edits to text, status and
 * stars take precedence. The snapshot supplies dates and unmounted subtasks.
 */
export class NativeBoardTasks {
  private source?: TaskSnapshot;
  private readonly tasks = new Map<string, TaskItem>();
  private readonly children = new Map<string, TaskItem[]>();
  private readonly lists = new Map<string, GoogleTaskList>();
  private observedStars = new Map<string, boolean>();

  update(snapshot?: TaskSnapshot): void {
    if (snapshot?.tasks === this.source?.tasks && snapshot?.lists === this.source?.lists) return;
    this.source = snapshot;
    this.tasks.clear();
    this.children.clear();
    this.lists.clear();
    if (!snapshot) {
      this.observedStars.clear();
      return;
    }
    for (const list of snapshot.lists) {
      for (const id of collectCandidateDomIds(list.id)) this.lists.set(id, list);
    }
    for (const task of snapshot.tasks) {
      for (const id of collectCandidateDomIds(task.id, task.webViewLink)) this.tasks.set(id, task);
      if (!task.parent) continue;
      const key = `${task.listId}:${task.parent}`;
      const children = this.children.get(key) ?? [];
      children.push(task);
      this.children.set(key, children);
    }
  }

  list(id: string, title: string): GoogleTaskList {
    let match = this.lists.get(id);
    if (!match && title) {
      const candidates = this.source?.lists.filter(item => item.title === title);
      if (candidates?.length === 1) match = candidates[0];
    }
    return { id: match?.id ?? id, title: title || match?.title || id };
  }

  getTags(id: string): string[] | undefined {
    return this.tasks.get(id)?.tags;
  }

  getNotes(id: string): string | undefined {
    return this.tasks.get(id)?.notes;
  }

  /** Google can mount a list or update a star after a custom board is open.
   * An unchanged DOM value must not undo an optimistic click still being processed. */
  starChanges(columns: Iterable<NativeRow[]>): Map<string, boolean> {
    const current = new Map<string, boolean>();
    const changes = new Map<string, boolean>();
    for (const rows of columns) {
      for (const { id, parentId, starred } of rows) {
        if (parentId || starred === undefined) continue;
        const task = this.tasks.get(id);
        if (!task) continue;
        current.set(task.id, starred);
        if (task.starred !== starred && this.observedStars.get(task.id) !== starred) {
          changes.set(task.id, starred);
        }
      }
    }
    this.observedStars = current;
    return changes;
  }

  cards(rows: NativeRow[], list: GoogleTaskList): NativeCard[] {
    const cards: NativeCard[] = [];
    const parents = new Map<string, NativeCard>();
    for (const row of rows) {
      if (row.parentId) continue;
      const task = this.toTask(row, list);
      const subtasks = this.children.get(`${task.listId}:${task.id}`)?.slice() ?? [];
      const card: NativeCard = { row, children: [], node: { task, subtasks } };
      cards.push(card);
      parents.set(row.id, card);
      parents.set(task.id, card);
    }
    for (const child of rows) {
      if (!child.parentId) continue;
      const parent = parents.get(child.parentId);
      if (!parent) continue;
      parent.children.push(child);
      const task = this.toTask(child, list);
      const children = parent.node.subtasks;
      const index = children.findIndex(item => item.id === task.id);
      if (index < 0) children.push(task);
      else children[index] = task;
    }
    return cards;
  }

  private toTask(row: NativeRow, list: GoogleTaskList): TaskItem {
    const stored = this.tasks.get(row.id);
    const notes = row.notes || stored?.notes || '';
    return {
      ...stored,
      id: stored?.id ?? row.id,
      listId: list.id,
      listTitle: list.title,
      title: row.title || stored?.title || '',
      notes,
      displayNotes: row.parentId ? parseAttachmentNotes(notes).description : TagParser.stripDirectives(notes),
      tags: row.tags,
      position: stored?.position ?? '',
      status: row.completed ? 'completed' : 'needsAction',
      starred: row.starred ?? stored?.starred ?? false,
    };
  }
}
