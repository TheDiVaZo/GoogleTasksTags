import { accountSender } from '../shared/account';
import type { PendingAttachment } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import {
  ATTACHMENT_CHUNK, type AttachmentRequest, type DriveAttachment, type UploadStatus,
} from '../shared/attachments';
import type { BackgroundResponse } from '../shared/messages';

class AttachmentError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

async function readChunk(file: File, offset: number): Promise<string> {
  const bytes = new Uint8Array(await file.slice(offset, offset + ATTACHMENT_CHUNK).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export type UploadProgress = (id: string, loaded: number, total: number) => void;

export class AttachmentService {
  private readonly request = accountSender();
  private account?: string;

  private async send<T>(request: AttachmentRequest): Promise<T> {
    const response: BackgroundResponse<T> | undefined = await this.request<T>(request)
      .catch(() => undefined);
    if (!response) throw new AttachmentError(t('service.error.bg_connection'), true);
    if (!response.ok) throw new AttachmentError(response.error, response.code === 'API_ERROR');
    return response.data;
  }

  async authorize(): Promise<void> {
    this.account = await this.send<string>({ type: 'ATTACHMENT', action: 'authorize' });
  }

  async metadata(fileId: string, onUpdate: (file?: DriveAttachment) => void): Promise<void> {
    let cached: DriveAttachment | null = null;
    try {
      cached = await this.send<DriveAttachment | null>({ type: 'ATTACHMENT', action: 'cached', fileId });
      if (cached) onUpdate(cached);
      const current = await this.send<DriveAttachment | null>({ type: 'ATTACHMENT', action: 'metadata', fileId });
      onUpdate(current ?? undefined);
    } catch (error) {
      // Only a transient network failure should leave a previously verified name on screen.
      if (!cached || !(error instanceof AttachmentError && error.retryable)) onUpdate(undefined);
    }
  }

  rename(fileId: string, name: string): Promise<DriveAttachment> {
    return this.send({ type: 'ATTACHMENT', action: 'rename', fileId, name });
  }

  async trash(fileId: string): Promise<void> {
    await this.send({ type: 'ATTACHMENT', action: 'trash', fileId });
  }

  /** A retry first asks the worker to probe the existing session or find the
   * already committed UUID. Never guess how many bytes Google accepted. */
  async upload({ file, id }: PendingAttachment, progress: UploadProgress): Promise<DriveAttachment> {
    const account = this.account;
    if (!account) throw new Error(t('attachment.error.permission'));
    const details = { id, name: file.name, size: file.size, mimeType: file.type || 'application/octet-stream' };
    let failures = 0;
    while (true) {
      try {
        let state = await this.send<UploadStatus>({ type: 'ATTACHMENT', action: 'start', account, details });
        while ('offset' in state) {
          const offset = state.offset;
          if (!Number.isSafeInteger(offset) || offset < 0 || offset >= file.size) {
            throw new AttachmentError(t('attachment.error.resume'), true);
          }
          progress(id, offset, file.size);
          const data = await readChunk(file, offset);
          state = await this.send<UploadStatus>({ type: 'ATTACHMENT', action: 'chunk', account, id, offset, data });
          if ('offset' in state && state.offset <= offset) throw new AttachmentError(t('attachment.error.resume'), true);
        }
        if (state.file.attachmentId !== id || state.file.size !== file.size) {
          throw new Error(t('attachment.error.resume'));
        }
        progress(id, file.size, file.size);
        return state.file;
      } catch (error) {
        if (!(error instanceof AttachmentError) || !error.retryable || ++failures > 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 400 * failures));
      }
    }
  }
}
