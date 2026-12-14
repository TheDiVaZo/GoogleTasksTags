import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import { ChromeSyncStorageAdapter } from '../settings/SettingsStore';
import {
  HIDDEN_TAGS_STORAGE_KEY, sanitizeHiddenTags, sanitizeSettings, SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import {
  cachedTagNames, changeHiddenTags, isTagColor, loadMetadata, TAG_METADATA_KEY, TAG_NAMES_KEY,
  TagMetadata, TagProperty,
} from '../settings/TagMetadata';
import type { AllTasksPayload, TagChangeEvent, TagChangeResult } from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';
import type { GoogleTasksApiClient } from './googleTasksApi';

const LAST_SCAN_KEY = 'gtt_tag_scan_v1';
const CATALOG_TTL_MS = 5 * 60_000;

interface Target {
  listId: string;
  task: GoogleTaskRaw;
}

// Used only during a scan. Task IDs and notes never go into the persistent catalog.
export function indexTags(data: AllTasksPayload): Map<string, Target[]> {
  const index = new Map<string, Target[]>();
  for (const [listId, tasks] of Object.entries(data.tasksByList)) {
    for (const task of tasks) {
      if (task.parent || task.deleted) continue;
      for (const tag of TagParser.extractTags(task.notes)) {
        const items = index.get(tag) ?? [];
        items.push({ listId, task });
        index.set(tag, items);
      }
    }
  }
  return index;
}

async function confirmationFor(from: string, to: string | null, targets: Target[]): Promise<string> {
  const ids = targets.map(({ listId, task }) => JSON.stringify([listId, task.id])).sort();
  const input = new TextEncoder().encode(JSON.stringify([from, to, ids]));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class TagManager {
  private readonly storage = new ChromeSyncStorageAdapter();
  private queue = Promise.resolve();
  private revision = 0;

  constructor(
    private readonly api: Pick<GoogleTasksApiClient, 'fetchAllTasks' | 'patchTask'>,
    private readonly notify: (event: TagChangeEvent) => void,
  ) {}

  // The popup can close mid-operation. Keep mutations and catalog writes in the worker.
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  async fetchVisibleTasks(): Promise<AllTasksPayload> {
    const revision = this.revision;
    const data = await this.api.fetchAllTasks();
    if (revision === this.revision) {
      await this.remember(indexTags(data).keys(), revision).catch(() => {});
    }
    return revision === this.revision ? data : this.api.fetchAllTasks();
  }

  remember(tags: Iterable<string>, revision = this.revision): Promise<void> {
    return this.run(async () => {
      if (revision !== this.revision) return;
      const old = await cachedTagNames();
      const names = new Set([...old, ...tags]);
      if (names.size !== old.length) {
        await chrome.storage.local.set({ [TAG_NAMES_KEY]: [...names] });
      }
    });
  }

  list(refresh = false): Promise<string[]> {
    return this.run(async () => {
      const names = new Set(await cachedTagNames());
      const size = names.size;
      const lastScan = (await chrome.storage.local.get(LAST_SCAN_KEY))[LAST_SCAN_KEY];
      const age = typeof lastScan === 'number' ? Date.now() - lastScan : Infinity;
      const scan = refresh || age < 0 || age >= CATALOG_TTL_MS;
      if (scan) {
        const index = indexTags(await this.api.fetchAllTasks(true));
        for (const name of index.keys()) names.add(name);
      }
      for (const name of (await loadMetadata(this.storage)).keys()) names.add(name);
      if (scan || names.size !== size) {
        await chrome.storage.local.set({
          [TAG_NAMES_KEY]: [...names],
          ...(scan && { [LAST_SCAN_KEY]: Date.now() }),
        });
      }
      return [...names];
    });
  }

  private async saveMetadata(metadata: Map<string, TagMetadata>): Promise<void> {
    const values = [...metadata].map(([name, meta]) => [name, meta.toJSON()]);
    await this.storage.set(TAG_METADATA_KEY, values);
    if (this.storage.areaFor(TAG_METADATA_KEY) === 'memory') throw new Error(t('tags.error.storage'));
  }

  setColor(tag: string, color: string | null): Promise<void> {
    return this.run(async () => {
      if (!TagParser.isValidTag(tag) || (color !== null && !isTagColor(color))) {
        throw new Error(t('tags.error.color'));
      }
      const metadata = await loadMetadata(this.storage);
      const item = metadata.get(tag) ?? new TagMetadata();
      if (color === null) item.removeProperty(TagProperty.COLOR);
      else item.setProperty(TagProperty.COLOR, color.toUpperCase());
      if (Object.keys(item.toJSON()).length) metadata.set(tag, item);
      else metadata.delete(tag);
      await this.saveMetadata(metadata);
    });
  }

  change(from: string, to: string | null, confirmation?: string): Promise<TagChangeResult> {
    return this.run(async () => {
      if (!TagParser.isValidTag(from) || from === to || (to !== null && !TagParser.isValidTag(to))) {
        throw new Error(t('tag_picker.hint.invalid'));
      }
      const index = indexTags(await this.api.fetchAllTasks(true));
      const metadata = await loadMetadata(this.storage);
      const names = new Set([...await cachedTagNames(), ...index.keys(), ...metadata.keys()]);
      if (!names.has(from)) throw new Error(t('tags.error.missing'));
      const targets = index.get(from) ?? [];
      const merged = to !== null && names.has(to);
      if (!to || merged) {
        const expected = await confirmationFor(from, to, targets);
        if (confirmation !== expected) {
          return { kind: 'confirm', count: targets.length, confirmation: expected };
        }
      }

      const changed: TagChangeEvent['changed'] = [];
      let cursor = 0;
      const patchNext = async (): Promise<void> => {
        while (cursor < targets.length) {
          const { listId, task } = targets[cursor++]!;
          const notes = TagParser.replaceTag(task.notes ?? '', from, to);
          try {
            await this.api.patchTask(listId, task.id, { notes }, task.etag);
            changed.push({ listId, taskId: task.id });
          } catch {
            // Leave the source tag available so the next attempt can handle the remaining tasks.
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, targets.length) }, patchNext));
      const failed = targets.length - changed.length;
      this.revision++;
      const hasMetadata = metadata.has(from);
      try {
        if (to && (!failed || changed.length)) {
          names.add(to);
          const source = metadata.get(from);
          if (!merged && source) metadata.set(to, source);
        }
        if (!failed) {
          names.delete(from);
          metadata.delete(from);
          await this.updateFilter(from, to, merged);
        }
        if (changed.length || !failed) {
          if (hasMetadata) await this.saveMetadata(metadata);
          await chrome.storage.local.set({ [TAG_NAMES_KEY]: [...names], [LAST_SCAN_KEY]: Date.now() });
        }
      } finally {
        this.notify({ type: 'TAGS_CHANGED', from, to, merged, complete: !failed, changed });
      }
      return { kind: 'done', count: changed.length, failed };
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
