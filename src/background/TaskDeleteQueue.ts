import { TASK_DELETE_UNDO_MS } from '../shared/messages';

/** Keep the message open until Undo or the start of the actual DELETE.
 * No task data or timers need to be written to extension storage. */
export class TaskDeleteQueue {
  private readonly pending = new Map<string, () => void>();

  async schedule(token: string, remove: () => Promise<void>): Promise<boolean> {
    if (!token || this.pending.has(token)) throw new Error('Invalid deletion token');
    const expired = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(token);
        resolve(true);
      }, TASK_DELETE_UNDO_MS);
      this.pending.set(token, () => {
        clearTimeout(timer);
        this.pending.delete(token);
        resolve(false);
      });
    });
    if (expired) await remove();
    return expired;
  }

  cancel(token: string): boolean {
    const cancel = this.pending.get(token);
    cancel?.();
    return !!cancel;
  }
}
