import { accountSender } from '../shared/account';
import { t } from '../i18n/i18n';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import { SettingsRepository } from './SettingsRepository';
import { moveTag, orderedTags, parseTagOrder, TAG_ORDER_KEY } from './tagOrder';

type OrderRequest = Extract<BackgroundRequest, { type: 'MOVE_TAG' | 'RESET_TAG_ORDER' }>;

/** One projection per page or popup. The worker serializes changes with catalog edits. */
export class TagOrderStore {
  private readonly send = accountSender();
  private readonly storage = new SettingsRepository([TAG_ORDER_KEY]);
  private order: string[] = [];
  private confirmed: string[] = [];
  private unsubscribe?: () => void;
  private revision = 0;
  private pending = false;

  constructor(private readonly onChange: () => void) {}

  get custom(): boolean {
    return this.order.length > 0;
  }

  sorted(names: Iterable<string>): string[] {
    return orderedTags(names, this.order);
  }

  async start(): Promise<void> {
    if (this.unsubscribe) return;
    const revision = ++this.revision;
    this.unsubscribe = this.storage.onChange(changes => {
      const change = changes[TAG_ORDER_KEY];
      if (!change) return;
      this.confirmed = parseTagOrder(change.newValue);
      if (!this.pending) {
        this.revision++;
        this.replace(this.confirmed);
      }
    });
    // A transient read failure must not look like a reset in a newly opened tab.
    const raw = await this.storage.get(TAG_ORDER_KEY, { forUpdate: true });
    if (revision !== this.revision) return;
    this.confirmed = parseTagOrder(raw);
    this.replace(this.confirmed);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.revision++;
    this.pending = false;
  }

  move(from: string, to: string, names: Iterable<string>): Promise<void> {
    const visible = [...names];
    if (from === to || !visible.includes(from) || !visible.includes(to)) return Promise.resolve();
    return this.save({ type: 'MOVE_TAG', from, to, names: visible }, moveTag(this.order, from, to, visible));
  }

  reset(): Promise<void> {
    return this.save({ type: 'RESET_TAG_ORDER' }, []);
  }

  private replace(next: string[]): void {
    if (next.length === this.order.length && next.every((name, i) => name === this.order[i])) return;
    this.order = next;
    this.onChange();
  }

  private async save(request: OrderRequest, next: string[]): Promise<void> {
    const revision = ++this.revision;
    this.pending = true;
    this.replace(next);
    try {
      // Send immediately so closing the popup does not discard queued moves.
      const response: BackgroundResponse<string[]> = await this.send<string[]>(request);
      if (!response?.ok) throw new Error(t('tags.error.order'));
      if (revision === this.revision) this.confirmed = parseTagOrder(response.data);
    } finally {
      // Neither a delayed read nor an earlier acknowledgement should undo a later drag.
      if (revision === this.revision) {
        this.pending = false;
        this.replace(this.confirmed);
      }
    }
  }
}
