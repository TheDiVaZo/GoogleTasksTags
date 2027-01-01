import { sanitizeLogEntry } from '../shared/LogSanitizer';
import type { LogEntry } from '../shared/LogTypes';

export type LogSource = 'entries' | 'recording';
export type LogFormat = 'json' | 'txt';

export function cleanEntries(rows: readonly unknown[]): LogEntry[] {
  return rows.map(sanitizeLogEntry).filter((entry): entry is LogEntry => !!entry);
}

export function logStats(entries: readonly LogEntry[]) {
  let errors = 0, warnings = 0, slow = 0;
  for (const entry of entries) {
    if (entry.level === 'ERROR') errors++;
    if (entry.level === 'WARN') warnings++;
    if (entry.slow) slow++;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(entries)).byteLength;
  return { count: entries.length, errors, warnings, slow, bytes };
}

export function detailsText({ time, level, operation, stage, id, ...fields }: LogEntry): string {
  return Object.entries(fields).map(([key, value]) => `${key}=${value}`).join(' ');
}

/** Rebuild the payload on every download. Never export storage, session or
 * manifest objects, popup search text, or the background response itself. */
export function downloadLog(rows: readonly unknown[], source: LogSource, format: LogFormat): boolean {
  const entries = cleanEntries(rows);
  if (!entries.length) return false;
  const version = chrome.runtime.getManifest().version;
  const exportedAt = new Date().toISOString();
  const log = source === 'recording' ? 'recording' : 'log';
  const summary = logStats(entries);
  const json = format === 'json';
  const text = json ? JSON.stringify({ version, exportedAt, log, summary, entries }, null, 2) : [
    `TaskTags ${version} | ${log} | ${exportedAt}`,
    Object.entries(summary).map(([key, value]) => `${key}=${value}`).join(' '),
    '',
    ...entries.map(entry => [
      new Date(entry.time).toISOString(), entry.level, entry.operation, entry.stage, entry.id, detailsText(entry),
    ].join(' ').trimEnd()),
    '',
  ].join('\n');
  const url = URL.createObjectURL(new Blob([text], {
    type: json ? 'application/json' : 'text/plain;charset=utf-8',
  }));
  try {
    const link = document.createElement('a');
    link.download = `tasktags-${log}-${exportedAt.replace(/[:.]/g, '-')}.${format}`;
    link.href = url;
    link.click();
    return true;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
