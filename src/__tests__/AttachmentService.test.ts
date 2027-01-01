import { afterEach, expect, it, vi } from 'vitest';
import { requestOperation } from '../background/requestLog';
import { AttachmentService } from '../data/AttachmentService';
import { logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';

let disconnect: () => void;
afterEach(() => {
  disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup() {
  const events: LogEntry[] = [];
  disconnect = logger.connect(entry => events.push(entry), 'content');
  const send = vi.fn<(request: BackgroundRequest) => Promise<BackgroundResponse>>();
  vi.stubGlobal('chrome', { runtime: { sendMessage: send } });
  const service = new AttachmentService();
  send.mockResolvedValueOnce({ ok: true, data: 'private-account' });
  await service.authorize();
  const pending = { id: crypto.randomUUID(), file: new File(['private-data'], 'private-name.txt') };
  const file = {
    attachmentId: pending.id, fileId: 'private-id', name: pending.file.name,
    mimeType: 'text/plain', size: pending.file.size, url: 'https://private.example/',
  };
  return { service, pending, file, events, send };
}

it('logs one end-to-end transfer for multiple chunks with a separate random trace ID', async () => {
  const { service, pending, file, events, send } = await setup();
  let ms = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => ms);
  send.mockResolvedValueOnce({ ok: true, data: { offset: 0 } })
    .mockResolvedValueOnce({ ok: true, data: { offset: 3 } })
    .mockImplementationOnce(async () => {
      ms = 1234;
      return { ok: true, data: { file } };
    });
  await expect(service.upload(pending, vi.fn())).resolves.toEqual(file);
  expect(events).toMatchObject([
    { operation: 'attachment.upload', stage: 'start' },
    { operation: 'attachment.upload', stage: 'finish', level: 'INFO', durationMs: 1234, requests: 3 },
  ]);
  const requests = send.mock.calls.map(([request]) => request);
  expect(requests.map(requestOperation)).toEqual(['attachment.authorize', undefined, undefined, undefined]);
  expect(requestOperation({ type: 'ATTACHMENT', action: 'trash', fileId: file.fileId })).toBe('attachment.delete');
  expect(requestOperation({ type: 'ATTACHMENT', action: 'metadata', fileId: file.fileId })).toBe('attachment.request');
  expect(requests.slice(1).map(request => request.traceId)).toEqual(Array(3).fill(events[0]!.id));
  expect(events[1]!.id).toBe(events[0]!.id);
  expect(JSON.stringify(events)).not.toContain(pending.id);
  expect(JSON.stringify(events)).not.toMatch(/private|cHJpdmF0Z/);
});

it('keeps failed requests and includes retry backoff in the eventual success duration', async () => {
  vi.useFakeTimers();
  const { service, pending, file, events, send } = await setup();
  send.mockResolvedValueOnce({ ok: false, code: 'API_ERROR', error: 'private-error' })
    .mockResolvedValueOnce({ ok: true, data: { file } });
  const uploading = service.upload(pending, vi.fn());
  await vi.advanceTimersByTimeAsync(400);
  await expect(uploading).resolves.toEqual(file);
  expect(events).toMatchObject([
    { operation: 'attachment.upload', stage: 'start' },
    { operation: 'attachment.request', stage: 'failed', level: 'ERROR' },
    { operation: 'attachment.upload', stage: 'finish', requests: 2, durationMs: 400 },
  ]);
  expect(new Set(events.map(entry => entry.id)).size).toBe(1);
  expect(JSON.stringify(events)).not.toContain('private');
});

it('reports a terminal upload failure without exposing the server error', async () => {
  const { service, pending, events, send } = await setup();
  send.mockResolvedValueOnce({ ok: true, data: { offset: 0 } })
    .mockResolvedValueOnce({ ok: false, code: 'AUTH_REQUIRED', error: 'private-error' });
  await expect(service.upload(pending, vi.fn())).rejects.toThrow('private-error');
  expect(events.at(-1)).toMatchObject({
    operation: 'attachment.upload', stage: 'failed', level: 'ERROR', requests: 2,
  });
  expect(events.some(event => event.stage === 'finish')).toBe(false);
  expect(JSON.stringify(events)).not.toContain('private');
});
