export interface ParsedTagsResult {
  tags: string[];
  displayNotes: string;
}

const TAG_DIRECTIVE_PATTERN = /:tags:([^\r\n]*)/g;
const VALID_TAG_PATTERN = /^[\p{L}\p{N}_-]+$/u;

export class TagParser {
  /**
   * Extracts deduplicated tags from `:tags:...` markers in a parent task description
   * and returns the cleaned description with tag directives removed.
   */
  static parse(notes: string | undefined): ParsedTagsResult {
    if (!notes) {
      return { tags: [], displayNotes: '' };
    }

    const seen = new Set<string>();
    const tags: string[] = [];

    TAG_DIRECTIVE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = TAG_DIRECTIVE_PATTERN.exec(notes);
    while (match !== null) {
      const rawList = match[1] ?? '';
      const candidates = rawList.split(',');
      for (const candidate of candidates) {
        const cleaned = candidate.trim();
        if (cleaned.length > 0 && VALID_TAG_PATTERN.test(cleaned) && !seen.has(cleaned)) {
          seen.add(cleaned);
          tags.push(cleaned);
        }
      }
      match = TAG_DIRECTIVE_PATTERN.exec(notes);
    }

    const displayNotes = TagParser.stripDirectives(notes);
    return { tags, displayNotes };
  }

  /**
   * Removes `:tags:...` lines/segments from notes while preserving surrounding formatting.
   */
  static stripDirectives(notes: string): string {
    TAG_DIRECTIVE_PATTERN.lastIndex = 0;
    if (!TAG_DIRECTIVE_PATTERN.test(notes)) {
      return notes;
    }

    const lines = notes.split(/\r?\n/);
    const keptLines: string[] = [];

    for (const line of lines) {
      TAG_DIRECTIVE_PATTERN.lastIndex = 0;
      if (!TAG_DIRECTIVE_PATTERN.test(line)) {
        keptLines.push(line);
        continue;
      }

      TAG_DIRECTIVE_PATTERN.lastIndex = 0;
      const withoutDirective = line.replace(TAG_DIRECTIVE_PATTERN, '').trimEnd();
      if (withoutDirective.trim().length > 0) {
        keptLines.push(withoutDirective);
      }
    }

    // Collapse runs of more than 2 blank lines and trim outer empty lines
    return keptLines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  static isValidTag(rawTag: string): boolean {
    return VALID_TAG_PATTERN.test(rawTag.trim());
  }

  /**
   * Adds a valid tag into the task description's `:tags:...` directive without
   * altering surrounding notes or duplicating existing tags.
   */
  static addTag(notes: string | undefined, rawTag: string): string {
    const tag = rawTag.trim();
    const base = notes ?? '';
    if (!tag || !VALID_TAG_PATTERN.test(tag)) {
      return base;
    }

    const parsed = TagParser.parse(base);
    if (parsed.tags.includes(tag)) {
      return base;
    }

    TAG_DIRECTIVE_PATTERN.lastIndex = 0;
    let lastMatch: RegExpExecArray | null = null;
    let match: RegExpExecArray | null = TAG_DIRECTIVE_PATTERN.exec(base);
    while (match !== null) {
      lastMatch = match;
      match = TAG_DIRECTIVE_PATTERN.exec(base);
    }

    if (lastMatch !== null && lastMatch.index !== undefined) {
      const start = lastMatch.index;
      const end = start + lastMatch[0].length;
      const existingTags = (lastMatch[1] ?? '')
        .split(',')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
      const updatedDirective = `:tags:${[...existingTags, tag].join(',')}`;
      return base.slice(0, start) + updatedDirective + base.slice(end);
    }

    if (base.trim().length === 0) {
      return `:tags:${tag}`;
    }

    return `${base.trimEnd()}\n:tags:${tag}`;
  }

  /**
   * Removes a tag from all `:tags:...` directives in the task description,
   * dropping any directive/line that becomes empty while preserving surrounding notes.
   */
  static removeTag(notes: string | undefined, rawTag: string): string {
    const tag = rawTag.trim();
    const base = notes ?? '';
    if (!tag || !base) {
      return base;
    }

    TAG_DIRECTIVE_PATTERN.lastIndex = 0;
    if (!TAG_DIRECTIVE_PATTERN.test(base)) {
      return base;
    }

    const lines = base.split(/\r?\n/);
    const resultLines: string[] = [];
    let removedAnyLine = false;

    for (const line of lines) {
      TAG_DIRECTIVE_PATTERN.lastIndex = 0;
      if (!TAG_DIRECTIVE_PATTERN.test(line)) {
        resultLines.push(line);
        continue;
      }

      TAG_DIRECTIVE_PATTERN.lastIndex = 0;
      let lineModified = false;
      const updatedLine = line.replace(TAG_DIRECTIVE_PATTERN, (fullMatch, rawList: string) => {
        const parts = (rawList ?? '')
          .split(',')
          .map((segment) => segment.trim())
          .filter((segment) => segment.length > 0);
        const filtered = parts.filter((item) => item !== tag);
        if (filtered.length === parts.length) {
          return fullMatch;
        }
        lineModified = true;
        return filtered.length > 0 ? `:tags:${filtered.join(',')}` : '';
      });

      if (!lineModified) {
        resultLines.push(line);
        continue;
      }

      const trimmedEnd = updatedLine.trimEnd();
      if (trimmedEnd.trim().length === 0) {
        removedAnyLine = true;
        continue;
      }
      resultLines.push(trimmedEnd);
    }

    if (removedAnyLine) {
      while (resultLines.length > 0 && resultLines[0]?.trim() === '') {
        resultLines.shift();
      }
      while (resultLines.length > 0 && resultLines[resultLines.length - 1]?.trim() === '') {
        resultLines.pop();
      }
    }

    return resultLines.join('\n').replace(/\n{3,}/g, '\n\n');
  }
}
