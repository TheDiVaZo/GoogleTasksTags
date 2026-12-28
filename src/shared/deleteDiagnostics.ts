import { accountSender } from './account';

declare const __DELETE_DIAGNOSTICS__: boolean;
export const DELETE_DIAGNOSTICS = typeof __DELETE_DIAGNOSTICS__ !== 'undefined' && __DELETE_DIAGNOSTICS__;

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
export interface DeleteLogEntry extends DeleteTraceRef {
  time: number;
  stage: DeleteStage;
  status?: number;
  subtask?: boolean;
}
export type DeleteEvent = (stage: DeleteStage, status?: number) => void;
export interface DeleteTrace extends DeleteTraceRef {
  event: (stage: DeleteStage) => void;
}

/** One random correlation ID per click. Never reuse task IDs, session IDs or undo tokens. */
export function startDeleteTrace(source: DeleteTraceRef['source']): DeleteTrace | undefined {
  if (!DELETE_DIAGNOSTICS) return;
  const send = accountSender();
  const trace = { source, id: crypto.randomUUID() };
  const event = (stage: DeleteStage) => {
    void send({ type: 'DELETE_LOG_EVENT', trace, stage }).catch(() => {});
  };
  event('click');
  return { ...trace, event };
}
