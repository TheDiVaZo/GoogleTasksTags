import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteLog } from './DeleteLog';

const trace = { source: 'native', id: crypto.randomUUID() } as const;
const session = {
  get: vi.fn(async (key: string) => ({ [key]: snapshot.get(key) })),
  set: vi.fn(async (changes: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(changes)) snapshot.set(k, v);
  }),
  remove: vi.fn(async (key: string) => { snapshot.delete(key); }),
};
const snapshot = new Map<string, unknown>();

beforeEach(() => {
  snapshot.clear();
  vi.stubGlobal('chrome', { storage: { session } });
});
afterEach(() => vi.unstubAllGlobals());

describe('temporary deletion diagnostics', () => {
  it('only emits permitted technical data, even when passed an entire deletion message', async () => {
    const log = new DeleteLog('account');
    const request = { ...trace, taskId: 'private', notes: 'secret', etag: 'version', token: 'undo' };
    log.record(request, 'http_error', 412, true);
    log.record({ ...trace, id: 'secret' }, 'click');
    log.record(trace, 'private' as never);
    expect(await log.read()).toEqual([{ ...trace, time: expect.any(Number), stage: 'http_error', status: 412, subtask: true }]);
  });

  it('serializes simultaneous writes, caps each account and survives worker restarts', async () => {
    const a = new DeleteLog('a');
    const b = new DeleteLog('b');
    for (let i = 0; i < 201; i++) a.record(trace, i === 0 ? 'click' : 'queued');
    b.record(trace, 'cancelled');
    const entries = await a.read();
    expect(entries).toHaveLength(200);
    expect(entries.every(row => row.stage === 'queued')).toBe(true);
    expect(await new DeleteLog('a').read()).toEqual(entries);
    await a.clear();
    expect(await a.read()).toEqual([]);
    expect(await b.read()).toMatchObject([{ stage: 'cancelled' }]);
  });

  it('recovers after a storage failure and orders clear against outstanding writes', async () => {
    const log = new DeleteLog('a');
    session.set.mockRejectedValueOnce(new Error('unavailable'));
    log.record(trace, 'click');
    log.record(trace, 'pending');
    const clearing = log.clear();
    log.record(trace, 'cancelled');
    await clearing;
    expect(await log.read()).toMatchObject([{ stage: 'cancelled' }]);
  });
});
