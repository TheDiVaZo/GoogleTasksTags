import { scopedKey } from '../shared/account';
import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import { renameBoardFilterTags } from '../settings/BoardStore';
import { SettingsRepository } from '../settings/SettingsRepository';
import {
  HIDDEN_TAGS_STORAGE_KEY, sanitizeHiddenTags, sanitizeSettings, SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import {
  cachedTagNames, changeHiddenTags, isTagColor, loadMetadata, TAG_METADATA_KEY, TAG_NAMES_KEY,
  TagMetadata, TagProperty,
} from '../settings/TagMetadata';
import { changeTagOrder, moveTag, orderedTags, parseTagOrder, TAG_ORDER_KEY } from '../settings/tagOrder';
import type { AllTasksPayload, TagChangeEvent, TagChangeResult } from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';
import type { GoogleTasksApiClient, TaskListProgress } from './googleTasksApi';
import { TagIndex, type TagTarget } from './TagIndex';

const LAST_SCAN_KEY = 'gtt_tag_scan_v1';
const CATALOG_TTL_MS = 5 * 60_000;

// Only local read/modify/write sections share the storage queue. A network scan
// or a batch of PATCHes must never block changing a color or remembering a name.
class SerialQueue {
  private tail = Promise.resolve();

  get idle(): Promise<void> {
    return this.tail;
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}

class SharedRead<T> {
  private pending?: Promise<T>;

  run(operation: (current: () => boolean) => Promise<T>, force: boolean): Promise<T> {
    if (this.pending && !force) return this.pending;
    // Install the shared promise before the operation can emit progress.
    const pending: Promise<T> = Promise.resolve().then(() => operation(() => this.pending === pending)).finally(() => {
      if (this.pending === pending) this.pending = undefined;
    });
    this.pending = pending;
    return pending;
  }

  invalidate(): void {
    this.pending = undefined;
  }
}

function fresh(scanTime: unknown): boolean {
  const age = typeof scanTime === 'number' ? Date.now() - scanTime : Infinity;
  return age >= 0 && age < CATALOG_TTL_MS;
}

async function confirmationFor(from: string, to: string | null, ids: string[]): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify([from, to, ids.sort()]));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

type Scan = ReturnType<typeof TagIndex.scan> & { revision: number };

export class TagManager {
  private readonly catalog = new SerialQueue();
  private readonly mutations = new SerialQueue();
  private readonly visible = new SharedRead<AllTasksPayload>();
  private readonly archived = new SharedRead<Scan>();
  private revision = 0;
  private accountEpoch = 0;
  private index?: TagIndex;

  private readonly namesKey: string;
  private readonly scanKey: string;

  constructor(
    private readonly api: Pick<GoogleTasksApiClient, 'fetchAllTasks' | 'patchTask'>,
    private readonly notify: (event: TagChangeEvent) => void,
    private readonly storage = new SettingsRepository(),
  ) {
    this.namesKey = scopedKey(TAG_NAMES_KEY, storage.accountId);
    this.scanKey = scopedKey(LAST_SCAN_KEY, storage.accountId);
  }

  invalidateVisible(): void {
    this.revision++;
    this.visible.invalidate();
    this.archived.invalidate();
  }

  invalidateAccount(): void {
    this.accountEpoch++;
    this.invalidateListMembership();
  }

  private checkAccount(epoch: number): void {
    if (this.accountEpoch !== epoch) throw new Error(t('auth.error.required'));
  }

  invalidateListMembership(): void {
    this.invalidateVisible();
    this.index = undefined;
  }

  recordDeletion(listId: string, taskId: string): void {
    this.invalidateVisible();
    this.index?.remove(listId, taskId);
  }

  async recordTask(
    listId: string, task: GoogleTaskRaw, previous?: { listId: string; taskId: string },
  ): Promise<void> {
    this.invalidateVisible();
    if (previous) this.index?.remove(previous.listId, previous.taskId);
    const tags = this.index?.upsert(listId, task) ??
      (task.parent || task.deleted ? [] : TagParser.extractTags(task.notes));
    if (tags.length) await this.remember(tags).catch(() => {});
  }

  async fetchVisibleTasks(force = false, onList?: TaskListProgress, traceId?: string): Promise<AllTasksPayload> {
    // A read started mid-batch could bring already updated tasks back into the index.
    await this.mutations.idle;
    return this.visible.run(async current => {
      const revision = this.revision;
      const index = this.index;
      const data = onList || traceId
        ? await this.api.fetchAllTasks(false, (list, rows, lists) => {
          if (current() && revision === this.revision) onList?.(list, rows, lists);
        }, traceId)
        : await this.api.fetchAllTasks();
      if (revision !== this.revision) return this.fetchVisibleTasks();
      if (!current() || index !== this.index) return data;

      // A visible snapshot cannot replace the full index: it omits archived tasks.
      const names = new Set<string>();
      for (const [listId, tasks] of Object.entries(data.tasksByList)) {
        for (const task of tasks) {
          if (task.parent || task.deleted) continue;
          const tags = index?.upsert(listId, task) ?? TagParser.extractTags(task.notes);
          for (const tag of tags) names.add(tag);
        }
      }
      if (names.size) await this.remember(names, revision).catch(() => {});
      return revision === this.revision ? data : this.fetchVisibleTasks();
    }, force);
  }

  private remember(tags: Iterable<string>, revision?: number): Promise<void> {
    return this.catalog.run(async () => {
      if (revision !== undefined && revision !== this.revision) return;
      const old = await cachedTagNames(this.storage.accountId);
      const names = new Set([...old, ...tags]);
      if (names.size !== old.length) {
        await chrome.storage.local.set({ [this.namesKey]: [...names] });
      }
      await this.updateOrder(names);
    });
  }

  private scan(force = false): Promise<Scan> {
    return this.archived.run(async current => {
      const revision = this.revision;
      const data = await this.api.fetchAllTasks(true);
      if (revision !== this.revision) return this.scan();
      const result = TagIndex.scan(data);
      if (current()) this.index = result.index;
      return { ...result, revision };
    }, force);
  }

  async list(refresh = false): Promise<string[]> {
    const lastScan = this.index?.scannedAt ?? (await chrome.storage.local.get(this.scanKey))[this.scanKey];
    const scan = refresh || !fresh(lastScan);
    if (scan) await this.scan();

    return this.catalog.run(async () => {
      const [old, metadata] = await Promise.all([cachedTagNames(this.storage.accountId), loadMetadata(this.storage)]);
      const names = new Set([...old, ...(this.index?.names() ?? []), ...metadata.keys()]);
      if (scan || names.size !== old.length) {
        await chrome.storage.local.set({
          [this.namesKey]: [...names],
          ...(scan && this.index && { [this.scanKey]: this.index.scannedAt }),
        });
      }
      // An unavailable order must not prevent the popup from reading its catalog.
      const order = await this.updateOrder(names).catch(() => []);
      return orderedTags(names, order);
    });
  }

  private async readOrder(): Promise<string[]> {
    return parseTagOrder(await this.storage.get(TAG_ORDER_KEY, { forUpdate: true }));
  }

  private async saveOrder(order: string[]): Promise<void> {
    if (order.length) await this.storage.set(TAG_ORDER_KEY, order);
    else await this.storage.remove(TAG_ORDER_KEY);
    if (this.storage.areaFor(TAG_ORDER_KEY) === 'memory') throw new Error(t('tags.error.storage'));
  }

  /** Called inside the catalog queue. Keep positions even for tags absent on this device. */
  private async updateOrder(
    names: Iterable<string>, change?: { from: string; to: string | null; merged: boolean },
  ): Promise<string[]> {
    const old = await this.readOrder();
    let next = old;
    if (old.length) {
      const order = change ? changeTagOrder(old, change.from, change.to, change.merged) : old;
      next = orderedTags([...order, ...names], order);
    }
    if (next.length !== old.length || next.some((tag, i) => tag !== old[i])) {
      await this.saveOrder(next);
    }
    return next;
  }

  move(from: string, to: string, names: string[]): Promise<string[]> {
    return this.catalog.run(async () => {
      if (!TagParser.isValidTag(from) || !TagParser.isValidTag(to) || from === to) {
        throw new Error(t('tag_picker.hint.invalid'));
      }
      const [old, metadata, order] = await Promise.all([
        cachedTagNames(this.storage.accountId), loadMetadata(this.storage, { forUpdate: true }), this.readOrder(),
      ]);
      const all = new Set([...old, ...(this.index?.names() ?? []), ...metadata.keys(), ...parseTagOrder(names)]);
      if (!all.has(from) || !all.has(to)) throw new Error(t('tags.error.missing'));
      const next = moveTag(order, from, to, all);
      await this.saveOrder(next);
      return next;
    });
  }

  resetOrder(): Promise<string[]> {
    return this.catalog.run(async () => {
      await this.readOrder();
      await this.saveOrder([]);
      return [];
    });
  }

  private async saveMetadata(metadata: Map<string, TagMetadata>): Promise<void> {
    const values = [...metadata].map(([name, meta]) => [name, meta.toJSON()]);
    await this.storage.set(TAG_METADATA_KEY, values);
    if (this.storage.areaFor(TAG_METADATA_KEY) === 'memory') throw new Error(t('tags.error.storage'));
  }

  create(tag: string, color: string | null): Promise<void> {
    const epoch = this.accountEpoch;
    // Serialize with renames, but never scan or modify tasks just to create an empty tag.
    return this.mutations.run(() => this.writeTag(tag.trim(), color, true, epoch));
  }

  setColor(tag: string, color: string | null): Promise<void> {
    return this.writeTag(tag, color, false, this.accountEpoch);
  }

  private writeTag(tag: string, color: string | null, create: boolean, epoch: number): Promise<void> {
    return this.catalog.run(async () => {
      this.checkAccount(epoch);
      if (!TagParser.isValidTag(tag)) throw new Error(t('tag_picker.hint.invalid'));
      if (color !== null && !isTagColor(color)) throw new Error(t('tags.error.color'));
      const metadata = await loadMetadata(this.storage, { forUpdate: true }).catch(error => {
        throw new Error(t('tags.error.storage'), { cause: error });
      });
      const item = metadata.get(tag) ?? new TagMetadata();
      if (create) {
        if (metadata.has(tag) || this.index?.has(tag) || (await cachedTagNames(this.storage.accountId)).includes(tag)) {
          throw new Error(t('tags.error.exists'));
        }
        item.setProperty(TagProperty.KEEP_EMPTY, true);
      }
      if (color === null) item.removeProperty(TagProperty.COLOR);
      else item.setProperty(TagProperty.COLOR, color.toUpperCase());
      if (Object.keys(item.toJSON()).length) metadata.set(tag, item);
      else metadata.delete(tag);
      this.checkAccount(epoch);
      await this.saveMetadata(metadata);
      if (color || create) await this.updateOrder(metadata.keys()).catch(() => {});
    });
  }

  private readNames(index: TagIndex): Promise<Set<string>> {
    return this.catalog.run(async () => {
      // A color may be the only indication that the destination already exists and needs merge confirmation.
      const [old, metadata] = await Promise.all([
        cachedTagNames(this.storage.accountId), loadMetadata(this.storage, { forUpdate: true }),
      ]);
      const names = new Set([...old, ...index.names(), ...metadata.keys()]);
      await this.updateOrder(names);
      return names;
    });
  }

  change(from: string, to: string | null, confirmation?: string): Promise<TagChangeResult> {
    const epoch = this.accountEpoch;
    return this.mutations.run(async () => {
      this.checkAccount(epoch);
      if (!TagParser.isValidTag(from) || from === to || (to !== null && !TagParser.isValidTag(to))) {
        throw new Error(t('tag_picker.hint.invalid'));
      }

      // A cached task set can answer a preview, but can never authorize a write.
      if (!confirmation && this.index && fresh(this.index.scannedAt)) {
        const index = this.index;
        // Only an unused source or destination can require a storage lookup.
        const names = index.has(from) && (!to || index.has(to)) ? index : await this.readNames(index);
        if (names.has(from) && (!to || names.has(to))) {
          const keys = index.keysFor(from);
          return { kind: 'confirm', count: keys.length, confirmation: await confirmationFor(from, to, keys) };
        }
      }

      // Never share a pre-confirmation read. The IDs may have changed even when
      // the count stayed equal, and current notes/ETags are needed for writes.
      for (;;) {
        const { index, targets, revision } = await this.scan(!!confirmation);
        this.checkAccount(epoch);
        const rows = targets.get(from) ?? [];
        const names = await this.readNames(index);
        if (revision !== this.revision) continue;
        if (!names.has(from)) throw new Error(t('tags.error.missing'));
        const merged = to !== null && names.has(to);
        if (!to || merged) {
          const expected = await confirmationFor(from, to, rows.map(row => row.key));
          if (revision !== this.revision) continue;
          if (confirmation !== expected) {
            return { kind: 'confirm', count: rows.length, confirmation: expected };
          }
        }
        this.checkAccount(epoch);
        return this.applyChange(index, rows, names, from, to, merged);
      }
    });
  }

  private async applyChange(
    index: TagIndex, rows: TagTarget[], names: Set<string>, from: string, to: string | null, merged: boolean,
  ): Promise<TagChangeResult> {
    const epoch = this.accountEpoch;
    const changed: TagChangeEvent['changed'] = [];
    let cursor = 0;
    const patchNext = async (): Promise<void> => {
      while (cursor < rows.length && this.accountEpoch === epoch) {
        const { listId, task } = rows[cursor++]!;
        const notes = TagParser.replaceTag(task.notes ?? '', from, to);
        try {
          const updated = await this.api.patchTask(listId, task.id, { notes }, task.etag);
          index.upsert(listId, updated);
          changed.push({
            listId, taskId: task.id,
            ...(!task.hidden && !updated.hidden && { task: updated }),
          });
        } catch {
          // Leave the source tag available so the next attempt can handle the remaining tasks.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, patchNext));
    this.checkAccount(epoch);
    // An independent edit may have added the source tag to another task in the meantime.
    const failed = Math.max(rows.length - changed.length, index.keysFor(from).length);
    this.invalidateVisible();
    if (failed || index !== this.index) this.index = undefined;
    try {
      if (changed.length || !failed) {
        await this.commitCatalog(names, from, to, merged, !failed);
      }
    } finally {
      if (this.accountEpoch === epoch) this.notify({ type: 'TAGS_CHANGED', from, to, merged, complete: !failed, changed });
    }
    return { kind: 'done', count: changed.length, failed };
  }

  private commitCatalog(
    names: Set<string>, from: string, to: string | null, merged: boolean, complete: boolean,
  ): Promise<void> {
    const epoch = this.accountEpoch;
    return this.catalog.run(async () => {
      this.checkAccount(epoch);
      // Colors and new task names may have changed while Google processed PATCHes.
      const [current, metadata] = await Promise.all([
        cachedTagNames(this.storage.accountId), loadMetadata(this.storage, { forUpdate: true }),
      ]);
      this.checkAccount(epoch);
      for (const name of current) names.add(name);
      const source = metadata.get(from);
      if (to) {
        names.add(to);
        if (!merged && source && !metadata.has(to)) metadata.set(to, source);
        else if (source?.getProperty(TagProperty.KEEP_EMPTY)) {
          const target = metadata.get(to) ?? new TagMetadata();
          target.setProperty(TagProperty.KEEP_EMPTY, true);
          metadata.set(to, target);
        }
      }
      if (complete) {
        names.delete(from);
        metadata.delete(from);
        await this.updateFilter(from, to, merged);
      }
      if (source) await this.saveMetadata(metadata);
      this.checkAccount(epoch);
      await chrome.storage.local.set({
        [this.namesKey]: [...names],
        ...(this.index && { [this.scanKey]: this.index.scannedAt }),
      });
      try {
        this.checkAccount(epoch);
        await this.updateOrder(names, complete ? { from, to, merged } : undefined);
      } finally {
        // Google has already accepted the rename even if saving the display order failed.
        if (this.accountEpoch === epoch && complete && to) await renameBoardFilterTags(this.storage, from, to);
      }
    });
  }

  private async updateFilter(from: string, to: string | null, merged: boolean): Promise<void> {
    const settings = sanitizeSettings(await this.storage.get(SETTINGS_STORAGE_KEY));
    if (!settings.persistHiddenTags) return;
    const tags = sanitizeHiddenTags(await this.storage.get(HIDDEN_TAGS_STORAGE_KEY));
    if (!tags.includes(from)) return;
    const next = changeHiddenTags(tags, from, to, merged);
    if (next.length) await this.storage.set(HIDDEN_TAGS_STORAGE_KEY, next);
    else await this.storage.remove(HIDDEN_TAGS_STORAGE_KEY);
  }
}
