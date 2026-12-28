import { TASK_DELETE_UNDO_MS } from '../shared/messages';

/** Keep the message open until Undo or the start of the actual DELETE.
 * No task data or timers need to be written to extension storage. */
export class TaskDeleteQueue {
  private readonly pending = new Map<string, () => void>();
  private readonly tails = new Map<string, Promise<void>>();

  /** One queue per list in this account. Undo timers run outside the queue. */
  async run(listId: string, remove: () => Promise<void>): Promise<void> {
    const previous = this.tails.get(listId) ?? Promise.resolve();
    const result = previous.then(remove);
    // A failed job rejects only its caller, never the next deletion.
    const tail = result.catch(() => {});
    this.tails.set(listId, tail);
    try {
      await result;
    } finally {
      if (this.tails.get(listId) === tail) this.tails.delete(listId);
    }
  }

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
