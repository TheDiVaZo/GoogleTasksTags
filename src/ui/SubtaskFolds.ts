import type { FilterGroup } from '../domain/BoardView';
import type { TaskItem } from '../shared/types';

type ShowSubtasks = (expanded: boolean) => void;

/** Per-board state. Copies of one parent in different tag columns share a choice.
 * A matching search temporarily opens the list without changing that choice. */
export class SubtaskFolds {
  private readonly collapsed = new Set<string>();
  private readonly collapsedMatches = new Set<string>();
  private readonly cards = new Map<string, ShowSubtasks[]>();
  private search = '';

  beginRender(query: string, filters: FilterGroup): void {
    this.cards.clear();
    const search = JSON.stringify([query.trim(), filters]);
    if (this.search !== search) this.collapsedMatches.clear();
    this.search = search;
  }

  bind(parent: TaskItem, matched: boolean, show: ShowSubtasks): ShowSubtasks {
    const key = JSON.stringify([parent.listId, parent.id]);
    const choices = matched ? this.collapsedMatches : this.collapsed;
    const copies = this.cards.get(key) ?? [];
    copies.push(show);
    this.cards.set(key, copies);
    show(!choices.has(key));
    return expanded => {
      if (expanded) choices.delete(key);
      else choices.add(key);
      for (const update of copies) update(expanded);
    };
  }
}
