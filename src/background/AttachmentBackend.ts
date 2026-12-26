import { t } from '../i18n/i18n';
import {
  ATTACHMENT_CHUNK, type AttachmentRequest, type DriveAttachment, type UploadDetails, type UploadStatus,
} from '../shared/attachments';
import { scopedKey } from '../shared/account';
import { type AccountAuth, AuthError } from './auth';
import { DriveAttachments } from './DriveAttachments';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';

const CACHE = 'tasktags.attachmentMetadata.v1';
const MAX_AGE = 7 * 86400_000;
const SESSION_TTL = 60 * 60_000;
interface Cached { at: number; file: DriveAttachment }
interface Upload { url: string; details: UploadDetails; account: string; touched: number }

/** Only cache display metadata after verifying the Drive account. Never persist
 * access tokens, upload session URLs, file contents or arbitrary external URLs. */
class AttachmentCache {
  private writing = Promise.resolve();

  constructor(private readonly key: string) {}

  private async entries(account: string): Promise<Cached[]> {
    const cache = (await chrome.storage.local.get(this.key))[this.key] as { account: string; entries: Cached[] } | undefined;
    if (cache?.account !== account || !Array.isArray(cache.entries)) return [];
    return cache.entries.filter((entry: Cached) =>
      entry?.at > Date.now() - MAX_AGE && typeof entry.file?.fileId === 'string' &&
      typeof entry.file.name === 'string' && typeof entry.file.mimeType === 'string' &&
      Number.isFinite(entry.file.size));
  }

  async get(account: string, fileId: string): Promise<DriveAttachment | null> {
    const entries = await this.entries(account).catch(() => []);
    const file = entries.find(item => item.file.fileId === fileId)?.file;
    if (!file) return null;
    return { ...file, url: 'https://drive.google.com/file/d/' + fileId + '/view', downloadUrl: undefined };
  }

  update(account: string, fileId: string, file?: DriveAttachment): Promise<void> {
    this.writing = this.writing.then(async () => {
      const entries = (await this.entries(account)).filter(entry => entry.file.fileId !== fileId);
      if (file) entries.unshift({ at: Date.now(), file: { ...file, url: '', downloadUrl: undefined } });
      await chrome.storage.local.set({ [this.key]: { account, entries: entries.slice(0, 256) } });
    }).catch(() => {}); // A quota error must never turn a confirmed upload into a failed one.
    return this.writing;
  }

  clear(): void {
    this.writing = this.writing.then(() => chrome.storage.local.remove(this.key)).catch(() => {});
  }
}

function sameUpload(a: UploadDetails, b: UploadDetails): boolean {
  return a.id === b.id && a.name === b.name && a.size === b.size && a.mimeType === b.mimeType;
}

/** All OAuth credentials and resumable URLs stay in the extension worker. */
export class AttachmentBackend {
  private readonly cache: AttachmentCache;
  private readonly uploads = new Map<string, Upload>();
  private identity?: { token: string; owner: Promise<string>; drive: DriveAttachments };
  private generation = 0;

  constructor(private readonly auth: AccountAuth) {
    this.cache = new AttachmentCache(scopedKey(CACHE, auth.id));
  }

  reset(): void {
    this.generation++;
    this.identity = undefined;
    this.uploads.clear();
    this.cache.clear();
  }

  private checkAccount(generation: number): void {
    if (generation !== this.generation) throw new AuthError(t('attachment.error.account'), 'AUTH_REQUIRED');
  }

  async handle(request: AttachmentRequest): Promise<DriveAttachment | UploadStatus | string | null> {
    const generation = this.generation;
    let token: string | undefined;
    try {
      token = await this.auth.getAttachmentToken(request.action === 'authorize').catch(error => {
        if (error instanceof AuthError && error.code !== 'AUTH_REQUIRED') throw error;
        throw new AuthError(t('attachment.error.permission'), 'AUTH_REQUIRED');
      });
      this.checkAccount(generation);
      if (this.identity?.token !== token) {
        this.identity = {
          token, owner: new GoogleDriveSettingsStorage(token).accountId(), drive: new DriveAttachments(token),
        };
      }
      const { drive, owner } = this.identity;
      const account = await owner;
      if (generation !== this.generation || ('account' in request && account !== request.account)) {
        throw new AuthError(t('attachment.error.account'), 'AUTH_REQUIRED');
      }
      if ('fileId' in request && !/^[\w-]{1,256}$/.test(request.fileId)) throw new DriveError(400);

      let result: DriveAttachment | UploadStatus;
      switch (request.action) {
        case 'authorize': return account;
        case 'cached': {
          const cached = await this.cache.get(account, request.fileId);
          this.checkAccount(generation);
          return cached;
        }
        case 'metadata':
          try {
            result = await drive.get(request.fileId);
          } catch (error) {
            if (!(error instanceof DriveError) || error.status !== 404) throw error;
            this.checkAccount(generation);
            await this.cache.update(account, request.fileId);
            return null;
          }
          break;
        case 'rename': result = await drive.rename(request.fileId, request.name); break;
        case 'trash':
          await drive.trash(request.fileId);
          this.checkAccount(generation);
          await this.cache.update(account, request.fileId);
          return null;
        case 'start': result = await this.begin(drive, account, request.details, generation); break;
        case 'chunk': result = await this.chunk(drive, request); break;
        default: throw new DriveError(400);
      }
      this.checkAccount(generation);
      const file = 'file' in result ? result.file : 'fileId' in result ? result : undefined;
      if (file) {
        if ('file' in result) {
          const expected = request.action === 'start' ? request.details.id :
            request.action === 'chunk' ? request.id : undefined;
          if (file.attachmentId !== expected) throw new DriveError(409);
          this.uploads.delete(file.attachmentId);
        }
        await this.cache.update(account, file.fileId, file);
        this.checkAccount(generation);
      }
      return result;
    } catch (error) {
      if (error instanceof AuthError) throw error;
      if (error instanceof DriveError && error.status === 401 && token) {
        if (generation === this.generation && this.identity?.token === token) this.reset();
        await this.auth.invalidateAuthToken(token).catch(() => {});
      }
      // A failed account lookup must be retried on the next action.
      if (generation === this.generation && this.identity?.token === token) this.identity = undefined;
      const status = error instanceof DriveError ? error.status : 0;
      if (status === 403 || status === 401) throw new AuthError(t('attachment.error.access'), 'AUTH_REQUIRED');
      if (status === 404) throw new Error(t('attachment.error.missing'));
      if (status === 409) throw new Error(t('attachment.error.resume'));
      throw new Error(t('attachment.error.drive'));
    }
  }

  private async begin(
    drive: DriveAttachments, account: string, details: UploadDetails, generation: number,
  ): Promise<UploadStatus> {
    const now = Date.now();
    for (const [id, value] of this.uploads) {
      if (now - value.touched > SESSION_TTL) this.uploads.delete(id);
    }
    const session = this.uploads.get(details.id);
    if (session) {
      if (session.account !== account || !sameUpload(session.details, details)) throw new DriveError(409);
      session.touched = now;
      try {
        return await drive.probe(session.url, details.size);
      } catch (error) {
        if (!(error instanceof DriveError) || ![404, 410].includes(error.status)) throw error;
        this.checkAccount(generation);
        this.uploads.delete(details.id);
      }
    }
    const result = await drive.start(details);
    this.checkAccount(generation);
    if ('file' in result) return result;
    this.uploads.set(details.id, { url: result.url, details, account, touched: now });
    return { offset: 0 };
  }

  private async chunk(
    drive: DriveAttachments, request: Extract<AttachmentRequest, { action: 'chunk' }>,
  ): Promise<UploadStatus> {
    const { id, account, offset, data } = request;
    const session = this.uploads.get(id);
    if (!session || session.account !== account) throw new DriveError(409);
    const total = session.details.size;
    if (typeof data !== 'string' || data.length > Math.ceil(ATTACHMENT_CHUNK / 3) * 4 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset >= total) throw new DriveError(400);
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    if (bytes.length !== Math.min(total - offset, ATTACHMENT_CHUNK)) throw new DriveError(400);
    session.touched = Date.now();
    return drive.upload(session.url, offset, total, bytes);
  }
}
