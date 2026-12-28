import { afterEach, describe, expect, it, vi } from 'vitest';
import { deletionTarget } from '../data/TaskRepository';
import { mapRawTask } from '../data/taskUpdates';
import type { GoogleTaskRaw } from '../shared/types';
import { AuthError } from './auth';
import { GoogleTasksApiClient } from './googleTasksApi';

const child: GoogleTaskRaw = {
  id: 'child', parent: 'parent', title: 'Review', status: 'needsAction', etag: '"original"',
};

function response(status: number, retryAfter?: number): Response {
  return new Response(null, {
    status, headers: retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) },
  });
}

async function setup(...results: (Response | Error)[]) {
  const target = await deletionTarget(mapRawTask(child, 'list', 'Home', false));
  vi.useFakeTimers();
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    const result = results.shift();
    if (!result) throw new Error('Unexpected request');
    if (result instanceof Error) throw result;
    return result;
  });
  const auth = { getAuthToken: vi.fn(async () => 'token'), invalidateAuthToken: vi.fn() };
  const api = new GoogleTasksApiClient(auth);
  return { auth, requests, remove: () => api.deleteTask(target) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('transient task deletion errors', () => {
  it.each([
    new TypeError('Failed to fetch'), new DOMException('Timed out', 'TimeoutError'),
    408, 429, 500, 502, 503, 504,
  ])('retries %s once with the same conditional DELETE', async failure => {
    const { requests, remove } = await setup(
      typeof failure === 'number' ? response(failure) : failure, response(204),
    );
    await Promise.all([expect(remove()).resolves.toBeUndefined(), vi.advanceTimersByTimeAsync(10_000)]);
    expect(requests.map(r => [r.method, r.headers.get('If-Match')])).toEqual([
      ['DELETE', child.etag], ['DELETE', child.etag],
    ]);
    expect(requests[1]!.url).toBe(requests[0]!.url);
  });

  it('does not make a third request after two transient failures', async () => {
    const { requests, remove } = await setup(new TypeError('Disconnected'), response(503));
    const failed = expect(remove()).rejects.toMatchObject({ status: 503 });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(30_000)]);
    expect(requests.map(r => r.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('honors Retry-After up to five seconds', async () => {
    const { requests, remove } = await setup(response(429, 5), response(204));
    const advance = async () => {
      await vi.advanceTimersByTimeAsync(4_999);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
    };
    await Promise.all([expect(remove()).resolves.toBeUndefined(), advance()]);
    expect(requests).toHaveLength(2);
  });

  it('stops instead of retrying before a longer Retry-After has elapsed', async () => {
    const { requests, remove } = await setup(response(429, 6));
    const failed = expect(remove()).rejects.toMatchObject({ status: 429 });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(30_000)]);
    expect(requests).toHaveLength(1);
  });

  it('checks a conflict after a network retry and preserves an edited subtask', async () => {
    const { requests, remove } = await setup(new TypeError('Disconnected'), response(412),
      Response.json({ ...child, etag: '"new"', notes: 'Changed elsewhere' }));
    const failed = expect(remove()).rejects.toMatchObject({ status: 412 });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(10_000)]);
    expect(requests.map(r => [r.method, r.headers.get('If-Match')])).toEqual([
      ['DELETE', child.etag], ['DELETE', child.etag], ['GET', null],
    ]);
  });

  it.each([400, 403, 404, 410])('does not retry HTTP %i', async status => {
    const { requests, remove } = await setup(response(status));
    const failed = expect(remove()).rejects.toMatchObject({ status });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(10_000)]);
    expect(requests).toHaveLength(1);
  });

  it('does not begin another attempt if reauthorization fails', async () => {
    const { requests, remove, auth } = await setup(response(401));
    auth.getAuthToken.mockResolvedValueOnce('expired').mockRejectedValueOnce(
      new AuthError('Wrong account', 'ACCOUNT_MISMATCH'),
    );
    const failed = expect(remove()).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(10_000)]);
    expect(auth.getAuthToken).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(1);
  });
});
