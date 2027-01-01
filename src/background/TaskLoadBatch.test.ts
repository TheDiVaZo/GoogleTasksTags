import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskLoadBatch } from './TaskLoadBatch';

const first = { id: 'one', title: 'First' };
const second = { id: 'two', title: 'Second' };
const third = { id: 'three', title: 'Slow' };
const lists = [first, second, third];
const task = { id: 'parent', status: 'needsAction' as const };

describe('initial task load progress', () => {
  afterEach(() => vi.useRealTimers());

  it('coalesces fast completions in source order without sending earlier rows again', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const batch = new TaskLoadBatch(send);
    batch.add(second, [task], lists);
    batch.add(first, [], lists);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(send).toHaveBeenCalledExactlyOnceWith({ lists, tasksByList: { one: [], two: [task] } });
    batch.add(third, [], lists);
    vi.advanceTimersByTime(200);
    expect(send).toHaveBeenLastCalledWith({ lists, tasksByList: { three: [] } });
  });

  it('skips the extra render for fast loads and ignores late completions after failure', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const batch = new TaskLoadBatch(send);
    batch.add(first, [], lists);
    batch.stop();
    batch.add(second, [task], lists);
    vi.runAllTimers();
    expect(send).not.toHaveBeenCalled();
  });
});
