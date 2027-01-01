import { LOG_BOARDS, LOG_LEVELS, LOG_OPERATIONS, LOG_REASONS, LOG_SOURCES, LOG_STAGES, type LogEntry } from './LogTypes';

export function validLogId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
}

/** Rebuild from primitive allowlists at the producer, storage and export boundaries.
 * Never stringify a request, error, URL, stack, DOM node or API response. */
export function sanitizeLogEntry(value: unknown): LogEntry | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as LogEntry;
  const { id, time, level, operation, stage } = row;
  if (!validLogId(id) || !Number.isSafeInteger(time) || time < 0 || time > 8.64e15 ||
      !LOG_LEVELS.includes(level) || !LOG_OPERATIONS.includes(operation) || !LOG_STAGES.includes(stage)) return;
  const clean: LogEntry = { time, id, level, operation, stage };
  if (row.source && LOG_SOURCES.includes(row.source)) clean.source = row.source;
  if (row.board && LOG_BOARDS.includes(row.board)) clean.board = row.board;
  if (row.reason && LOG_REASONS.includes(row.reason)) clean.reason = row.reason;
  if (typeof row.subtask === 'boolean') clean.subtask = row.subtask;
  if (row.slow === true) clean.slow = true;
  if (row.status !== undefined && Number.isInteger(row.status) && row.status >= 100 && row.status <= 599) {
    clean.status = row.status;
  }
  for (const key of ['count', 'tasks', 'subtasks', 'columns', 'lists', 'pages', 'requests', 'listIndex'] as const) {
    const n = row[key];
    if (n !== undefined && Number.isInteger(n) && n >= 0 && n <= 1_000_000) clean[key] = n;
  }
  const ms = row.durationMs;
  if (ms !== undefined && Number.isFinite(ms) && ms >= 0 && ms <= 86_400_000) clean.durationMs = Math.round(ms);
  return clean;
}
