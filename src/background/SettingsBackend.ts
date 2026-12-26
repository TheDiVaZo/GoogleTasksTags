import { scopedKey } from '../shared/account';
import {
  CACHE_KEY, type SettingsBackend, type SettingsCache, type SettingsWrite,
} from '../settings/SettingsRepository';
import { LAST_TAB_STORAGE_KEY, sanitizeSettings, SETTINGS_STORAGE_KEY } from '../settings/settingsSchema';
import {
  editDocument, initialDocument, mergeDocuments, parseDocument, preferences,
  sameDocument, type SettingsDocument,
} from './settingsDocument';

export const STATE_KEY = 'gtt_preferences_state_v2';
const parked = (id: string) => STATE_KEY + '/' + id;

interface State {
  /** Drive permissionId. The account ID used to partition local storage is independent of Drive. */
  owner: string | null;
  device: string;
  doc: SettingsDocument;
  attached: boolean;
  dirty: boolean;
}

/** Only import a pre-upgrade document after Drive has confirmed the exact previous owner.
 * The old Chrome Sync backup, scan timestamp and catalog have no verifiable owner. */
async function previousProfile(owner: string): Promise<State | undefined> {
  const key = parked(owner);
  const old = await chrome.storage.local.get([STATE_KEY, key]);
  const active = old[STATE_KEY] as State | undefined;
  const profile = active?.owner === owner ? active : old[key] as State | undefined;
  if (!profile || profile.owner !== owner) return;
  parseDocument(profile.doc);
  return profile;
}

/** Before Drive is connected, only fields edited since the local defaults (revision 1)
 * belong to this installation. Replay them once on top of the restored document. */
function applyLocalEdits(base: SettingsDocument, local: SettingsDocument): SettingsDocument {
  const fields: SettingsDocument['fields'] = {};
  const revision = Object.values(base.fields).reduce((max, field) => Math.max(max, field.revision), 0) + 1;
  for (const [key, field] of Object.entries(local.fields)) {
    if (field.revision > 1) fields[key] = { ...field, revision };
  }
  return mergeDocuments(base, { schema: 1, fields });
}

/** Serialized local commits only. No operation on this queue waits for Google. */
export class LocalSettingsBackend implements SettingsBackend {
  private state?: State;
  private tail = Promise.resolve();
  private readonly stateKey: string;
  private readonly cacheKey: string;
  private readonly lastTabKey: string;
  private disposed = false;

  constructor(
    private readonly edited: () => void,
    private readonly accountId: string,
  ) {
    if (!accountId) throw new Error('Missing settings account');
    this.stateKey = scopedKey(STATE_KEY, accountId);
    this.cacheKey = scopedKey(CACHE_KEY, accountId);
    this.lastTabKey = scopedKey(LAST_TAB_STORAGE_KEY, accountId);
  }

  dispose(): void {
    this.disposed = true;
  }

  private checkActive(): void {
    if (this.disposed) throw new Error('Settings account changed');
  }

  private run<T>(operation: (state: State) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      this.checkActive();
      if (!this.state) {
        const data = await chrome.storage.local.get([this.stateKey, this.cacheKey]);
        const saved = data[this.stateKey] as State | undefined;
        if (saved) {
          parseDocument(saved.doc);
          if (!saved.device) throw new Error('Missing local device ID');
          const cache = data[this.cacheKey] as SettingsCache | undefined;
          if (cache?.owner === this.accountId) this.state = saved;
          else await this.commit(saved, 'restore');
        } else {
          const device = crypto.randomUUID();
          await this.commit({
            owner: null, device, doc: initialDocument({}, device), attached: false, dirty: false,
          }, 'restore');
        }
      }
      this.checkActive();
      return operation(this.state!);
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  private async commit(next: State, source: SettingsCache['source']): Promise<void> {
    this.checkActive();
    const values = preferences(next.doc);
    const cache: SettingsCache = { owner: this.accountId, source, values };
    await chrome.storage.local.set({ [this.stateKey]: next, [this.cacheKey]: cache });
    this.state = next;
    if (sanitizeSettings(values[SETTINGS_STORAGE_KEY]).startupTab !== 'last') {
      await chrome.storage.local.remove(this.lastTabKey).catch(() => {});
    }
  }

  ready(): Promise<void> {
    return this.run(async () => {});
  }

  async write(change: SettingsWrite): Promise<void> {
    await this.run(async state => {
      if (this.accountId !== change.owner) throw new Error('Settings account changed');
      const doc = editDocument(state.doc, change, state.device);
      if (doc === state.doc) return;
      await this.commit({ ...state, doc, dirty: true }, 'local');
      this.edited();
    });
  }

  /** A verified Tasks account keeps its local edits even while Drive is unavailable. */
  async selectAccount(owner: string): Promise<void> {
    await this.run(async state => {
      if (state.owner === owner) return;
      if (!owner || state.owner) throw new Error('Drive account changed');
      const next = { ...state, owner };
      await chrome.storage.local.set({ [this.stateKey]: next });
      this.state = next;
    });
  }

  /** Restore and migrate once. Subsequent passes merge independent edits by revision. */
  async prepare(owner: string, remote: SettingsDocument[]): Promise<SettingsDocument> {
    return this.run(async state => {
      if (state.owner !== owner) throw new Error('Settings account changed');
      let doc = state.doc;
      if (!state.attached) {
        const previous = await previousProfile(owner);
        let base = remote.length ? mergeDocuments(...remote) : undefined;
        if (previous) {
          if (!base) base = previous.doc;
          else if (previous.attached) base = mergeDocuments(base, previous.doc);
          else if (previous.dirty) base = applyLocalEdits(base, previous.doc);
        }
        if (base) doc = applyLocalEdits(base, state.doc);
      } else if (remote.length) {
        doc = mergeDocuments(...remote, state.doc);
      }
      const dirty = !remote.some(snapshot => sameDocument(snapshot, doc));
      // Mark the first merge locally before upload so a lost response never replays old edits.
      if (!state.attached || state.dirty !== dirty || !sameDocument(state.doc, doc)) {
        await this.commit({ ...state, doc, attached: true, dirty }, 'restore');
      }
      return doc;
    });
  }

  async acknowledge(owner: string, uploaded: SettingsDocument): Promise<boolean> {
    return this.run(async state => {
      if (state.owner !== owner) throw new Error('Settings account changed');
      const dirty = !sameDocument(state.doc, uploaded);
      if (dirty !== state.dirty) {
        const next = { ...state, dirty };
        await chrome.storage.local.set({ [this.stateKey]: next });
        this.state = next;
      }
      return dirty;
    });
  }
}
