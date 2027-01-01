import { LOG_LEVELS, type LogEntry, type LogFields, type LogLevel, type LogMode, type LogOperation, type LogStage } from './LogTypes';
import { sanitizeLogEntry, validLogId } from './LogSanitizer';
import { PerformanceTracker, SLOW_MS } from './PerformanceTracker';

export interface LogOperationTrace {
  readonly id?: string;
  step(stage: LogStage, fields?: LogFields): void;
  finish(fields?: LogFields): void;
  fail(fields?: LogFields): void;
  cancel(): void;
}

const idle: LogOperationTrace = { step() {}, finish() {}, fail() {}, cancel() {} };
type Sink = (entry: LogEntry) => void;

/** Each worker account owns a logger. A document rebind invalidates its outstanding traces. */
export class Logger {
  private sink?: Sink;
  private mode?: LogMode;
  private source?: LogFields['source'];
  private generation = 0;

  connect(sink: Sink, source: LogFields['source'], mode?: LogMode): () => void {
    const generation = ++this.generation;
    this.sink = sink;
    this.source = source;
    this.mode = mode;
    return () => {
      if (generation !== this.generation) return;
      this.generation++;
      this.sink = undefined;
      this.mode = undefined;
    };
  }

  setMode(mode: LogMode): void { this.mode = mode; }

  /** Async callbacks from the old document binding must not write to its successor. */
  capture(): Pick<Logger, 'emit'> {
    const generation = this.generation;
    return { emit: (...args) => {
      if (generation === this.generation) this.emit(...args);
    } };
  }

  get enabled(): boolean {
    return !!this.sink && (!this.mode || this.mode.settings.enabled || this.mode.recordingUntil > Date.now());
  }

  emit(level: LogLevel, operation: LogOperation, stage: LogStage, fields: LogFields = {}, id?: string): void {
    if (!this.enabled) return;
    try {
      const time = Date.now();
      const threshold = SLOW_MS[operation];
      const slow = threshold !== undefined && fields.durationMs !== undefined && fields.durationMs > threshold &&
        (stage === 'finish' || stage === 'failed');
      if (slow && level !== 'ERROR') level = 'WARN';
      if (this.mode && time >= this.mode.recordingUntil &&
          (!this.mode.settings.enabled || LOG_LEVELS.indexOf(level) > LOG_LEVELS.indexOf(this.mode.settings.level))) return;
      const entry = sanitizeLogEntry({
        source: this.source, ...fields, time, operation, stage, level, slow, id: validLogId(id) ? id : crypto.randomUUID(),
      });
      if (entry) this.sink?.(entry);
    } catch { /* Diagnostics must never interfere with a user operation. */ }
  }

  error(op: LogOperation, stage: LogStage, fields?: LogFields) { this.emit('ERROR', op, stage, fields); }
  warn(op: LogOperation, stage: LogStage, fields?: LogFields) { this.emit('WARN', op, stage, fields); }
  info(op: LogOperation, stage: LogStage, fields?: LogFields) { this.emit('INFO', op, stage, fields); }
  debug(op: LogOperation, stage: LogStage, fields?: LogFields) { this.emit('DEBUG', op, stage, fields); }
  trace(op: LogOperation, stage: LogStage, fields?: LogFields) { this.emit('TRACE', op, stage, fields); }

  startOperation(operation: LogOperation, fields: LogFields = {}, parentId?: string): LogOperationTrace {
    if (!this.enabled) return idle;
    const generation = this.generation;
    const id = validLogId(parentId) ? parentId : crypto.randomUUID();
    const timer = new PerformanceTracker();
    const detail = operation === 'api.request' || operation === 'list.load' || operation === 'board.render';
    let done = false;
    const write = (level: LogLevel, stage: LogStage, data?: LogFields) => {
      if (!done && generation === this.generation) {
        this.emit(level, operation, stage, { ...fields, durationMs: timer.elapsed(), ...data }, id);
      }
    };
    write(detail ? 'TRACE' : 'DEBUG', 'start');
    return {
      id,
      step: (stage, data) => write('DEBUG', stage, data),
      finish: data => { write(detail ? 'DEBUG' : 'INFO', 'finish', data); done = true; },
      fail: data => { write('ERROR', 'failed', data); done = true; },
      cancel: () => { write('INFO', 'cancelled'); done = true; },
    };
  }
}

export const logger = new Logger();

export function watchRuntimeErrors(target: EventTarget, current: () => Logger | undefined): () => void {
  const onError = (event: Event) => {
    const file = (event as ErrorEvent).filename;
    try {
      if (file && !file.startsWith(chrome.runtime.getURL(''))) return;
    } catch { return; } // The extension may have been reloaded while the page was open.
    current()?.error('runtime.error', 'unexpected');
  };
  const onRejection = () => current()?.error('runtime.rejection', 'unexpected');
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
