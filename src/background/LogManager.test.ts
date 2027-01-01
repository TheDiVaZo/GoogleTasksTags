import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopedKey } from '../shared/account';
import {
  DEFAULT_LOG_SETTINGS, LOG_ENTRIES_KEY, LOG_LEVELS, LOG_RECORDING_UNTIL_KEY, LOG_RETENTION_MS, LOG_SETTINGS_KEY,
  RECORDING_LIMIT, RECORDING_MS, type DiagnosticsRequest, type LogEntry, type LogLevel, type LogSettings,
} from '../shared/LogTypes';
import { LogManager } from './LogManager';

function area() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (keys: string | string[]) => Object.fromEntries(
      [keys].flat().filter(key => key in data).map(key => [key, structuredClone(data[key])]),
    )),
    set: vi.fn(async (values: Record<string, unknown>) => { Object.assign(data, structuredClone(values)); }),
    remove: vi.fn(async (key: string) => { delete data[key]; }),
  };
}

function fixture() {
  const local = area();
  const session = area();
  vi.stubGlobal('chrome', { storage: { local, session } });
  return { local, session, log: new LogManager('a') };
}

function event(level: LogLevel = 'WARN', count = 0, time = Date.now()): LogEntry {
  return { time, level, id: crypto.randomUUID(), operation: 'editor.open', stage: 'finish', count };
}

function command(log: LogManager, action: DiagnosticsRequest['action'], settings?: LogSettings) {
  return log.command({ type: 'DIAGNOSTICS', action, settings });
}

const enabled = { ...DEFAULT_LOG_SETTINGS, enabled: true };
const logKey = scopedKey(LOG_ENTRIES_KEY, 'a');
const settingsKey = scopedKey(LOG_SETTINGS_KEY, 'a');
const untilKey = scopedKey(LOG_RECORDING_UNTIL_KEY, 'a');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('account log storage', () => {
  it('starts disabled and checks the mode without downloading log buffers or writing on every event', async () => {
    const { log, local, session } = fixture();
    expect(await log.mode()).toEqual({ settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 });
    for (const level of LOG_LEVELS) log.record(event(level));
    await vi.advanceTimersByTimeAsync(500);
    expect(local.get).toHaveBeenCalledOnce();
    expect(local.get.mock.calls[0]![0]).not.toContain(logKey);
    expect(session.get).toHaveBeenCalledExactlyOnceWith(untilKey);
    expect(local.set).not.toHaveBeenCalled();
    expect(session.set).not.toHaveBeenCalled();
  });

  it.each(LOG_LEVELS)('respects %s and more severe levels, including after a worker restart', async level => {
    const { log, local } = fixture();
    const settings = { ...enabled, level };
    await command(log, 'configure', settings);
    const restarted = new LogManager('a');
    for (const severity of LOG_LEVELS) restarted.record(event(severity));
    const snapshot = await command(restarted, 'read');
    expect(snapshot.entries.map(row => row.level)).toEqual(LOG_LEVELS.slice(0, LOG_LEVELS.indexOf(level) + 1));
    expect(snapshot.recording).toEqual([]);
    expect(local.data[settingsKey]).toEqual(settings);
  });

  it('holds a command boundary between batches and ignores delayed events from the previous mode', async () => {
    const { log } = fixture();
    log.record(event('ERROR', 1));
    const late = event('TRACE', 2);
    await vi.advanceTimersByTimeAsync(1);
    const configure = command(log, 'configure', { ...enabled, level: 'TRACE' });
    log.record(late);
    log.record(event('TRACE', 3));
    const off = command(log, 'configure', DEFAULT_LOG_SETTINGS);
    log.record(event('ERROR', 4));
    expect((await configure).entries).toEqual([]);
    expect((await off).entries.map(row => row.count)).toEqual([3]);
    expect((await command(log, 'read')).entries.map(row => row.count)).toEqual([3]);
    expect((await command(log, 'clear')).entries).toEqual([]);
  });

  it('rejects unsafe input and strips unexpected fields at both boundaries', async () => {
    const { log, local } = fixture();
    const row = event();
    const extra = { ...row, notes: 'private', stack: 'private', token: 'private', status: 812 };
    await command(log, 'configure', enabled);
    log.record({ ...row, id: 'private' });
    log.record(extra);
    expect((await command(log, 'read')).entries).toEqual([row]);
    expect(local.data[logKey]).toEqual([row]);
    local.data[logKey] = [null, extra, { ...row, operation: 'private' }];
    expect((await command(log, 'read')).entries).toEqual([row]);
    expect(local.data[logKey]).toEqual([row]);
  });

  it('batches active events, flushes on a timer and enforces a smaller limit immediately', async () => {
    const { log, local } = fixture();
    await command(log, 'configure', enabled);
    local.set.mockClear();
    for (let i = 0; i < 215; i++) log.record(event('WARN', i));
    await vi.advanceTimersByTimeAsync(300);
    expect(local.set).toHaveBeenCalledTimes(3);
    expect(local.data[logKey]).toHaveLength(215);
    const { entries } = await command(log, 'configure', { ...enabled, limit: 200 });
    expect(entries).toHaveLength(200);
    expect(entries[0]!.count).toBe(15);
    expect(local.data[logKey]).toEqual(entries);
  });

  it('prunes inactive profiles after seven days without affecting another account', async () => {
    const { local, log } = fixture();
    const other = scopedKey(LOG_ENTRIES_KEY, 'b');
    const now = event();
    const old = event('ERROR', 0, Date.now() - LOG_RETENTION_MS - 1);
    local.data[logKey] = [old, now];
    local.data[other] = [old];
    await log.prune();
    expect(local.data[logKey]).toEqual([now]);
    expect(local.data[other]).toEqual([old]);
    await vi.advanceTimersByTimeAsync(LOG_RETENTION_MS + 1);
    await log.prune();
    expect(local.data[logKey]).toBeUndefined();
  });

  it('records TRACE with ordinary logs off, never backfills and retains stopped captures', async () => {
    const { log, session } = fixture();
    const earlier = event('TRACE');
    log.record(earlier);
    await vi.advanceTimersByTimeAsync(1);
    const starting = command(log, 'start');
    log.record(earlier);
    const first = event('TRACE', 1);
    log.record(first);
    expect((await starting).recordingUntil).toBe(Date.now() + RECORDING_MS);
    const stopping = command(log, 'stop');
    log.record(event('ERROR', 2));
    expect(await stopping).toMatchObject({ recording: [first], recordingUntil: 0, entries: [] });
    expect((await command(log, 'read')).recording).toEqual([first]);
    const restarted = new LogManager('a');
    expect((await command(restarted, 'read')).recording).toEqual([first]);
    expect((await command(restarted, 'start')).recording).toEqual([]);
    restarted.record(event());
    expect(await command(restarted, 'clearRecording')).toMatchObject({ recording: [], recordingUntil: 0 });
    expect(session.data[untilKey]).toBe(0);
  });

  it('keeps events received just before automatic stop and rejects late deliveries', async () => {
    const { log } = fixture();
    await command(log, 'start');
    await vi.advanceTimersByTimeAsync(RECORDING_MS - 1);
    const last = event('TRACE');
    log.record(last);
    await vi.advanceTimersByTimeAsync(1);
    log.record(last);
    log.record(event());
    expect(await command(log, 'read')).toMatchObject({ recordingUntil: 0, recording: [last] });
    expect((await new LogManager('a').mode()).recordingUntil).toBe(0);
  });

  it('caps the trace independently and never clears it with the regular log', async () => {
    const { log } = fixture();
    await command(log, 'configure', enabled);
    await command(log, 'start');
    const first = event('ERROR');
    log.record(first);
    for (let i = 1; i <= RECORDING_LIMIT; i++) log.record(event('TRACE', i));
    const state = await command(log, 'read');
    expect(state.entries).toEqual([first]);
    expect(state.recording).toHaveLength(RECORDING_LIMIT);
    expect(state.recording[0]!.count).toBe(1);
    expect((await command(log, 'clear')).recording).toHaveLength(RECORDING_LIMIT);
  });

  it('isolates write failures and preserves later batches', async () => {
    const { log, local } = fixture();
    await command(log, 'configure', enabled);
    await command(log, 'start');
    local.set.mockRejectedValueOnce(new Error('quota'));
    const one = event();
    const two = event();
    log.record(one);
    expect(await command(log, 'read')).toMatchObject({ entries: [], recording: [one] });
    log.record(two);
    expect(await command(log, 'read')).toMatchObject({ entries: [two], recording: [one, two] });
  });

  it('drops pending events and clears only this session capture on logout', async () => {
    const { log } = fixture();
    const other = new LogManager('b');
    await command(log, 'configure', enabled);
    await command(log, 'start');
    await command(other, 'start');
    const saved = event();
    log.record(saved);
    other.record(saved);
    await command(log, 'read');
    log.record(event());
    log.dispose();
    log.record(event());
    await vi.advanceTimersByTimeAsync(500);
    expect(await command(new LogManager('a'), 'read')).toEqual({
      settings: enabled, entries: [saved], recordingUntil: 0, recording: [],
    });
    expect(await command(other, 'read')).toMatchObject({ recording: [saved], entries: [] });
  });
});
