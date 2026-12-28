import { currentAccountId, scopedKey } from '../shared/account';
import { TagParser } from '../domain/TagParser';
import { SettingsRepository, type StorageReadOptions } from './SettingsRepository';

export const TAG_METADATA_KEY = 'gtt_tag_metadata_v1';
export const TAG_NAMES_KEY = 'gtt_tag_names_v1';

export enum TagProperty {
  COLOR = 'color',
  KEEP_EMPTY = 'keepEmpty',
}

interface TagProperties {
  [TagProperty.COLOR]: string;
  [TagProperty.KEEP_EMPTY]: true;
}

export function isTagColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export class TagMetadata {
  private readonly properties: Partial<TagProperties> = {};

  getProperty<K extends TagProperty>(key: K): TagProperties[K] | undefined {
    return this.properties[key];
  }

  setProperty<K extends TagProperty>(key: K, value: TagProperties[K]): void {
    if (key === TagProperty.COLOR && !isTagColor(value)) {
      throw new Error('Invalid tag color');
    }
    this.properties[key] = value;
  }

  removeProperty(key: TagProperty): void {
    delete this.properties[key];
  }

  toJSON(): Partial<TagProperties> {
    return { ...this.properties };
  }
}

export function parseMetadata(raw: unknown): Map<string, TagMetadata> {
  const result = new Map<string, TagMetadata>();
  if (!Array.isArray(raw)) return result;
  for (const entry of raw) {
    if (!Array.isArray(entry)) continue;
    const [name, props] = entry;
    if (typeof name !== 'string' || !TagParser.isValidTag(name)) continue;
    const metadata = new TagMetadata();
    if (isTagColor(props?.color)) metadata.setProperty(TagProperty.COLOR, props.color);
    if (props?.keepEmpty === true) metadata.setProperty(TagProperty.KEEP_EMPTY, true);
    if (Object.keys(metadata.toJSON()).length) result.set(name, metadata);
  }
  return result;
}

export async function loadMetadata(
  storage = new SettingsRepository(), options?: StorageReadOptions,
): Promise<Map<string, TagMetadata>> {
  return parseMetadata(await storage.get(TAG_METADATA_KEY, options));
}

export async function cachedTagNames(accountId = currentAccountId()): Promise<string[]> {
  const key = scopedKey(TAG_NAMES_KEY, accountId);
  const data = await chrome.storage.local.get(key);
  const names = data[key];
  return Array.isArray(names)
    ? names.filter(name => typeof name === 'string' && TagParser.isValidTag(name))
    : [];
}

export function changeHiddenTags(
  tags: Iterable<string>, from: string, to: string | null, merged: boolean,
): string[] {
  const result = new Set(tags);
  if (result.delete(from) && to && !merged) result.add(to);
  return [...result];
}
