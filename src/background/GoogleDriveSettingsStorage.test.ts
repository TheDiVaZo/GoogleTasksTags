import { afterEach, describe, expect, it, vi } from 'vitest';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';

afterEach(() => vi.unstubAllGlobals());

function fixture(...responses: Response[]) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    const response = responses.shift();
    if (!response) throw new Error('Offline');
    return response;
  });
  return { drive: new GoogleDriveSettingsStorage('test-token'), requests };
}

describe('Google Drive settings transport', () => {
  it('requests only the account permission ID without cookies, redirects or HTTP caching', async () => {
    const { drive, requests } = fixture(Response.json({ user: { permissionId: '01234' } }));
    expect(await drive.accountId()).toBe('01234');
    const request = requests[0]!;
    expect(request.url).toBe('https://www.googleapis.com/drive/v3/about?fields=user(permissionId)');
    expect(request.headers.get('Authorization')).toBe('Bearer test-token');
    expect(request).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error' });
  });

  it('lists only the application settings, follows empty pages and deduplicates IDs', async () => {
    const { drive, requests } = fixture(
      Response.json({ files: [], nextPageToken: 'p+2/=' }),
      Response.json({ files: [{ id: 'a' }], nextPageToken: 'p3' }),
      Response.json({ files: [{ id: 'a' }, { id: 'b_2-3' }], incompleteSearch: false }),
    );
    expect(await drive.list()).toEqual(['a', 'b_2-3']);
    expect(requests).toHaveLength(3);
    requests.forEach((request, i) => {
      const url = new URL(request.url);
      expect(url.pathname).toBe('/drive/v3/files');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        spaces: 'appDataFolder',
        q: "name = 'tasktags-settings-v1.json' and trashed = false",
        fields: 'nextPageToken,incompleteSearch,files(id)',
        ...(i ? { pageToken: i === 1 ? 'p+2/=' : 'p3' } : {}),
      });
    });
  });

  it('distinguishes an empty folder from malformed, incomplete or looping pages', async () => {
    const { drive } = fixture(Response.json({ files: [] }));
    expect(await drive.list()).toEqual([]);
    const invalidPages = [
      null, {}, { files: [{}] }, { files: [], incompleteSearch: true },
      { files: [], incompleteSearch: null }, { files: [], nextPageToken: 1 },
    ];
    for (const bad of invalidPages) {
      await expect(fixture(Response.json(bad)).drive.list()).rejects.toBeInstanceOf(DriveError);
    }
    const page = { files: [], nextPageToken: 'again' };
    const loop = fixture(Response.json(page), Response.json(page));
    await expect(loop.drive.list()).rejects.toMatchObject({ status: 200 });
    expect(loop.requests).toHaveLength(2);
  });

  it('uploads immutable multipart JSON, reads the media and removes a snapshot by ID', async () => {
    const snapshot = { colors: [['Универ', '#ABCDE0']] };
    const { drive, requests } = fixture(
      Response.json({ id: 'new-id' }), Response.json(snapshot), new Response(null, { status: 204 }),
    );
    expect(await drive.create(snapshot)).toBe('new-id');
    const upload = requests[0]!;
    expect(upload.method).toBe('POST');
    expect(upload.url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id');
    const [mime, boundary] = upload.headers.get('Content-Type')!.split('; boundary=');
    expect(mime).toBe('multipart/related');
    const parts = (await upload.text()).split('--' + boundary);
    expect(parts).toHaveLength(4);
    expect(parts[3]).toBe('--\r\n');
    const content = parts.slice(1, 3).map(part => {
      const [header, data] = part.split('\r\n\r\n');
      expect(header).toBe('\r\nContent-Type: application/json; charset=UTF-8');
      return JSON.parse(data!);
    });
    expect(content).toEqual([
      { name: 'tasktags-settings-v1.json', parents: ['appDataFolder'], mimeType: 'application/json' },
      snapshot,
    ]);
    expect(await drive.read('new-id')).toEqual(snapshot);
    expect(requests[1]!.url).toBe('https://www.googleapis.com/drive/v3/files/new-id?alt=media');
    await drive.remove('old-id');
    expect(requests[2]).toMatchObject({ method: 'DELETE', url: 'https://www.googleapis.com/drive/v3/files/old-id' });
  });

  it('rejects invalid identifiers before issuing a request', async () => {
    const { drive, requests } = fixture();
    for (const bad of ['', '..', '../about', 'a?alt=media', '%2f', 'https://example.com']) {
      await expect(drive.remove(bad)).rejects.toBeInstanceOf(DriveError);
      await expect(drive.read(bad)).rejects.toBeInstanceOf(DriveError);
    }
    expect(requests).toHaveLength(0);
  });

  it('propagates HTTP statuses and never retries or treats a failed listing as complete', async () => {
    for (const status of [401, 403, 404, 429, 503]) {
      const { drive, requests } = fixture(
        Response.json({ files: [{ id: 'a' }], nextPageToken: 'next' }),
        new Response(null, { status }),
      );
      await expect(drive.list()).rejects.toMatchObject({ status });
      expect(requests).toHaveLength(2);
    }
  });

  it('does not silently accept missing IDs, broken JSON or connection failures', async () => {
    const { drive } = fixture(Response.json({ user: {} }), Response.json({}), new Response('broken'));
    await expect(drive.accountId()).rejects.toBeInstanceOf(DriveError);
    await expect(drive.create({})).rejects.toBeInstanceOf(DriveError);
    await expect(drive.read('id')).rejects.toMatchObject({ status: 200 });
    await expect(drive.read('id')).rejects.toMatchObject({ status: 0 });
  });
});
