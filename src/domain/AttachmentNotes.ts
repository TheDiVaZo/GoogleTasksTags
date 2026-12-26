export interface Attachment {
  url: string;
  name?: string;
}

const PREFIX = ':attachment:';
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Links may come from an untrusted task description. Never infer a protocol. */
export function normalizeAttachmentUrl(input: string): string | undefined {
  const text = input.trim();
  if (!/^https?:\/\/[^/\\]/i.test(text) || CONTROL.test(text) || /[\s\\]/.test(text)) return;
  try {
    const url = new URL(text);
    if (url.username || url.password) return;
    return url.href;
  } catch {
    return;
  }
}

/** A Drive URL identifies a candidate, never proof that the app owns the file. */
export function driveFileId(input: string): string | undefined {
  const href = normalizeAttachmentUrl(input);
  if (!href) return;
  const url = new URL(href);
  if (url.origin !== 'https://drive.google.com') return;
  const path = /^\/file\/d\/([\w-]+)(?:\/(?:view|preview|edit))?\/?$/.exec(url.pathname);
  if (path) return path[1];
  if (url.pathname !== '/open') return;
  const ids = url.searchParams.getAll('id');
  if (ids.length === 1 && /^[\w-]+$/.test(ids[0]!)) return ids[0];
}

// Each attachment occupies one line. Keep the URL usable in unmodified Tasks
// clients, encoding only the optional display name after a separating space.
export function attachmentLine(attachment: Attachment): string {
  const name = attachment.name?.trim();
  return PREFIX + attachment.url + (name ? ' ' + encodeURIComponent(name) : '');
}

function parseLine(line: string): Attachment | undefined {
  if (!line.startsWith(PREFIX)) return;
  const parts = line.slice(PREFIX.length).trimEnd().split(' ');
  if (parts.length > 2) return;
  const url = normalizeAttachmentUrl(parts[0]!);
  if (!url) return;
  if (!parts[1]) return { url };
  try {
    const name = decodeURIComponent(parts[1]);
    if (name.trim() && !CONTROL.test(name)) return { url, name };
  } catch {
    // Keep an invalid escape sequence in the user's text.
  }
}

export function parseAttachmentNotes(notes: string): { description: string; attachments: Attachment[] } {
  const attachments: Attachment[] = [];
  if (!notes.includes(PREFIX)) return { description: notes, attachments };
  const visible: string[] = [];
  const seen = new Set<string>();
  for (const line of notes.split(/\r?\n/)) {
    const link = parseLine(line);
    if (!link) visible.push(line);
    else if (!seen.has(link.url)) {
      seen.add(link.url);
      attachments.push(link);
    }
  }
  return { description: attachments.length ? visible.join('\n') : notes, attachments };
}
