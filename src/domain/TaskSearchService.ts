import type { SearchMatchResult, TaskItem, TaskTreeNode } from '../shared/types';

export interface HighlightRange {
  start: number;
  end: number;
}

export class TaskSearchService {
  /**
   * Case-insensitive substring search across task title, description, tags,
   * subtask titles, and subtask descriptions (including raw `:tags:...` text in subtasks).
   */
  search(nodes: readonly TaskTreeNode[], rawQuery: string): SearchMatchResult[] {
    const needle = rawQuery.trim().toLowerCase();
    if (needle.length === 0) {
      return nodes.map((node) => ({ node, matchedInSubtask: false }));
    }

    const results: SearchMatchResult[] = [];

    for (const node of nodes) {
      const matchedParent = this.matchesParent(node.task, needle);
      const matchedInSubtask = node.subtasks.some((subtask) => this.matchesSubtask(subtask, needle));

      if (matchedParent || matchedInSubtask) {
        results.push({ node, matchedInSubtask });
      }
    }

    return results;
  }

  /**
   * Computes non-overlapping case-insensitive match ranges for visual highlighting.
   */
  findMatchRanges(text: string, rawQuery: string): HighlightRange[] {
    const needle = rawQuery.trim().toLowerCase();
    if (needle.length === 0 || text.length === 0) {
      return [];
    }

    const haystack = text.toLowerCase();
    const ranges: HighlightRange[] = [];
    let offset = 0;

    while (offset < haystack.length) {
      const idx = haystack.indexOf(needle, offset);
      if (idx === -1) {
        break;
      }
      ranges.push({ start: idx, end: idx + needle.length });
      offset = idx + needle.length;
    }

    return ranges;
  }

  private matchesParent(task: TaskItem, needle: string): boolean {
    if (task.title.toLowerCase().includes(needle)) {
      return true;
    }
    if (task.displayNotes.toLowerCase().includes(needle)) {
      return true;
    }
    return task.tags.some((tag) => tag.toLowerCase().includes(needle));
  }

  private matchesSubtask(subtask: TaskItem, needle: string): boolean {
    if (subtask.title.toLowerCase().includes(needle)) {
      return true;
    }
    return subtask.notes.toLowerCase().includes(needle);
  }
}
