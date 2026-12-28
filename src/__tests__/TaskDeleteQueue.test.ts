import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDeleteQueue } from '../background/TaskDeleteQueue';

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe('background quick delete', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs deletions in list order and isolates a failed request from the next one', async () => {
    const queue = new TaskDeleteQueue();
    const started: string[] = [];
    const first = queue.run('work', async () => {
      started.push('first');
      await delay(100);
    });
    const failed = expect(queue.run('work', async () => {
      started.push('second');
      await delay(100);
      throw new Error('conflict');
    })).rejects.toThrow('conflict');
    const last = queue.run('work', async () => { started.push('third'); });

    await vi.advanceTimersByTimeAsync(50);
    expect(started).toEqual(['first']);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual(['first', 'second']);
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([first, failed, last]);
    expect(started).toEqual(['first', 'second', 'third']);
  });

  it('allows another list to finish while a deletion is in flight', async () => {
    const queue = new TaskDeleteQueue();
    const finished: string[] = [];
    const work = queue.run('work', async () => {
      await delay(100);
      finished.push('work');
    });
    const home = queue.run('home', async () => { finished.push('home'); });
    await vi.advanceTimersByTimeAsync(50);
    expect(finished).toEqual(['home']);
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all([work, home]);
    expect(finished).toEqual(['home', 'work']);
  });

  it('expires each undo window independently while the list is busy', async () => {
    const queue = new TaskDeleteQueue();
    const busy = queue.run('work', () => delay(7000));
    const remove = vi.fn(async () => {});
    const schedule = (token: string) => queue.schedule(token, () => queue.run('work', remove));
    const first = schedule('first');
    await vi.advanceTimersByTimeAsync(1000);
    const second = schedule('second');
    await vi.advanceTimersByTimeAsync(4000);
    expect(queue.cancel('first')).toBe(false);
    expect(queue.cancel('second')).toBe(true);
    expect(await second).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await busy;
    expect(await first).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
  });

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
