import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindAccount, type AccountRequest } from './account';
import { startClientLogging } from './clientLogging';
import { logger } from './Logger';
import { DEFAULT_LOG_SETTINGS, type LogMode } from './LogTypes';

const binding = { accountId: 'owner', sessionId: 'active' };
const disabled: LogMode = { settings: DEFAULT_LOG_SETTINGS, recordingUntil: 0 };
const enabled: LogMode = { settings: { ...DEFAULT_LOG_SETTINGS, enabled: true }, recordingUntil: 0 };
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const dispose of cleanups.splice(0).reverse()) dispose();
  vi.unstubAllGlobals();
});

function setup(source: 'popup' | 'content' = 'content') {
  let resolve!: (mode: LogMode) => void;
  const initial = new Promise<LogMode>(done => { resolve = done; });
  const requests: AccountRequest[] = [];
  const listeners = new Set<(event: unknown) => void>();
  const onMessage = {
    addListener: (fn: (event: unknown) => void) => listeners.add(fn),
    removeListener: (fn: (event: unknown) => void) => listeners.delete(fn),
  };
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('chrome', { runtime: {
    onMessage,
    sendMessage: async (request: AccountRequest) => {
      requests.push(request);
      return { ok: true, data: request.type === 'LOG_MODE' ? await initial : null };
    },
  } });
  cleanups.push(bindAccount(binding, () => true, vi.fn()));
  const stop = startClientLogging(source);
  cleanups.push(stop);
  const update = (mode: LogMode, owner = binding) => {
    for (const fn of listeners) fn({ ...owner, type: 'LOG_MODE_CHANGED', mode });
  };
  const batches = () => requests.filter(request => request.type === 'LOG_EVENTS');
  return { resolve, update, batches, stop, listeners };
}

describe('diagnostic transport', () => {
  it('discards startup events when off and only accepts a notification for this account and session', async () => {
    const { resolve, update, batches } = setup();
    logger.error('task.read', 'failed');
    resolve(disabled);
    await vi.waitFor(() => expect(logger.enabled).toBe(false));
    update(enabled, { ...binding, sessionId: 'expired' });
    update(enabled, { ...binding, accountId: 'other' });
    logger.error('task.read', 'failed');
    await Promise.resolve();
    expect(batches()).toHaveLength(0);
    update(enabled);
    const fields = { status: 429, message: 'private' };
    logger.warn('api.request', 'retry', fields);
    logger.debug('api.request', 'start');
    logger.error('task.update', 'failed');
    await Promise.resolve();
    expect(batches()).toEqual([{ ...binding, type: 'LOG_EVENTS', entries: [
      expect.objectContaining({ source: 'content', level: 'WARN', status: 429 }),
      expect.objectContaining({ level: 'ERROR', operation: 'task.update' }),
    ] }]);
    expect(JSON.stringify(batches())).not.toContain('private');
  });

  it('honors a popup change even if the initial read completes later and flushes once on teardown', async () => {
    const { resolve, stop, batches, listeners } = setup('popup');
    stop.setMode({ ...disabled, recordingUntil: Date.now() + 60_000 });
    resolve(disabled);
    await new Promise(done => setTimeout(done, 0));
    logger.trace('tag.load', 'requested');
    stop();
    stop.setMode(enabled);
    logger.error('task.read', 'failed');
    await Promise.resolve();
    expect(listeners.size).toBe(0);
    expect(batches()).toHaveLength(1);
    expect(batches()[0]!.entries).toEqual([expect.objectContaining({ source: 'popup', level: 'TRACE' })]);
  });

  it('preserves a busy set of events in bounded messages during temporary recording', async () => {
    const { resolve, batches } = setup();
    logger.info('account.connect', 'ready');
    resolve({ ...disabled, recordingUntil: Date.now() + 60_000 });
    await vi.waitFor(() => expect(batches()).toHaveLength(1));
    for (let count = 1; count <= 205; count++) logger.trace('board.load', 'progress', { count });
    await Promise.resolve();
    expect(batches().map(request => request.entries.length)).toEqual([1, 100, 100, 5]);
    expect(batches().at(-1)?.entries.at(-1)).toMatchObject({ count: 205 });
  });
});
