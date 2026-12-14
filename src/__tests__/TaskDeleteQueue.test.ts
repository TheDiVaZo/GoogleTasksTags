import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDeleteQueue } from '../background/TaskDeleteQueue';

describe('background quick delete', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('lets the user undo one of two requests just before the deadline', async () => {
    const queue = new TaskDeleteQueue();
    const remove = vi.fn(async () => {});
    const first = queue.schedule('first', () => remove());
    const second = queue.schedule('second', () => remove());
    await vi.advanceTimersByTimeAsync(4999);
    expect(remove).not.toHaveBeenCalled();
    expect(queue.cancel('first')).toBe(true);
    expect(queue.cancel('first')).toBe(false);
    expect(await first).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await second).toBe(true);
    expect(queue.cancel('second')).toBe(false);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('rejects duplicate tokens and reports a failed request to the original caller', async () => {
    const queue = new TaskDeleteQueue();
    const remove = vi.fn().mockRejectedValue(new Error('conflict'));
    const pending = expect(queue.schedule('token', remove)).rejects.toThrow('conflict');
    await expect(queue.schedule('token', remove)).rejects.toThrow('token');
    await vi.advanceTimersByTimeAsync(5000);
    await pending;
    expect(remove).toHaveBeenCalledOnce();
    expect(queue.cancel('token')).toBe(false);
  });
});
