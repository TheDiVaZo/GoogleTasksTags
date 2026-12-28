import type { BoardId } from '../domain/BoardDefinitions';
import { defaultBoardSettings, parseBoardSettings } from '../domain/BoardView';
import { TagParser } from '../domain/TagParser';
import { BOARD_STORAGE_KEYS } from '../settings/BoardStore';
import type { SettingsValues, SettingsWrite } from '../settings/SettingsRepository';
import {
  HIDDEN_TAGS_STORAGE_KEY, sanitizeHiddenTags, sanitizeSettings, SETTINGS_STORAGE_KEY,
} from '../settings/settingsSchema';
import { parseMetadata, TAG_METADATA_KEY, TagProperty } from '../settings/TagMetadata';
import { parseTagOrder, TAG_ORDER_KEY } from '../settings/tagOrder';

const boards = Object.keys(BOARD_STORAGE_KEYS) as BoardId[];
export const PREFERENCE_KEYS: string[] = [
  SETTINGS_STORAGE_KEY, HIDDEN_TAGS_STORAGE_KEY, TAG_METADATA_KEY, TAG_ORDER_KEY, ...Object.values(BOARD_STORAGE_KEYS),
];

interface Field {
  revision: number;
  device: string;
  value: unknown;
}

export interface SettingsDocument {
  schema: 1;
  fields: Record<string, Field>;
}

const tagProperties = Object.values(TagProperty);
// Chrome storage may reorder object keys. Arrays (especially sort priority) remain ordered.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && same(value, (b as SettingsValues)[key]));
}

// Only explicitly supported preferences cross the network. A filter tree and a sort priority
// list are each atomic, but editing one never bumps the revision of the other.
function flatten(values: SettingsValues, stored?: SettingsDocument['fields']): SettingsValues {
  const settings = sanitizeSettings(values[SETTINGS_STORAGE_KEY]);
  const fields: SettingsValues = {
    hidden: settings.persistHiddenTags ? sanitizeHiddenTags(values[HIDDEN_TAGS_STORAGE_KEY]) : [],
    order: parseTagOrder(values[TAG_ORDER_KEY]),
  };
  for (const [key, value] of Object.entries(settings)) {
    if (key !== 'tabActions') fields['setting/' + key] = value;
  }
  for (const [tab, actions] of Object.entries(settings.tabActions)) {
    for (const [key, value] of Object.entries(actions)) fields['action/' + tab + '/' + key] = value;
  }
  for (const [name, meta] of parseMetadata(values[TAG_METADATA_KEY])) {
    for (const [property, value] of Object.entries(meta.toJSON())) fields[property + '/' + name] = value;
  }
  for (const board of boards) {
    const { filters, hideEmpty, sorting, groupBySort, showHiddenTasks } =
      parseBoardSettings(values[BOARD_STORAGE_KEYS[board]], board);
    const group = board === 'native' ? { filters, hideEmpty } : { filters, hideEmpty, sorting, groupBySort };
    for (const [key, value] of Object.entries(group)) fields['board/' + board + '/' + key] = value;
    // Schema 1 predates this option. Leave untouched defaults unversioned, but compare both
    // values during edits so an explicit reset wins over an older offline choice.
    const key = 'board/' + board + '/showHiddenTasks';
    if (!stored || stored[key] || showHiddenTasks !== defaultBoardSettings(board).showHiddenTasks) {
      fields[key] = showHiddenTasks;
    }
  }
  return fields;
}

export function preferences(doc: SettingsDocument): SettingsValues {
  const entries = Object.entries(doc.fields);
  const group = (prefix: string) => Object.fromEntries(entries
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, field]) => [name.slice(prefix.length), field.value]));
  const tabActions = Object.fromEntries(Object.keys(sanitizeSettings(null).tabActions)
    .map(tab => [tab, group('action/' + tab + '/')]));
  const settings = sanitizeSettings({ ...group('setting/'), tabActions });
  const result: SettingsValues = { [SETTINGS_STORAGE_KEY]: settings };
  const hidden = sanitizeHiddenTags(doc.fields.hidden?.value);
  if (settings.persistHiddenTags && hidden.length) result[HIDDEN_TAGS_STORAGE_KEY] = hidden;
  const order = parseTagOrder(doc.fields.order?.value);
  if (order.length) result[TAG_ORDER_KEY] = order;
  const metadata = new Map<string, SettingsValues>();
  for (const [key, field] of entries) {
    if (field.value === null) continue;
    const property = tagProperties.find(prop => key.startsWith(prop + '/'));
    if (!property) continue;
    const name = key.slice(property.length + 1);
    const properties = metadata.get(name) ?? {};
    properties[property] = field.value;
    metadata.set(name, properties);
  }
  if (metadata.size) result[TAG_METADATA_KEY] = [...metadata];
  for (const board of boards) {
    result[BOARD_STORAGE_KEYS[board]] = {
      showHiddenTasks: defaultBoardSettings(board).showHiddenTasks,
      ...group('board/' + board + '/'),
    };
  }
  return result;
}

export function initialDocument(values: SettingsValues, device: string): SettingsDocument {
  const fields = Object.fromEntries(Object.entries(flatten(values, {})).map(([key, value]) =>
    [key, { revision: 1, device, value }]));
  return { schema: 1, fields };
}

function revision(doc: SettingsDocument): number {
  let max = 0;
  for (const field of Object.values(doc.fields)) max = Math.max(max, field.revision);
  return max + 1;
}

export function editDocument(doc: SettingsDocument, change: SettingsWrite, device: string): SettingsDocument {
  if (!PREFERENCE_KEYS.includes(change.key)) throw new Error('Unsupported preference');
  const current = preferences(doc);
  const before = change.base === undefined ? current : { ...current, [change.key]: change.base };
  const after = { ...before, [change.key]: change.value };
  const base = flatten(before);
  const next = flatten(after);
  const fields = { ...doc.fields };
  const stamp = revision(doc);
  let changed = false;
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    // Keep a revision for removed tag properties so an offline PC cannot revive them.
    const value = next[key] ?? null;
    if (same(base[key], next[key]) || same(fields[key]?.value, value)) continue;
    fields[key] = { revision: stamp, device, value };
    changed = true;
  }
  return changed ? reconcile({ schema: 1, fields }) : doc;
}

/** Enforce cross-field invariants even after concurrent changes to the startup tab or hidden tags. */
function reconcile(doc: SettingsDocument): SettingsDocument {
  const normalized = flatten(preferences(doc), doc.fields);
  const stamp = revision(doc);
  for (const [key, value] of Object.entries(normalized)) {
    const field = doc.fields[key]!;
    if (!same(field.value, value)) doc.fields[key] = { ...field, revision: stamp, value };
  }
  return doc;
}

export function mergeDocuments(...docs: SettingsDocument[]): SettingsDocument {
  const fields: Record<string, Field> = {};
  for (const doc of docs) {
    for (const [key, field] of Object.entries(doc.fields)) {
      const old = fields[key];
      if (!old || field.revision > old.revision ||
          (field.revision === old.revision && (field.device > old.device ||
            (field.device === old.device && JSON.stringify(field.value) > JSON.stringify(old.value))))) fields[key] = field;
    }
  }
  return reconcile({ schema: 1, fields });
}

export function sameDocument(a: SettingsDocument, b: SettingsDocument): boolean {
  return Object.keys(a.fields).length === Object.keys(b.fields).length &&
    Object.entries(a.fields).every(([key, field]) => same(field, b.fields[key]));
}

// Do not run migration or garbage collection on a partial, malformed or newer remote format.
export function parseDocument(raw: unknown): SettingsDocument {
  const doc = raw as SettingsDocument;
  const invalid = () => new Error('Invalid settings document');
  if (doc?.schema !== 1 || !doc.fields || typeof doc.fields !== 'object' || Array.isArray(doc.fields)) throw invalid();
  const expected = flatten(preferences(doc), doc.fields);
  for (const [key, field] of Object.entries(doc.fields)) {
    if (!Number.isSafeInteger(field?.revision) || field.revision < 1 || field.revision >= Number.MAX_SAFE_INTEGER ||
        typeof field.device !== 'string' || !field.device || Object.keys(field).length !== 3) throw invalid();
    if (field.value === null && tagProperties.some(prop =>
      key.startsWith(prop + '/') && TagParser.isValidTag(key.slice(prop.length + 1)))) continue;
    if (!Object.hasOwn(expected, key) || !same(field.value, expected[key])) throw invalid();
    delete expected[key];
  }
  if (Object.keys(expected).length) throw invalid();
  return doc;
}
