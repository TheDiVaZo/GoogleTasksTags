import { parseAttachmentNotes } from './AttachmentNotes';

export interface ParsedTagsResult {
  tags: string[];
  displayNotes: string;
}

// Treat attachment lines and URL tails as opaque. An embedded ":tags:" must
// never redirect an add, rename or removal into a link.
const TAG_OR_LINK = /^:attachment:[^\r\n]*|:\/\/\S+|:tags:([^\r\n]*)/gm;
const VALID_TAG_PATTERN = /^[\p{L}\p{N}_-]+$/u;

function* directives(notes: string) {
  if (!notes.includes(':tags:')) return;
  for (const match of notes.matchAll(TAG_OR_LINK)) {
    if (match[1] !== undefined) yield match;
  }
}

export class TagParser {
  static directiveIndex(line: string): number {
    for (const match of directives(line)) return match.index!;
    return -1;
  }

  /**
   * Extracts deduplicated tags from `:tags:...` markers in a parent task description
   * and returns the cleaned description with tag directives removed.
   */
  static parse(notes: string | undefined): ParsedTagsResult {
    if (!notes) {
      return { tags: [], displayNotes: '' };
    }
    return { tags: this.extractTags(notes), displayNotes: this.stripDirectives(notes) };
  }

  static extractTags(notes: string | undefined): string[] {
    if (!notes) return [];
    const seen = new Set<string>();
    const tags: string[] = [];

    for (const match of directives(notes)) {
      const rawList = match[1] ?? '';
      const candidates = rawList.split(',');
      for (const candidate of candidates) {
        const cleaned = candidate.trim();
        if (cleaned.length > 0 && VALID_TAG_PATTERN.test(cleaned) && !seen.has(cleaned)) {
          seen.add(cleaned);
          tags.push(cleaned);
        }
      }
    }

    return tags;
  }

  /**
   * Removes `:tags:...` lines/segments from notes while preserving surrounding formatting.
   */
  static stripDirectives(notes: string): string {
    notes = parseAttachmentNotes(notes).description;
    if (!notes.includes(':tags:')) return notes;

    const lines = notes.split(/\r?\n/);
    const keptLines: string[] = [];

    for (const line of lines) {
      const index = this.directiveIndex(line);
      if (index < 0) {
        keptLines.push(line);
        continue;
      }

      const withoutDirective = line.slice(0, index).trimEnd();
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

    if (TagParser.extractTags(base).includes(tag)) {
      return base;
    }

    let lastMatch: RegExpExecArray | null = null;
    for (const match of directives(base)) lastMatch = match;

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
    return this.replaceTag(notes ?? '', rawTag.trim(), null);
  }

  /** Replace exact tokens, keeping the first occurrence when merging across directives. */
  static replaceTag(notes: string, from: string, to: string | null): string {
    if (!this.isValidTag(from) || from === to || (to !== null && !this.isValidTag(to))) {
      return notes;
    }
    if (!this.extractTags(notes).includes(from)) {
      return notes;
    }
    let seenTarget = false;
    const lines = notes.split(/(?<=\n)/);
    const kept: string[] = [];
    let removedFirst = false;
    let removedLast = false;
    for (const line of lines) {
      const updated = line.replace(TAG_OR_LINK, (original, raw: string | undefined) => {
        if (raw === undefined) return original;
        const tokens: string[] = [];
        let changed = false;
        for (const part of raw.split(',')) {
          const tag = part.trim();
          if (tag !== from && tag !== to) {
            tokens.push(part);
          } else if (to && !seenTarget) {
            tokens.push(part.replace(tag, to));
            seenTarget = true;
            changed ||= tag === from;
          } else {
            changed = true;
          }
        }
        if (!changed) return original;
        return tokens.some(token => token.trim()) ? ':tags:' + tokens.join(',') : '';
      });
      if (updated !== line && !updated.trim()) {
        removedFirst ||= kept.length === 0;
        removedLast = true;
        continue;
      }
      removedLast = false;
      kept.push(updated === line || updated.includes(':tags:')
        ? updated
        : updated.replace(/[ \t]+(?=\r?\n|$)/, ''));
    }
    let result = kept.join('');
    if (removedFirst) result = result.replace(/^(?:[ \t]*\r?\n)+/, '');
    if (removedLast) result = result.replace(/(?:\r?\n[ \t]*)+$/, '');
    return result;
  }
}
