import { afterEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_CHUNK } from '../shared/attachments';
import { DriveAttachments } from './DriveAttachments';

const origin = 'https://www.googleapis.com';
const session = origin + '/upload/drive/v3/files?uploadType=resumable&upload_id=test';
const folder = (root: boolean) => ({
  id: root ? 'tag-root' : 'attachments', mimeType: 'application/vnd.google-apps.folder',
  ownedByMe: true, shared: false, trashed: false,
  appProperties: { type: root ? 'attachmentRoot' : 'attachmentFolder', schemaVersion: '1' },
});
const params = () => ({ id: crypto.randomUUID(), name: 'План.pdf', mimeType: 'application/pdf', size: 12 });
function file(details = params()) {
  return {
    id: 'key', name: details.name, mimeType: details.mimeType, size: String(details.size),
    appProperties: { type: 'attachment', schemaVersion: '1', attachmentId: details.id },
    ownedByMe: true, trashed: false,
    webViewLink: 'https://drive.google.com/file/d/key/view',
    webContentLink: 'https://drive.google.com/uc?id=key&export=download',
  };
}
const list = (...files: unknown[]) => Response.json({ files });
const existingFolders = () => [list(folder(true)), list(folder(false))];
const reserved = () => Response.json({ ids: ['key'] });
const begin = (url = session) => new Response(null, { headers: { Location: url } });
const partial = (range?: string) => new Response(null, { status: 308, headers: range ? { Range: range } : {} });

function fixture(...responses: Response[]) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    const response = responses.shift();
    if (!response) throw new Error('Connection interrupted');
    return response;
  });
  return { requests, drive: new DriveAttachments('test-token') };
}

afterEach(() => vi.unstubAllGlobals());

describe('Drive attachment transport', () => {
  it('creates marked private folders and starts a resumable upload without task or list data', async () => {
    const details = params();
    const { drive, requests } = fixture(
      list(), list(), Response.json(folder(true)), list(), Response.json(folder(false)), reserved(), begin(),
    );
    expect(await drive.start(details)).toEqual({ url: session });
    for (const request of requests) {
      expect(new URL(request.url).origin).toBe(origin);
      expect(request.headers.get('Authorization')).toBe('Bearer test-token');
      expect(request).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error' });
    }
    const query = (index: number) => new URL(requests[index]!.url).searchParams.get('q');
    expect(query(0)).toContain("appProperties has { key='attachmentId' and value='" + details.id + "'");
    expect(query(1)).toContain("'root' in parents");
    expect(query(3)).toContain("'tag-root' in parents");
    const writes = requests.filter(r => r.method === 'POST');
    expect(await writes[0]!.json()).toMatchObject({ name: 'TaskTags', parents: ['root'] });
    expect(await writes[1]!.json()).toMatchObject({ name: 'Attachments', parents: ['tag-root'] });
    const request = writes[2]!;
    expect(request.headers.get('X-Upload-Content-Length')).toBe('12');
    expect(request.headers.get('X-Upload-Content-Type')).toBe(details.mimeType);
    expect(await request.json()).toEqual({
      id: 'key', parents: ['attachments'], name: details.name, mimeType: details.mimeType,
      appProperties: { type: 'attachment', schemaVersion: '1', attachmentId: details.id },
    });
  });

  it('coalesces concurrent folder creation even across two tasks tab clients', async () => {
    const { drive, requests } = fixture(
      list(), list(), list(), Response.json(folder(true)), list(), Response.json(folder(false)),
      reserved(), Response.json({ ids: ['key2'] }), begin(), begin(),
    );
    const also = new DriveAttachments('test-token');
    await Promise.all([drive.start(params()), also.start(params())]);
    const created = requests.filter(r => r.method === 'POST' && new URL(r.url).pathname === '/drive/v3/files');
    expect(created).toHaveLength(2);
  });

  it('rejects shared folders, incomplete searches and invalid names before starting uploads', async () => {
    const details = params();
    const { drive, requests } = fixture(
      list(), list({ ...folder(true), shared: true }), Response.json({ files: [], incompleteSearch: true }),
    );
    await expect(drive.start(details)).rejects.toMatchObject({ status: 403 });
    await expect(drive.start(details)).rejects.toMatchObject({ status: 200 });
    await expect(drive.start({ ...details, id: "x' or 'y" })).rejects.toMatchObject({ status: 400 });
    await expect(drive.start({ ...details, name: ' \n ' })).rejects.toMatchObject({ status: 400 });
    expect(requests).toHaveLength(3);
  });

  it('finds an already committed file by UUID across empty pages without creating a second copy', async () => {
    const details = params();
    const row = file(details);
    const { drive, requests } = fixture(
      Response.json({ files: [], nextPageToken: 'next+' }), list(row), list({ ...row, size: '13' }),
    );
    expect(await drive.start(details)).toEqual({ file: {
      attachmentId: details.id, fileId: row.id, name: details.name, mimeType: details.mimeType,
      size: details.size, url: row.webViewLink, downloadUrl: row.webContentLink,
    } });
    expect(new URL(requests[1]!.url).searchParams.get('pageToken')).toBe('next+');
    await expect(drive.start(details)).rejects.toMatchObject({ status: 409 });
    expect(requests.every(r => r.method === 'GET')).toBe(true);
  });

  it('reuses the reserved file ID when a lost acknowledgement races Drive search indexing', async () => {
    const details = params();
    const { drive, requests } = fixture(
      list(), ...existingFolders(), reserved(), begin(),
      list(), ...existingFolders(), new Response(null, { status: 409 }), Response.json(file(details)),
    );
    await drive.start(details);
    expect(await drive.start(details)).toMatchObject({ file: { fileId: 'key', attachmentId: details.id } });
    expect(requests.filter(r => r.url.includes('generateIds'))).toHaveLength(1);
    for (const write of requests.filter(r => r.method === 'POST')) {
      expect(await write.json()).toMatchObject({ id: 'key' });
    }
  });

  it('creates empty files using an empty multipart media part and a safe content type', async () => {
    const details = { ...params(), size: 0, mimeType: '' };
    const { drive, requests } = fixture(
      list(), ...existingFolders(), reserved(), Response.json(file({ ...details, mimeType: 'application/octet-stream' })),
    );
    expect(await drive.start(details)).toMatchObject({ file: { size: 0 } });
    const write = requests.at(-1)!;
    expect(write.url).toContain('uploadType=multipart');
    expect(await write.text()).toContain('Content-Type: application/octet-stream\r\n\r\n\r\n--');
  });

  it('resumes at the first missing byte and validates the final file and size', async () => {
    const row = file();
    const size = ATTACHMENT_CHUNK + 12;
    const { drive, requests } = fixture(
      partial(), partial('bytes=0-524287'), partial('bytes=0-524287'), Response.json({ ...row, size: String(size) }),
    );
    expect(await drive.probe(session, size)).toEqual({ offset: 0 });
    expect(await drive.upload(session, 0, size, new Uint8Array(ATTACHMENT_CHUNK))).toEqual({ offset: ATTACHMENT_CHUNK });
    expect(await drive.probe(session, size)).toEqual({ offset: ATTACHMENT_CHUNK });
    expect(await drive.upload(session, ATTACHMENT_CHUNK, size, new Uint8Array(12)))
      .toMatchObject({ file: { fileId: row.id, size } });
    expect(requests.map(r => r.headers.get('Content-Range'))).toEqual([
      'bytes */524300', 'bytes 0-524287/524300', 'bytes */524300', 'bytes 524288-524299/524300',
    ]);
    expect(requests.every(r => r.method === 'PUT' && r.url === session)).toBe(true);
    expect((await requests[1]!.arrayBuffer()).byteLength).toBe(ATTACHMENT_CHUNK);
  });

  it('never sends chunks or credentials to a foreign session URI and rejects bad ranges', async () => {
    const { drive, requests } = fixture(
      list(), ...existingFolders(), reserved(), begin(session.replace('www.', 'evil.')),
      partial('bytes=4-10'), partial('bytes=0-1000'), Response.json(file()), new Response(null, { status: 404 }),
    );
    await expect(drive.start(params())).rejects.toMatchObject({ status: 200 });
    const sent = requests.length;
    for (const url of [session.replace('https:', 'http:'), session.replace('/upload', '/other'), session + '#token',
      session.replace('www.', 'user@www.'), session.replace('www.', 'evil.'), 'not a URL']) {
      await expect(drive.probe(url, 20)).rejects.toMatchObject({ status: 200 });
    }
    await expect(drive.upload(session, 0, 20, new Uint8Array(3))).rejects.toMatchObject({ status: 400 });
    expect(requests).toHaveLength(sent);
    for (const status of [200, 200, 200, 404, 0]) {
      await expect(drive.probe(session, 20)).rejects.toMatchObject({ status });
    }
  });

  it('renames and trashes verified files in separate operations, without deleting content', async () => {
    const row = file();
    const { drive, requests } = fixture(
      Response.json(row), Response.json({ ...row, name: 'Report' }),
      Response.json(row), Response.json({ id: row.id, trashed: true }),
    );
    expect(await drive.rename(row.id, 'Report')).toMatchObject({ name: 'Report' });
    await drive.trash(row.id);
    expect(requests.map(r => r.method)).toEqual(['GET', 'PATCH', 'GET', 'PATCH']);
    expect(await requests[1]!.json()).toEqual({ name: 'Report' });
    expect(await requests[3]!.json()).toEqual({ trashed: true });
  });

  it('does not manage ordinary, foreign, trashed, or wrongly identified Drive files', async () => {
    const row = file();
    const { drive, requests } = fixture(
      Response.json({ ...row, appProperties: undefined }), Response.json({ ...row, ownedByMe: false }),
      Response.json({ ...row, trashed: true }), Response.json({ ...row, id: 'wrong' }),
      Response.json({ ...row, webViewLink: 'https://example.com', webContentLink: 'https://example.com/uc?id=key' }),
    );
    await expect(drive.rename('key', 'new')).rejects.toMatchObject({ status: 404 });
    await expect(drive.trash('key')).rejects.toMatchObject({ status: 404 });
    await expect(drive.get('key')).rejects.toMatchObject({ status: 404 });
    await expect(drive.trash('key')).rejects.toMatchObject({ status: 200 });
    await expect(drive.get('../about')).rejects.toMatchObject({ status: 200 });
    const valid = await drive.get('key');
    expect(valid.url).toBe(row.webViewLink);
    expect(valid.downloadUrl).toBeUndefined();
    expect(requests).toHaveLength(5);
    expect(requests.every(r => r.method === 'GET')).toBe(true);
  });
});
