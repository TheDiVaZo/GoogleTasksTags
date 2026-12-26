import {
  CACHE_KEY, type SettingsBackend, type SettingsCache, type SettingsValues, type SettingsWrite,
} from '../settings/SettingsRepository';
import { LAST_TAB_STORAGE_KEY, sanitizeSettings, SETTINGS_STORAGE_KEY } from '../settings/settingsSchema';
import { TAG_NAMES_KEY } from '../settings/TagMetadata';
import {
  editDocument, initialDocument, mergeDocuments, parseDocument, PREFERENCE_KEYS, preferences,
  sameDocument, type SettingsDocument,
} from './settingsDocument';

const STATE_KEY = 'gtt_preferences_state_v2';
const parked = (id: string) => STATE_KEY + '/' + id;

interface State {
  owner: string | null;
  device: string;
  doc: SettingsDocument;
  attached: boolean;
  dirty: boolean;
  legacyIncomplete: boolean;
}

/** One read-only import. Older versions can still use their original Chrome Sync keys. */
async function legacySettings(device: string): Promise<State> {
  const keys = [...PREFERENCE_KEYS, ...PREFERENCE_KEYS.map(key => key + '_pending')];
  const local = await chrome.storage.local.get(keys);
  const sync = chrome.storage.sync;
  const remote = sync && await sync.get(PREFERENCE_KEYS).catch(() => sync.get(PREFERENCE_KEYS).catch(() => undefined));
  const values: SettingsValues = {};
  for (const key of PREFERENCE_KEYS) {
    const marker = local[key + '_pending'];
    if (marker === 'remove') continue;
    if (marker === 'set' && local[key] === undefined) throw new Error('Pending preference is missing');
    values[key] = (marker === 'set' || !remote ? local : remote)[key];
  }
  return {
    owner: null, device, doc: initialDocument(values, device), attached: false, dirty: false,
    legacyIncomplete: !!sync && !remote,
  };
}

async function recoverLegacy(state: State): Promise<State> {
  const imported = await legacySettings(state.device);
  if (imported.legacyIncomplete) return state;
  // Revision one is provisional until the old Sync area can actually be read.
  const edits = Object.entries(state.doc.fields).filter(([, field]) => field.revision > 1);
  const doc = mergeDocuments(imported.doc, { schema: 1, fields: Object.fromEntries(edits) });
  return { ...state, doc, legacyIncomplete: false };
}

function emptyState(device: string, owner: string | null): State {
  return { owner, device, doc: initialDocument({}, device), attached: false, dirty: false, legacyIncomplete: false };
}

/** Serialized local commits only. No operation on this queue waits for Google. */
export class LocalSettingsBackend implements SettingsBackend {
  private state?: State;
  private tail = Promise.resolve();

  constructor(
    private readonly edited: () => void,
    private readonly accountChanged: () => void,
  ) {}

  private run<T>(operation: (state: State) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      if (!this.state) {
        const data = await chrome.storage.local.get([STATE_KEY, CACHE_KEY]);
        const saved = data[STATE_KEY] as State | undefined;
        if (saved) {
          parseDocument(saved.doc);
          if (!saved.device) throw new Error('Missing local device ID');
          if (data[CACHE_KEY]) this.state = saved;
          else await this.commit(saved, 'restore');
        } else {
          await this.commit(await legacySettings(crypto.randomUUID()), 'restore');
        }
      }
      return operation(this.state!);
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  private async commit(next: State, source: SettingsCache['source'], extra: SettingsValues = {}): Promise<void> {
    const values = preferences(next.doc);
    const cache: SettingsCache = { owner: next.owner, source, values };
    await chrome.storage.local.set({ ...extra, [STATE_KEY]: next, [CACHE_KEY]: cache });
    this.state = next;
    if (!next.legacyIncomplete && sanitizeSettings(values[SETTINGS_STORAGE_KEY]).startupTab !== 'last') {
      await chrome.storage.local.remove(LAST_TAB_STORAGE_KEY).catch(() => {});
    }
  }

  async ready(): Promise<void> {
    await this.run(async state => {
      if (!state.legacyIncomplete) return;
      const recovered = await recoverLegacy(state);
      if (recovered !== state) await this.commit(recovered, 'restore');
    });
  }

  async write(change: SettingsWrite): Promise<void> {
    await this.run(async state => {
      if (state.owner !== change.owner) throw new Error('Settings account changed');
      const doc = editDocument(state.doc, change, state.device);
      if (doc === state.doc) return;
      await this.commit({ ...state, doc, dirty: true }, 'local');
      this.edited();
    });
  }

  /** Isolate the previous account before showing any settings for a different account. */
  async selectAccount(owner: string | null): Promise<void> {
    await this.run(async state => {
      if (state.owner === owner) return;
      const key = owner && parked(owner);
      const saved = key && (await chrome.storage.local.get(key))[key] as State | undefined;
      if (saved) {
        if (saved.owner !== owner) throw new Error('Invalid settings account');
        parseDocument(saved.doc);
      }
      const next = saved || (state.owner ? emptyState(state.device, owner) : { ...state, owner });
      if (state.owner || saved) {
        this.accountChanged();
        await chrome.storage.local.remove([TAG_NAMES_KEY, 'gtt_tag_scan_v1', LAST_TAB_STORAGE_KEY]);
      }
      await this.commit(next, 'restore', state.owner ? { [parked(state.owner)]: state } : {});
      if (key && saved) await chrome.storage.local.remove(key).catch(() => {});
    });
  }

  /** First connection restores Drive in full. Subsequent passes merge independent edits. */
  async prepare(owner: string, remote: SettingsDocument[]): Promise<SettingsDocument> {
    return this.run(async state => {
      if (state.owner !== owner) throw new Error('Settings account changed');
      let doc = state.doc;
      if (remote.length) {
        // A create can succeed even if its verification response never reached the worker.
        const ownUpload = remote.some(snapshot => snapshot.fields.order?.device === state.device);
        doc = state.attached || ownUpload ? mergeDocuments(...remote, state.doc) : mergeDocuments(...remote);
      } else if (state.legacyIncomplete) {
        const recovered = await recoverLegacy(state);
        if (recovered.legacyIncomplete) throw new Error('Previous settings unavailable');
        doc = recovered.doc;
      }
      const dirty = !remote.some(snapshot => sameDocument(snapshot, doc));
      const attached = state.attached || remote.length > 0;
      if (state.legacyIncomplete || state.attached !== attached || state.dirty !== dirty || !sameDocument(state.doc, doc)) {
        await this.commit({ ...state, doc, attached, dirty, legacyIncomplete: false }, 'restore');
      }
      return doc;
    });
  }

  async acknowledge(owner: string, uploaded: SettingsDocument): Promise<boolean> {
    return this.run(async state => {
      if (state.owner !== owner) throw new Error('Settings account changed');
      const dirty = !sameDocument(state.doc, uploaded);
      if (!state.attached || dirty !== state.dirty) {
        const next = { ...state, dirty, attached: true };
        await chrome.storage.local.set({ [STATE_KEY]: next });
        this.state = next;
      }
      return dirty;
    });
  }
}
