import type { LogOperation } from './LogTypes';

export const SLOW_MS: Partial<Record<LogOperation, number>> = {
  'editor.open': 500, 'board.switch': 500, 'board.render': 300, 'api.request': 2000,
  'editor.save': 3000, 'editor.create': 3000, 'board.load': 5000, 'list.load': 5000,
  'column.confirm': 1000, 'settings.sync': 5000,
};

/** Use a monotonic clock within each execution context. Epoch time is for display only. */
export class PerformanceTracker {
  private readonly start = performance.now();

  elapsed(): number {
    return Math.max(0, Math.round(performance.now() - this.start));
  }
}
