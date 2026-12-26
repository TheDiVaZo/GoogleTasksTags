import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentService } from '../data/AttachmentService';
import { t } from '../i18n/i18n';
import { ATTACHMENT_CHUNK, type AttachmentRequest, type DriveAttachment } from '../shared/attachments';
import { AttachmentBackend } from './AttachmentBackend';
import { ATTACHMENT_SCOPE, AccountAuth, AuthError } from './auth';
import { DriveAttachments } from './DriveAttachments';
import { DriveError, GoogleDriveSettingsStorage } from './GoogleDriveSettingsStorage';

const session = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=worker-only';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(size = 12) {
  const gaia = '111111111111111111111';
  const backend = new AttachmentBackend(new AccountAuth(gaia));
  const userInfo = vi.fn(async () => Response.json({
    sub: gaia, email: 'alice@example.test', email_verified: true,
  }));
  vi.stubGlobal('fetch', userInfo);
  const client = new AttachmentService();
  const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 197 + 255) % 256);
  const local = { id: crypto.randomUUID(), file: new File([bytes], 'image.png', { type: 'image/png' }) };
  const file: DriveAttachment = {
    attachmentId: local.id, fileId: 'drive-id', name: local.file.name, mimeType: local.file.type, size,
    url: 'https://drive.google.com/file/d/drive-id/view?usp=drivesdk',
    downloadUrl: 'https://drive.google.com/uc?id=drive-id&export=download',
  };
  const owner = { id: 'alice' };
  const stored: Record<string, unknown> = {};
  const request = vi.fn(async () => true);
  const replies: string[] = [];
  vi.stubGlobal('chrome', {
    permissions: { request, contains: async () => true },
    identity: { removeCachedAuthToken: vi.fn(), getAuthToken: async () => ({ token: 'token-' + owner.id, grantedScopes: [ATTACHMENT_SCOPE] }) },
    storage: { local: {
      get: async () => structuredClone(stored),
      set: async (entries: object) => { Object.assign(stored, structuredClone(entries)); },
      remove: async (key: string) => { delete stored[key]; },
    } },
    runtime: {
      getManifest: () => ({ oauth2: { client_id: 'configured' } }),
      // Use a JSON round trip in both directions, as Chrome does for extension messages.
      sendMessage: async (message: AttachmentRequest) => {
        let reply;
        try {
          reply = { ok: true, data: await backend.handle(JSON.parse(JSON.stringify(message))) };
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          reply = { ok: false, error: error.message, code: error instanceof AuthError ? error.code : 'API_ERROR' };
        }
        const wire = JSON.stringify(reply);
        replies.push(wire);
        return JSON.parse(wire);
      },
    },
  });
  vi.spyOn(GoogleDriveSettingsStorage.prototype, 'accountId').mockImplementation(async () => owner.id);
  const start = vi.spyOn(DriveAttachments.prototype, 'start').mockResolvedValue({ url: session });
  const upload = vi.spyOn(DriveAttachments.prototype, 'upload').mockResolvedValue({ file });
  const probe = vi.spyOn(DriveAttachments.prototype, 'probe').mockResolvedValue({ offset: 0 });
  const get = vi.spyOn(DriveAttachments.prototype, 'get').mockResolvedValue(file);
  const cached = () => backend.handle({ type: 'ATTACHMENT', action: 'cached', fileId: file.fileId });
  return { backend, userInfo, client, bytes, local, file, owner, stored, request, replies, start, upload, probe, get, cached };
}

describe('attachment client and worker', () => {
  it('rejects a wrong Google account before Drive metadata or upload requests', async () => {
    const { userInfo, backend, stored, get, start } = fixture();
    userInfo.mockResolvedValue(Response.json({
      sub: '222222222222222222222', email: 'bob@example.test', email_verified: true,
    }));
    await expect(backend.handle({ type: 'ATTACHMENT', action: 'authorize' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    await expect(backend.handle({ type: 'ATTACHMENT', action: 'metadata', fileId: 'file' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(GoogleDriveSettingsStorage.prototype.accountId).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(stored).toEqual({});
  });

  it('keeps metadata for different Google accounts in independent caches', async () => {
    const { userInfo, backend, cached, owner, file, stored, get } = fixture();
    const second = '222222222222222222222';
    const other = new AttachmentBackend(new AccountAuth(second));
    const metadata = { type: 'ATTACHMENT', action: 'metadata', fileId: file.fileId } as const;
    await backend.handle(metadata);
    owner.id = 'bob';
    userInfo.mockImplementation(async () => Response.json({
      sub: second, email: 'bob@example.test', email_verified: true,
    }));
    await expect(other.handle({ ...metadata, action: 'cached' })).resolves.toBeNull();
    get.mockResolvedValueOnce({ ...file, name: 'other.png' });
    await other.handle(metadata);
    expect(Object.keys(stored)).toHaveLength(2);
    await expect(other.handle({ ...metadata, action: 'cached' })).resolves.toMatchObject({ name: 'other.png' });
    owner.id = 'alice';
    await expect(cached()).resolves.toMatchObject({ name: file.name });
    other.reset();
    await expect(cached()).resolves.toMatchObject({ name: file.name });
    expect(Object.keys(stored)).toHaveLength(1);
  });

  it('passes exact binary slices and progress over JSON without exposing a session or caching content', async () => {
    const { client, local, file, bytes, upload, stored, cached, request, replies } = fixture(ATTACHMENT_CHUNK + 5);
    upload.mockResolvedValueOnce({ offset: ATTACHMENT_CHUNK });
    const progress = vi.fn();
    await client.authorize();
    await expect(client.upload(local, progress)).resolves.toEqual(file);
    expect(request).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledTimes(2);
    for (const [index, [url, offset, total, chunk]] of upload.mock.calls.entries()) {
      expect(url).toBe(session);
      expect(offset).toBe(index * ATTACHMENT_CHUNK);
      expect(total).toBe(file.size);
      expect(chunk.byteLength).toBe(index ? 5 : ATTACHMENT_CHUNK);
      expect(chunk.every((byte, i) => byte === bytes[offset + i])).toBe(true);
    }
    expect(progress.mock.calls).toEqual([0, ATTACHMENT_CHUNK, file.size].map(n => [local.id, n, file.size]));
    expect(await cached()).toMatchObject({ fileId: file.fileId, name: file.name, size: file.size });
    expect(JSON.stringify(stored)).not.toMatch(/https:|token-alice|worker-only/);
    expect(JSON.stringify(stored).length).toBeLessThan(1024);
    expect(replies.join('')).not.toMatch(/token-alice|worker-only/);
  });

  it('probes after an interrupted PUT and resumes from the byte confirmed by Drive', async () => {
    const { client, local, file, bytes, start, upload, probe } = fixture();
    upload.mockRejectedValueOnce(new DriveError(503));
    probe.mockResolvedValueOnce({ offset: 3 });
    await client.authorize();
    await expect(client.upload(local, vi.fn())).resolves.toEqual(file);
    expect(start).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledExactlyOnceWith(session, file.size);
    expect(upload).toHaveBeenLastCalledWith(session, 3, file.size, bytes.slice(3));
  });

  it('accepts a confirmed empty file without sending a zero-length chunk', async () => {
    const { client, local, file, upload, start } = fixture(0);
    start.mockResolvedValueOnce({ file });
    await client.authorize();
    await expect(client.upload(local, vi.fn())).resolves.toEqual(file);
    expect(upload).not.toHaveBeenCalled();
  });

  it('never sends bytes from a draft to a different Google account after authorization', async () => {
    const { client, local, owner, start, upload } = fixture();
    start.mockImplementationOnce(async () => {
      owner.id = 'bob';
      return { url: session };
    });
    await client.authorize();
    await expect(client.upload(local, vi.fn())).rejects.toThrow(t('attachment.error.account'));
    expect(start).toHaveBeenCalledOnce();
    expect(upload).not.toHaveBeenCalled();
  });

  it('isolates cached metadata by account and clears it after a confirmed missing file', async () => {
    const { client, owner, file, get, cached, request } = fixture();
    const update = vi.fn();
    await client.metadata(file.fileId, update);
    expect(update).toHaveBeenCalledExactlyOnceWith(file);
    owner.id = 'bob';
    expect(await cached()).toBeNull();
    owner.id = 'alice';
    get.mockRejectedValueOnce(new DriveError(0));
    update.mockClear();
    await client.metadata(file.fileId, update);
    expect(update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: file.name }));
    get.mockRejectedValueOnce(new DriveError(404));
    await client.metadata(file.fileId, update);
    expect(update).toHaveBeenLastCalledWith(undefined);
    expect(await cached()).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('discards a session created during an account reset and starts over on a new authorization', async () => {
    const { backend, client, local, start, probe, upload } = fixture();
    start.mockImplementationOnce(async () => {
      backend.reset();
      return { url: session };
    });
    await client.authorize();
    await expect(client.upload(local, vi.fn())).rejects.toThrow(t('attachment.error.account'));
    expect(upload).not.toHaveBeenCalled();
    await client.authorize();
    await client.upload(local, vi.fn());
    expect(start).toHaveBeenCalledTimes(2);
    expect(probe).not.toHaveBeenCalled();
  });

  it('clears cached metadata and the rejected access token after a 401', async () => {
    const { client, file, get, stored } = fixture();
    const update = vi.fn();
    await client.metadata(file.fileId, update);
    expect(Object.keys(stored)).toHaveLength(1);
    get.mockRejectedValueOnce(new DriveError(401));
    await client.metadata(file.fileId, update);
    expect(update).toHaveBeenLastCalledWith(undefined);
    expect(chrome.identity.removeCachedAuthToken).toHaveBeenCalledExactlyOnceWith({ token: 'token-alice' });
    expect(stored).toEqual({});
  });

  it('rejects stale metadata arriving after access was revoked', async () => {
    const { backend, client, file, get, stored } = fixture();
    get.mockImplementationOnce(async () => {
      backend.reset();
      return file;
    });
    const update = vi.fn();
    await client.metadata(file.fileId, update);
    expect(update).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(stored).toEqual({});
  });
});
