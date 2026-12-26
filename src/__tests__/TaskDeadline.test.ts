import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskEditorService } from '../data/TaskEditorService';
import { TaskRepository } from '../data/TaskRepository';
import { TaskService } from '../data/TaskService';
import { TaskStore } from '../data/TaskStore';
import { mapRawTask } from '../data/taskUpdates';
import { editorChanged, newSubtask, newTask, taskDraft, validateDraft } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import { DomBridge } from '../integration/DomBridge';
import { deadlineDay, isCalendarDay } from '../shared/dateUtils';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import type { GoogleTaskRaw } from '../shared/types';

const list = { id: 'list', title: 'Plans' };
const due = '2028-02-20T00:00:00.000Z';
const deadline = { date: { year: 2028, month: 2, day: 29 } };
const raw: GoogleTaskRaw = { id: 'task', title: 'Report', status: 'needsAction', etag: 'v1', due, deadline };

describe('calendar deadlines', () => {
  it('keeps a Google calendar day independent of scheduled time and handles leap days', () => {
    expect(deadlineDay(deadline)).toBe('2028-02-29');
    expect(deadlineDay({ date: { year: 9, month: 1, day: 3 } })).toBe('0009-01-03');
    expect(deadlineDay({})).toBeUndefined();
    expect(deadlineDay({ date: { year: 2027, month: 2, day: 29 } })).toBeUndefined();
    expect(deadlineDay({ date: { year: 2027, month: 1, day: 0 } })).toBeUndefined();
    for (const value of ['0000-01-01', '2027-04-31', '2027-01-01T00:00:00Z', '2026-9-9']) {
      expect(isCalendarDay(value)).toBe(false);
      expect(validateDraft({ ...newTask('list'), title: 'Invalid', deadline: value })).toBe('editor.deadline.invalid');
    }
  });
});

// Exercise the actual editor -> repository -> worker -> REST path without an account.
describe('native Google Tasks deadlines', () => {
  const request = vi.fn<typeof fetch>();
  const broadcast = vi.fn(async () => {});
  type Listener = (message: BackgroundRequest, sender: object, reply: (r: BackgroundResponse) => void) => boolean;
  let handle: Listener;
  beforeAll(async () => {
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('chrome', {
      runtime: {
        getManifest: () => ({ oauth2: { client_id: 'configured' } }),
        onMessage: { addListener: (listener: Listener) => { handle = listener; } },
        sendMessage: (message: BackgroundRequest, reply: (r: BackgroundResponse) => void) =>
          handle(JSON.parse(JSON.stringify(message)), { tab: { id: 7 } }, reply),
      },
      identity: { getAuthToken: async () => ({ token: 'test' }) },
      tabs: { query: async () => [{ id: 7 }, { id: 9 }], sendMessage: broadcast },
    });
    await import('../background/service-worker');
  });
  beforeEach(() => {
    request.mockReset();
    broadcast.mockClear();
  });
  afterAll(() => vi.unstubAllGlobals());

  function setup(initial = raw) {
    const store = new TaskStore();
    const task = mapRawTask(initial, list.id, list.title, false);
    store.replaceAll([list], [task]);
    const dom = new DomBridge();
    const repo = new TaskRepository(store, dom);
    const editor = new TaskEditorService(repo, store, dom);
    const service = new TaskService(repo, store, dom);
    return { store, task, editor, service, current: () => store.getTaskById(list.id, task.id)! };
  }

  function body(index: number) {
    return JSON.parse(String(request.mock.calls[index]?.[1]?.body));
  }

  it('inserts both dates on a new parent and a deadline alone on its subtask in one POST per item', async () => {
    const { editor, store } = setup();
    const draft = {
      task: { ...newTask(list.id), title: raw.title!, due: '2028-02-20', deadline: '2028-02-29' },
      subtasks: [{ ...newSubtask(list.id), title: 'Review', deadline: '2028-02-29' }],
    };
    request.mockResolvedValueOnce(Response.json({ ...raw, id: 'new' }))
      .mockResolvedValueOnce(Response.json({ ...raw, id: 'child', title: 'Review', parent: 'new', due: undefined }));
    await editor.create(draft);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(body(0)).toEqual({ title: 'Report', status: 'needsAction', due, deadline });
    expect(request.mock.calls[1]?.[0]).toContain('/tasks?parent=new');
    expect(body(1)).toEqual({ title: 'Review', deadline });
    expect(store.getTaskById(list.id, 'child')?.deadline).toBe('2028-02-29');
    expect(editorChanged(draft)).toBe(false);
  });

  it('clears only the deadline and leaves it out of unrelated edits', async () => {
    const { task, editor, current } = setup();
    const draft = { task: taskDraft(task), subtasks: [] };
    expect(draft.task).toMatchObject({ due: '2028-02-20', deadline: '2028-02-29' });
    draft.task.deadline = '';
    expect(editorChanged(draft)).toBe(true);
    request.mockResolvedValueOnce(Response.json({ ...raw, deadline: {}, etag: 'v2' }));
    await editor.save(draft);
    expect(body(0)).toEqual({ deadline: null });
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: 'PATCH', headers: { 'If-Match': 'v1' } });
    expect(current().due).toBe(due);
    expect(current().deadline).toBeUndefined();
    draft.task.title = 'New';
    request.mockResolvedValueOnce(Response.json({ ...raw, title: 'New', deadline: undefined, etag: 'v3' }));
    await editor.save(draft);
    expect(body(1)).toEqual({ title: 'New' });
    expect(editorChanged(draft)).toBe(false);
  });

  it('updates cards immediately, broadcasts the confirmed deadline and preserves it when clearing due', async () => {
    const { task, service, current } = setup({ ...raw, deadline: undefined });
    request.mockResolvedValueOnce(Response.json({ ...raw, etag: 'v2' }))
      .mockResolvedValueOnce(Response.json({ ...raw, due: undefined, etag: 'v3' }));
    const saved = service.setDeadline(task, '2028-02-29');
    expect(current().deadline).toBe('2028-02-29');
    expect(await saved).toEqual({ ok: true });
    expect(body(0)).toEqual({ deadline });
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(9, {
      type: 'TASKS_PATCHED', changed: [{ listId: list.id, taskId: task.id, task: { ...raw, etag: 'v2' } }],
    });
    expect(await service.setDueDate(task, null)).toEqual({ ok: true });
    expect(body(1)).toEqual({ due: null });
    expect(current().deadline).toBe('2028-02-29');
    expect(current().due).toBeUndefined();
  });

  it('keeps a failed clear editable if the API saved other fields and returned the old deadline', async () => {
    const { task, editor, current } = setup();
    const draft = { task: { ...taskDraft(task), title: 'Revised', deadline: '' }, subtasks: [] };
    request.mockResolvedValueOnce(Response.json({ ...raw, title: 'Revised', etag: 'v2' }))
      .mockResolvedValueOnce(Response.json({ ...raw, title: 'Revised', deadline: undefined, etag: 'v3' }));
    await expect(editor.save(draft)).rejects.toThrow(t('service.error.set_deadline'));
    expect(current().deadline).toBe('2028-02-29');
    expect(draft.task.deadline).toBe('');
    await editor.save(draft);
    expect(body(1)).toEqual({ deadline: null });
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ 'If-Match': 'v2' });
    expect(current().deadline).toBeUndefined();
  });

  it('rolls back a rejected deadline and keeps an editor draft available for correction', async () => {
    const { task, editor, service, current } = setup({ ...raw, deadline: undefined });
    const error = () => Response.json({ error: { message: 'Bad Request' } }, { status: 400 });
    request.mockResolvedValueOnce(error()).mockResolvedValueOnce(error());
    const message = t('service.error.deadline_rejected');
    expect(await service.setDeadline(task, '2028-02-29')).toEqual({ ok: false, message });
    expect(current().deadline).toBeUndefined();
    const draft = { task: { ...taskDraft(current()), deadline: '2028-02-29' }, subtasks: [] };
    await expect(editor.save(draft)).rejects.toThrow(message);
    expect(draft.task.deadline).toBe('2028-02-29');
    expect(current().due).toBe(due);
    expect(broadcast).not.toHaveBeenCalled();
  });
});
