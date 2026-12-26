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
  compile(rawQuery: string): (node: TaskTreeNode) => SearchMatchResult | null {
    const needle = rawQuery.trim().toLowerCase();
    if (needle.length === 0) {
      return node => ({ node, matchedInSubtask: false });
    }

    return node => {
      const matchedParent = this.matchesParent(node.task, needle);
      const matchedInSubtask = node.subtasks.some((subtask) => this.matchesSubtask(subtask, needle));
      return matchedParent || matchedInSubtask ? { node, matchedInSubtask } : null;
    };
  }

  search(nodes: readonly TaskTreeNode[], rawQuery: string): SearchMatchResult[] {
    const match = this.compile(rawQuery);
    const results: SearchMatchResult[] = [];
    for (const node of nodes) {
      const result = match(node);
      if (result) results.push(result);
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
    // A lowercase expansion (e.g. İ → i + combining dot) shifts subsequent DOM Range offsets.
    const offsets: number[] = [];
    if (haystack.length !== text.length) {
      let source = 0;
      for (const letter of text) {
        const length = letter.toLowerCase().length;
        for (let i = 0; i < length; i++) offsets.push(source);
        source += letter.length;
      }
    }
    const ranges: HighlightRange[] = [];
    let offset = 0;

    while (offset < haystack.length) {
      const idx = haystack.indexOf(needle, offset);
      if (idx === -1) {
        break;
      }
      offset = idx + needle.length;
      if (offsets.length) {
        const start = offsets[idx]!;
        const last = offsets[offset - 1]!;
        const end = last + (text.codePointAt(last)! > 0xffff ? 2 : 1);
        ranges.push({ start, end });
      } else {
        ranges.push({ start: idx, end: offset });
      }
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
    return subtask.displayNotes.toLowerCase().includes(needle);
  }
}
