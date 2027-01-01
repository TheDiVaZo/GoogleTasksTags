export const LOG_LEVELS = ['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'] as const;
export const LOG_LIMITS = [200, 500, 1000, 2000] as const;
export const LOG_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const RECORDING_MS = 15 * 60_000;
export const RECORDING_LIMIT = 2000;
export const LOG_SETTINGS_KEY = 'gtt_log_settings_v1';
export const LOG_RECORDING_UNTIL_KEY = 'gtt_log_recording_until_v1';
export const LOG_ENTRIES_KEY = 'gtt_logs_v1';

export type LogLevel = typeof LOG_LEVELS[number];
export interface LogSettings { enabled: boolean; level: LogLevel; limit: number }
export const DEFAULT_LOG_SETTINGS: LogSettings = { enabled: false, level: 'WARN', limit: 1000 };

export function sanitizeLogSettings(value: unknown): LogSettings {
  const data = value as Partial<LogSettings> | undefined;
  return {
    enabled: data?.enabled === true,
    level: LOG_LEVELS.find(level => level === data?.level) ?? DEFAULT_LOG_SETTINGS.level,
    limit: LOG_LIMITS.find(limit => limit === data?.limit) ?? DEFAULT_LOG_SETTINGS.limit,
  };
}

export const LOG_OPERATIONS = [
  'account.connect', 'account.switch', 'auth.check', 'auth.sign_in', 'settings.sync', 'settings.write',
  'board.load', 'board.render', 'board.switch', 'board.filter', 'board.sort', 'list.load', 'list.metadata',
  'api.request', 'editor.open', 'editor.save', 'editor.create', 'task.read', 'task.create', 'task.update',
  'task.move', 'task.delete', 'subtask.create', 'subtask.move', 'column.create', 'column.delete',
  'column.rename', 'column.confirm', 'tag.load', 'tag.change', 'tag.create', 'tag.color', 'tag.delete',
  'tag.move', 'tag.reset', 'attachment.authorize', 'attachment.upload', 'attachment.delete',
  'attachment.request', 'runtime.error', 'runtime.rejection', 'recording',
] as const;

export const LOG_STAGES = [
  'start', 'finish', 'failed', 'cancelled', 'click', 'cache_hit', 'cache_miss', 'refresh', 'loading',
  'ready', 'requested', 'changed', 'preflight', 'conflict', 'confirm', 'confirmed', 'applied', 'duplicate',
  'unavailable', 'pending', 'retry', 'invalid', 'render', 'saved', 'upload', 'metadata', 'input',
  'refresh_failed', 'target_lost', 'flush', 'queued', 'delete', 'check_version', 'version_retry',
  'transient_retry', 'http_error', 'network', 'timeout', 'auth', 'deleted', 'page', 'progress',
  'parse', 'reused', 'stale', 'skipped', 'unexpected', 'error',
] as const;
export const LOG_SOURCES = ['native', 'board', 'editor', 'popup', 'worker', 'content'] as const;
export const LOG_BOARDS = ['native', 'lists', 'tags', 'starred', 'search'] as const;
export const LOG_REASONS = ['initial', 'manual', 'tab', 'focus', 'native', 'sign_in', 'retry', 'forced', 'refresh'] as const;
export type LoadReason = typeof LOG_REASONS[number];
export type LogOperation = typeof LOG_OPERATIONS[number];
export type LogStage = typeof LOG_STAGES[number];

export interface LogFields {
  source?: typeof LOG_SOURCES[number];
  board?: typeof LOG_BOARDS[number];
  reason?: LoadReason;
  count?: number;
  tasks?: number;
  subtasks?: number;
  subtask?: boolean;
  columns?: number;
  lists?: number;
  pages?: number;
  requests?: number;
  status?: number;
  durationMs?: number;
  slow?: boolean;
  /** Position within this particular request, never a Google resource identifier. */
  listIndex?: number;
}

export interface LogEntry extends LogFields {
  time: number;
  id: string;
  level: LogLevel;
  operation: LogOperation;
  stage: LogStage;
}

export interface LogMode { settings: LogSettings; recordingUntil: number }
export interface LogState extends LogMode {
  entries: LogEntry[];
  recording: LogEntry[];
}
export interface DiagnosticsRequest {
  type: 'DIAGNOSTICS';
  action: 'read' | 'configure' | 'start' | 'stop' | 'clear' | 'clearRecording';
  settings?: LogSettings;
}
