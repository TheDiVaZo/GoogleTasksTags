import { driveFileId } from '../domain/AttachmentNotes';
import { ATTACHMENT_CHUNK, type DriveAttachment, type UploadDetails, type UploadStatus } from '../shared/attachments';
import { DriveError } from './GoogleDriveSettingsStorage';

const ORIGIN = 'https://www.googleapis.com';
const FILES = '/drive/v3/files';
const UPLOAD = '/upload' + FILES;
const FOLDER = 'application/vnd.google-apps.folder';
const CORE = 'id,mimeType,appProperties,trashed,ownedByMe';
const FIELDS = CORE + ',name,size,webViewLink,webContentLink';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Several editors can save at once. Keep the token only while resolving that account's folders.
const folderRequests = new Map<string, Promise<string>>();
const starting = new Set<string>();
// Reuse a Drive-generated ID if the upload succeeded but its response and the
// subsequent search result were lost. The UUID in appProperties survives worker restarts.
const reservations = new Map<string, string>();

type StartResult = { url: string } | { file: DriveAttachment };
interface FileRow {
  id?: string;
  mimeType?: string;
  name?: string;
  size?: string;
  webViewLink?: string;
  webContentLink?: string;
  appProperties?: { type?: string; schemaVersion?: string; attachmentId?: string };
  trashed?: boolean;
  shared?: boolean;
  ownedByMe?: boolean;
}

function check(valid: unknown, status = 200): asserts valid {
  if (!valid) throw new DriveError(status);
}

function checkedId(id: unknown): string {
  check(typeof id === 'string' && /^[\w-]{1,256}$/.test(id));
  return id;
}

function checkedName(name: string): string {
  check(typeof name === 'string' && name.trim() && !/[\u0000-\u001f\u007f]/.test(name), 400);
  return name.trim();
}

function parseUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return;
  try { return new URL(value); } catch { return; }
}

function sessionUrl(value: string | null): string {
  const url = parseUrl(value);
  check(url && url.origin === ORIGIN && url.pathname === UPLOAD && !url.username && !url.password &&
    !url.hash && url.searchParams.get('upload_id'));
  return url.href;
}

function attachment(row: FileRow, expectedId?: string): DriveAttachment {
  const fileId = checkedId(row?.id);
  check(!expectedId || fileId === expectedId);
  const props = row.appProperties;
  check(row.ownedByMe === true && row.trashed === false && props?.type === 'attachment' &&
    props.schemaVersion === '1' && typeof props.attachmentId === 'string' && UUID.test(props.attachmentId), 404);
  check(typeof row.name === 'string' && row.name && typeof row.mimeType === 'string' && row.mimeType &&
    !row.mimeType.startsWith('application/vnd.google-apps.') &&
    typeof row.size === 'string' && /^\d+$/.test(row.size) && Number.isSafeInteger(Number(row.size)));

  // Non-binary links (e.g. Google editors) cannot serve as our canonical task reference.
  const url = typeof row.webViewLink === 'string' && driveFileId(row.webViewLink) === fileId
    ? row.webViewLink : 'https://drive.google.com/file/d/' + fileId + '/view';
  const file: DriveAttachment = {
    fileId, attachmentId: props.attachmentId, name: row.name, mimeType: row.mimeType, size: Number(row.size), url,
  };
  if (row.webContentLink) {
    const link = parseUrl(row.webContentLink);
    if (link && !link.username && !link.password && link.searchParams.get('id') === fileId &&
        ((link.origin === 'https://drive.google.com' && link.pathname === '/uc') ||
         (link.origin === 'https://drive.usercontent.google.com' && link.pathname === '/download'))) {
      file.downloadUrl = link.href;
    }
  }
  return file;
}

async function json<T>(response: Response): Promise<T> {
  try {
    return await response.json() as T;
  } catch (error) {
    throw new DriveError(error instanceof SyntaxError ? 200 : 0);
  }
}

/** All OAuth credentials and upload session URLs remain inside the extension worker. */
export class DriveAttachments {
  constructor(private readonly token: string) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(ORIGIN + path, {
        ...init,
        headers: { ...init.headers, Authorization: 'Bearer ' + this.token },
        signal: AbortSignal.timeout(25_000), redirect: 'error', credentials: 'omit', cache: 'no-store',
      });
    } catch {
      throw new DriveError(0);
    }
    if (!response.ok && !(init.method === 'PUT' && response.status === 308)) throw new DriveError(response.status);
    return response;
  }

  private async write(path: string, method: 'POST' | 'PATCH', data: object): Promise<FileRow> {
    return json(await this.request(path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }));
  }

  private async find(query: string, fields: string): Promise<FileRow | undefined> {
    const params = new URLSearchParams({
      q: "trashed = false and 'me' in owners and " + query,
      spaces: 'drive', orderBy: 'createdTime', fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
    });
    const pages = new Set<string>();
    for (;;) {
      const page = await json<{ files?: FileRow[]; nextPageToken?: string; incompleteSearch?: boolean }>(
        await this.request(FILES + '?' + params),
      );
      check(Array.isArray(page?.files) && (page.incompleteSearch === undefined || page.incompleteSearch === false));
      if (page.files.length) {
        checkedId(page.files[0]?.id);
        return page.files[0];
      }
      const next = page.nextPageToken;
      if (next === undefined) return;
      check(typeof next === 'string' && next && !pages.has(next));
      pages.add(next);
      params.set('pageToken', next);
    }
  }

  private async folder(parent: string, name: string, type: string): Promise<string> {
    const fields = CORE + ',shared';
    // Never adopt a user folder just because it has the same name.
    const found = await this.find(
      `'${parent}' in parents and mimeType = '${FOLDER}' and appProperties has { key='type' and value='${type}' }`,
      fields,
    );
    const folder = found ?? await this.write(FILES + '?fields=' + fields, 'POST', {
      parents: [parent], name, mimeType: FOLDER, appProperties: { type, schemaVersion: '1' },
    });
    check(folder?.mimeType === FOLDER && folder.trashed === false &&
      folder.appProperties?.type === type && folder.appProperties.schemaVersion === '1');
    // Uploading beneath a shared parent would give other people access to new files.
    check(folder.ownedByMe === true && folder.shared === false, 403);
    return checkedId(folder.id);
  }

  private destination(): Promise<string> {
    const active = folderRequests.get(this.token);
    if (active) return active;
    const pending = this.folder('root', 'TaskTags', 'attachmentRoot')
      .then(root => this.folder(root, 'Attachments', 'attachmentFolder'))
      .finally(() => { folderRequests.delete(this.token); });
    folderRequests.set(this.token, pending);
    return pending;
  }

  private async reserve(id: string): Promise<string> {
    const old = reservations.get(id);
    if (old) return old;
    const data = await json<{ ids?: string[] }>(await this.request(FILES + '/generateIds?count=1&space=drive'));
    const key = checkedId(data?.ids?.[0]);
    if (reservations.size >= 128) reservations.delete(reservations.keys().next().value!);
    reservations.set(id, key);
    return key;
  }

  async get(fileId: string): Promise<DriveAttachment> {
    return attachment(await json(await this.request(FILES + '/' + checkedId(fileId) + '?fields=' + FIELDS)), fileId);
  }

  async rename(fileId: string, name: string): Promise<DriveAttachment> {
    const next = checkedName(name);
    await this.get(fileId);
    return attachment(await this.write(FILES + '/' + fileId + '?fields=' + FIELDS, 'PATCH', { name: next }), fileId);
  }

  async trash(fileId: string): Promise<void> {
    await this.get(fileId);
    const row = await this.write(FILES + '/' + fileId + '?fields=id,trashed', 'PATCH', { trashed: true });
    check(row?.id === fileId && row.trashed === true);
  }

  async start(input: UploadDetails): Promise<StartResult> {
    const { id, size } = input;
    check(typeof id === 'string' && UUID.test(id) && Number.isSafeInteger(size) && size >= 0, 400);
    const name = checkedName(input.name);
    const mimeType = typeof input.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(input.mimeType) &&
      !/^application\/vnd\.google-apps\./i.test(input.mimeType) ? input.mimeType : 'application/octet-stream';
    check(!starting.has(id), 409);
    starting.add(id);
    try {
      const existing = await this.find(`appProperties has { key='attachmentId' and value='${id}' }`, FIELDS);
      if (existing) {
        const file = attachment(existing);
        check(file.attachmentId === id && file.size === size, 409);
        return { file };
      }

      const parent = await this.destination();
      const fileId = await this.reserve(id);
      const data = {
        id: fileId, name, mimeType, parents: [parent],
        appProperties: { type: 'attachment', schemaVersion: '1', attachmentId: id },
      };
      try {
        if (!size) {
          // A zero-size file has no legal byte interval for a resumable PUT.
          const boundary = crypto.randomUUID();
          const response = await this.request(UPLOAD + '?uploadType=multipart&fields=' + FIELDS, {
            method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
            body: '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
              JSON.stringify(data) + '\r\n--' + boundary + '\r\nContent-Type: ' + mimeType +
              '\r\n\r\n\r\n--' + boundary + '--\r\n',
          });
          const file = attachment(await json(response), fileId);
          check(file.attachmentId === id && file.size === 0);
          return { file };
        }
        const response = await this.request(UPLOAD + '?uploadType=resumable&fields=' + FIELDS, {
          method: 'POST', body: JSON.stringify(data),
          headers: {
            'Content-Type': 'application/json', 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': String(size),
          },
        });
        return { url: sessionUrl(response.headers.get('Location')) };
      } catch (error) {
        if (!(error instanceof DriveError) || error.status !== 409) throw error;
        const file = await this.get(fileId);
        check(file.attachmentId === id && file.size === size, 409);
        return { file };
      }
    } finally {
      starting.delete(id);
    }
  }

  async upload(url: string, offset: number, total: number, chunk: Uint8Array): Promise<UploadStatus> {
    const length = chunk.byteLength;
    const end = offset + length;
    check(Number.isSafeInteger(offset) && offset >= 0 && length > 0 && length <= ATTACHMENT_CHUNK &&
      end <= total && (end === total || length % (256 * 1024) === 0), 400);
    return this.put(url, total, 'bytes ' + offset + '-' + (end - 1) + '/' + total, chunk.slice());
  }

  async probe(url: string, total: number): Promise<UploadStatus> {
    return this.put(url, total, 'bytes */' + total);
  }

  private async put(url: string, total: number, range: string, body?: Uint8Array<ArrayBuffer>): Promise<UploadStatus> {
    check(Number.isSafeInteger(total) && total > 0, 400);
    const response = await this.request(sessionUrl(url).slice(ORIGIN.length), {
      method: 'PUT', headers: { 'Content-Range': range }, body,
    });
    if (response.status === 308) {
      const received = response.headers.get('Range');
      if (received === null) return { offset: 0 };
      const next = /^bytes=0-(\d+)$/i.exec(received);
      const offset = Number(next?.[1]) + 1;
      check(Number.isSafeInteger(offset) && offset > 0 && offset <= total);
      return { offset };
    }
    const file = attachment(await json(response));
    check(file.size === total);
    return { file };
  }
}
