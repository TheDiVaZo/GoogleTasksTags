import { logger, type Logger } from './Logger';
import type { LogLevel } from './LogTypes';
import { validLogId } from './LogSanitizer';

export const deleteStages = [
  'click', 'duplicate', 'refresh', 'refresh_failed', 'target_lost', 'unavailable',
  'flush', 'preflight', 'pending', 'cancelled', 'queued', 'delete', 'check_version',
  'changed', 'version_retry', 'transient_retry', 'http_error', 'network', 'timeout',
  'auth', 'conflict', 'failed', 'deleted', 'applied',
] as const;
export type DeleteStage = typeof deleteStages[number];
export interface DeleteTraceRef {
  id: string;
  source: 'native' | 'board' | 'editor';
}
export type DeleteEvent = (stage: DeleteStage, status?: number) => void;
export interface DeleteTrace extends DeleteTraceRef {
  event: (stage: DeleteStage) => void;
}

export function deletionEvent(
  sink: Pick<Logger, 'emit'>, trace: DeleteTraceRef, stage: DeleteStage, status?: number, subtask?: boolean,
): void {
  if (!validLogId(trace.id) || !deleteStages.includes(stage) || !['native', 'board', 'editor'].includes(trace.source)) return;
  const level: LogLevel = ['failed', 'refresh_failed', 'auth', 'network', 'timeout', 'http_error'].includes(stage)
    ? 'ERROR' : ['conflict', 'target_lost', 'unavailable', 'changed', 'transient_retry', 'version_retry'].includes(stage)
      ? 'WARN' : ['click', 'applied', 'deleted', 'cancelled'].includes(stage) ? 'INFO' : 'DEBUG';
  sink.emit(level, 'task.delete', stage, { status, subtask, source: trace.source }, trace.id);
}

/** One random correlation ID per click. Never reuse task IDs, session IDs or undo tokens. */
export function startDeleteTrace(source: DeleteTraceRef['source']): DeleteTrace | undefined {
  if (!logger.enabled) return;
  const trace = { source, id: crypto.randomUUID() };
  const sink = logger.capture();
  const event = (stage: DeleteStage) => deletionEvent(sink, trace, stage);
  event('click');
  return { ...trace, event };
}
