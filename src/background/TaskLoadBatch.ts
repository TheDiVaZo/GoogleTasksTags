import type { AllTasksPayload } from '../shared/messages';
import type { TaskListProgress } from './googleTasksApi';

/** Skip intermediate messages on fast loads. Send each ready list at most once
 * while the remaining lists paginate, rather than redrawing for every response. */
export class TaskLoadBatch {
  private batch?: AllTasksPayload;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(private readonly send: (data: AllTasksPayload) => void) {}

  readonly add: TaskListProgress = (list, rows, lists) => {
    if (this.stopped) return;
    this.batch ??= { lists, tasksByList: Object.create(null) };
    this.batch.tasksByList[list.id] = rows;
    this.timer ??= setTimeout(() => {
      if (this.batch) this.send(this.batch);
      this.batch = undefined;
      this.timer = undefined;
    }, 200);
  };

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.batch = undefined;
  }
}
