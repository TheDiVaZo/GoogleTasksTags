/** Drive's private properties identify uploads. Task associations live only in task notes. */
export interface DriveAttachment {
  fileId: string;
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  downloadUrl?: string;
}

export interface UploadDetails {
  id: string;
  name: string;
  size: number;
  mimeType: string;
}

// Chrome extension messages are JSON. Bound memory to one 512 KiB slice per upload.
export const ATTACHMENT_CHUNK = 512 * 1024;
export type UploadStatus = { file: DriveAttachment } | { offset: number };

export type AttachmentRequest = { type: 'ATTACHMENT' } & (
  | { action: 'authorize' }
  | { action: 'cached' | 'metadata' | 'trash'; fileId: string }
  | { action: 'rename'; fileId: string; name: string }
  | { action: 'start'; account: string; details: UploadDetails }
  | { action: 'chunk'; account: string; id: string; offset: number; data: string }
);
