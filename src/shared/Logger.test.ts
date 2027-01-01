import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger, logger, watchRuntimeErrors } from './Logger';
import { DEFAULT_LOG_SETTINGS, LOG_LEVELS, type LogEntry, type LogLevel } from './LogTypes';
import { sanitizeLogEntry } from './LogSanitizer';
import { SLOW_MS } from './PerformanceTracker';
import { deletionEvent, startDeleteTrace } from './deleteDiagnostics';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mode(level: LogLevel, enabled = true, recordingUntil = 0) {
  return { settings: { ...DEFAULT_LOG_SETTINGS, enabled, level }, recordingUntil };
}

describe('diagnostic event producer', () => {
  it.each(LOG_LEVELS)('records %s and higher, with independent temporary trace and expiry', level => {
    const sink = vi.fn();
    const log = new Logger();
    const stop = log.connect(sink, 'content', mode(level));
    for (const severity of LOG_LEVELS) log.emit(severity, 'task.move', 'requested');
    expect(sink.mock.calls.map(([row]) => row.level)).toEqual(LOG_LEVELS.slice(0, LOG_LEVELS.indexOf(level) + 1));
    sink.mockClear();
    log.setMode(mode(level, false, Date.now() + 1000));
    log.trace('task.move', 'requested');
    log.setMode(mode(level, false, Date.now() - 1));
    log.error('task.move', 'failed');
    stop();
    log.error('task.move', 'failed');
    expect(sink).toHaveBeenCalledOnce();
  });

  it.each(Object.entries(SLOW_MS))('measures %s up to its threshold without exposing raw arguments', (operation, ms) => {
    const entries: LogEntry[] = [];
    const log = new Logger();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    log.connect(event => entries.push(event), 'content', mode('WARN'));
    const op = operation as keyof typeof SLOW_MS;
    const slow = log.startOperation(op);
    const normal = log.startOperation(op);
    clock.mockReturnValue(ms);
    normal.finish();
    expect(entries).toEqual([]);
    clock.mockReturnValue(ms + 1);
    slow.finish({ tasks: 22 });
    slow.fail();
    slow.cancel();
    expect(entries).toEqual([expect.objectContaining({
      id: slow.id, level: 'WARN', durationMs: ms + 1, slow: true, stage: 'finish', tasks: 22,
    })]);
  });

  it('correlates stages, never reuses a trace with a new owner and tolerates a broken sink', () => {
    const first = vi.fn();
    const second = vi.fn();
    const log = new Logger();
    const stop = log.connect(first, 'content');
    const op = log.startOperation('editor.open');
    op.step('cache_hit');
    log.connect(second, 'popup');
    stop();
    op.finish();
    expect(first.mock.calls.map(([entry]) => entry.id)).toEqual([op.id, op.id]);
    expect(second).not.toHaveBeenCalled();
    log.info('editor.open', 'click');
    expect(second.mock.calls[0]![0].id).not.toBe(op.id);
    log.connect(() => { throw new Error('Storage unavailable'); }, 'content');
    expect(() => log.startOperation('task.update').finish()).not.toThrow();
  });

  it('whitelists values without evaluating or serializing arbitrary nested objects', () => {
    const valid = { time: Date.now(), level: 'INFO', operation: 'editor.open', stage: 'start', id: crypto.randomUUID() };
    const poisoned = { ...valid, title: 'Private', email: 'mail', accountId: 'owner', taskId: 'task', reason: 'sensitive',
      requests: -100, source: 'someone', board: 'user board', status: '200', tasks: 1e17, durationMs: Infinity,
      extra: { toJSON() { throw new Error('Never serialize'); } } };
    expect(sanitizeLogEntry(poisoned)).toEqual(valid);
    for (const field of ['operation', 'stage', 'time', 'level', 'id']) {
      expect(sanitizeLogEntry({ ...valid, [field]: 'private' })).toBeUndefined();
    }
  });

  it('retains the original deletion stages with an anonymous ID shared by page and worker', () => {
    expect(startDeleteTrace('native')).toBeUndefined();
    const entries: LogEntry[] = [];
    const stop = logger.connect(entry => entries.push(entry), 'content');
    try {
      const trace = startDeleteTrace('native')!;
      trace.event('preflight');
      deletionEvent(logger, trace, 'http_error', 412, true);
      trace.event('applied');
      expect(entries.map(entry => entry.stage)).toEqual(['click', 'preflight', 'http_error', 'applied']);
      expect(entries.every(entry => entry.id === trace.id && entry.source === 'native')).toBe(true);
      expect(entries[2]).toMatchObject({ status: 412, subtask: true, level: 'ERROR' });
    } finally { stop(); }
  });

  it('discards late deletion events after a switch, even when the previous teardown runs late', () => {
    const first = vi.fn();
    const second = vi.fn();
    const stop = logger.connect(first, 'content');
    const trace = startDeleteTrace('editor')!;
    const disconnect = logger.connect(second, 'content');
    try {
      stop();
      trace.event('applied');
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    } finally { disconnect(); }
  });

  it('records unhandled errors without filename, exception message, stack or rejection value', () => {
    const target = new EventTarget();
    const entries: LogEntry[] = [];
    const log = new Logger();
    log.connect(event => entries.push(event), 'content');
    vi.stubGlobal('chrome', { runtime: { getURL: () => 'chrome-extension://test/' } });
    const stop = watchRuntimeErrors(target, () => log);
    target.dispatchEvent(Object.assign(new Event('error'), { filename: 'https://tasks.google.com/private' }));
    target.dispatchEvent(Object.assign(new Event('error'), { filename: 'chrome-extension://test/private', message: 'private' }));
    target.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('private') }));
    stop();
    target.dispatchEvent(new Event('error'));
    expect(entries.map(entry => entry.operation)).toEqual(['runtime.error', 'runtime.rejection']);
    expect(JSON.stringify(entries)).not.toContain('private');
  });
});
