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
}
