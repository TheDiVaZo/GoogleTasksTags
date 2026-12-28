import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentService } from '../data/AttachmentService';
import { EditorConflictError, TaskEditorService } from '../data/TaskEditorService';
import { RepositoryError, TaskRepository } from '../data/TaskRepository';
import { TaskStore } from '../data/TaskStore';
import { editorChanged, moveSubtask, newSubtask, newTask, taskDraft, type TaskEditorDraft } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';

const list = { id: 'l1', title: 'Home' };
const other = { id: 'l2', title: 'Work' };
const parent: TaskItem = {
  id: 'p', listId: list.id, listTitle: list.title, title: 'Parent',
  notes: 'Read  \r\n:tags:old', displayNotes: 'Read', tags: ['old'], starred: false,
  status: 'needsAction', position: '0', etag: '"p1"', due: '2026-11-01T00:00:00.000Z',
};
const child: TaskItem = {
  ...parent, id: 's', title: 'Subtask', notes: '', displayNotes: '', tags: [],
  parent: parent.id, etag: '"s1"', due: undefined,
};

function setup() {
  const store = new TaskStore();
  store.replaceAll([list, other], [parent, child]);
  const dom = new DomBridge();
  const repository = new TaskRepository(store, dom);
  const onCreated = vi.fn();
  const service = new TaskEditorService(repository, store, dom, undefined, onCreated);
  const get = vi.spyOn(repository, 'getTask').mockImplementation(async task => ({ ...task }));
  const patch = vi.spyOn(repository, 'patchTask');
  const create = vi.spyOn(repository, 'createTask');
  const insert = vi.spyOn(repository, 'createSubtask');
  const remove = vi.spyOn(repository, 'deleteTask').mockResolvedValue(undefined);
  const move = vi.spyOn(repository, 'moveTask');
  const reposition = vi.spyOn(repository, 'moveSubtask');
  const refresh = vi.spyOn(repository, 'refreshAll').mockResolvedValue(undefined);
  const star = vi.spyOn(dom, 'setEditorStar').mockReturnValue({ ok: true });
  const draft: TaskEditorDraft = { task: taskDraft(parent), subtasks: [taskDraft(child)] };
  return { store, draft, service, get, patch, create, insert, remove, move, reposition, star, onCreated, refresh, dom };
}

function newDraft(): TaskEditorDraft {
  return {
    task: { ...newTask(list.id), title: 'New task', due: '2026-11-01', description: 'Read  ', tags: ['old'] },
    subtasks: [],
  };
}

describe('opening a task from memory', () => {
  const trigger = {} as HTMLElement;

  it('uses the current task and reads the native star only once without requesting tasks', () => {
    const { service, store, dom, refresh, get } = setup();
    const live = { ...parent, title: 'Current', etag: '"p2"' };
    store.upsertTask(live);
    const star = vi.spyOn(dom, 'editorStar').mockReturnValue(true);
    const edit = service.prepareEdit(parent, trigger);
    expect(star).toHaveBeenCalledExactlyOnceWith(live, trigger);
    expect(edit.starAvailable).toBe(true);
    expect(edit.draft.task).toMatchObject({ title: live.title, starred: true, original: { etag: live.etag } });
    expect(edit.draft.subtasks[0]?.original).toBe(child);
    expect(editorChanged(edit.draft)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('compares a refreshed task to the opening versions independently of unsaved inputs', () => {
    const { service, store, dom } = setup();
    vi.spyOn(dom, 'editorStar').mockReturnValue(undefined);
    const edit = service.prepareEdit(parent, trigger);
    expect(edit.starAvailable).toBe(false);
    edit.draft.task.title = 'Typing';
    edit.draft.subtasks.push(newSubtask(parent.listId));
    store.upsertTask({ ...child, listId: other.id });
    expect(edit.matches({ ...parent })).toBe(true);
    expect(edit.matches({ ...parent, etag: '"p2"' })).toBe(false);
    store.upsertTask({ ...child, title: 'Updated elsewhere' });
    expect(edit.matches(parent)).toBe(false);
    store.upsertTask(child);
    store.setPendingDelete(child.listId, child.id, true);
    expect(edit.matches(parent)).toBe(false);
    expect(service.prepareEdit(parent, trigger).draft.subtasks).toEqual([]);
    expect(edit.draft.task.title).toBe('Typing');
    expect(edit.draft.subtasks[0]?.title).toBe(child.title);
  });

  it('skips the star lookup for subtasks', () => {
    const { service, dom } = setup();
    const star = vi.spyOn(dom, 'editorStar');
    const edit = service.prepareEdit(child, trigger);
    expect(star).not.toHaveBeenCalled();
    expect(edit.draft.subtasks).toEqual([]);
    expect(edit.matches({ ...child, position: '2' })).toBe(false);
  });

  it('opens the parent in the same list with the saved subtask and its siblings without fetching', async () => {
    const { service, store, patch, refresh, get, dom } = setup();
    vi.spyOn(dom, 'editorStar').mockReturnValue(undefined);
    const sibling = { ...child, id: 'sibling' };
    const duplicate = { ...parent, listId: other.id };
    store.replaceAll([list, other], [duplicate, parent, child, sibling]);
    const edit = service.prepareEdit(child, trigger);
    edit.draft.task.title = 'Updated subtask';
    patch.mockResolvedValueOnce({ ...child, title: edit.draft.task.title, etag: '"s2"' });
    await service.save(edit.draft);
    const target = await service.resolveParent(edit.draft.task.original!);
    expect(target).toBe(parent);
    const reopened = service.prepareEdit(target, trigger);
    expect(reopened.draft.subtasks.map(row => row.title)).toEqual(expect.arrayContaining(['Updated subtask', sibling.title]));
    expect(refresh).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('refreshes a missing parent once and never uses a matching ID in another list', async () => {
    const { service, store, refresh } = setup();
    store.replaceAll([list, other], [{ ...parent, listId: other.id }, child]);
    await expect(service.resolveParent(child)).rejects.toThrow(t('editor.parentUnavailable'));
    expect(refresh).toHaveBeenCalledOnce();
    refresh.mockImplementationOnce(async () => store.upsertTask(parent));
    await expect(service.resolveParent(child)).resolves.toBe(parent);
  });

  it('rejects stale relationships and pending deletions', async () => {
    const { service, store, refresh } = setup();
    for (const task of [child, parent]) {
      store.setPendingDelete(list.id, task.id, true);
      await expect(service.resolveParent(child)).rejects.toThrow(t('editor.parentUnavailable'));
      store.setPendingDelete(list.id, task.id, false);
    }
    store.upsertTask({ ...child, parent: 'different' });
    await expect(service.resolveParent(child)).rejects.toThrow(t('editor.parentUnavailable'));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('TaskEditorService creation', () => {
  const created: TaskItem = {
    ...parent, id: 'created', title: 'New task', notes: 'Read  \n:tags:old', etag: '"new1"',
  };

  it('creates same-named children directly in dragged order, including a retry after a failed insert', async () => {
    const { service, create, insert, reposition, store } = setup();
    const draft = newDraft();
    const first = { ...newSubtask(list.id), title: 'Same', description: 'First' };
    const second = { ...first, description: 'Second' };
    const third = { ...first, description: 'Third' };
    draft.subtasks.push(first, second, third);
    moveSubtask(draft.subtasks, third, first);
    create.mockResolvedValueOnce(created);
    const saved = (id: string, notes: string) => ({
      ...child, id, parent: created.id, title: 'Same', notes, position: id,
    });
    insert.mockResolvedValueOnce(saved('a', 'Third'))
      .mockRejectedValueOnce(new RepositoryError('timeout', 'API_ERROR'))
      .mockResolvedValueOnce(saved('b', 'Second'))
      .mockResolvedValueOnce(saved('c', 'First'));
    await expect(service.create(draft)).rejects.toThrow(t('editor.saveFailed'));
    moveSubtask(draft.subtasks, second, first);
    await service.create(draft);
    expect(create).toHaveBeenCalledOnce();
    expect(insert.mock.calls.map(call => [call[3].notes, call[4]])).toEqual([
      ['Third', undefined], ['First', 'a'], ['Second', 'a'], ['First', 'b'],
    ]);
    expect(reposition).not.toHaveBeenCalled();
    expect(store.getTaskTree().find(node => node.task.id === created.id)?.subtasks.map(row => row.notes))
      .toEqual(['Third', 'Second', 'First']);
    expect(editorChanged(draft)).toBe(false);
  });

  it('inserts the parent with the selected list, notes and due date and defers the requested star', async () => {
    const { create, service, store, onCreated, get, star, patch } = setup();
    const draft = newDraft();
    draft.task.listId = other.id;
    draft.task.starred = true;
    draft.task.tags.push('work');
    const saved = {
      ...created, listId: other.id, listTitle: other.title,
      notes: 'Read  \n:tags:old,work', tags: ['old', 'work'],
    };
    create.mockResolvedValueOnce(saved);
    onCreated.mockImplementation(task => {
      expect(store.getTaskById(other.id, saved.id)).toBe(task);
    });
    const result = await service.create(draft);
    expect(create).toHaveBeenCalledExactlyOnceWith(other, {
      title: saved.title, notes: saved.notes, due: saved.due, status: 'needsAction',
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(result, true);
    expect(result).toEqual({ ...saved, starred: true });
    expect(get).not.toHaveBeenCalled();
    expect(star).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    expect(editorChanged(draft)).toBe(false);
  });

  it('creates a completed task in one request, with no empty date or tag directive', async () => {
    const { create, service, patch, onCreated } = setup();
    const draft = newDraft();
    Object.assign(draft.task, { due: '', tags: [], description: '', status: 'completed' });
    create.mockResolvedValueOnce({ ...created, due: undefined, notes: '', tags: [], status: 'completed' });
    const result = await service.create(draft);
    expect(create).toHaveBeenCalledExactlyOnceWith(list, {
      title: created.title, status: 'completed', completed: expect.stringMatching(/Z$/),
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(result, false);
    expect(patch).not.toHaveBeenCalled();
  });

  it('resumes failed subtask creation without repeating the parent or successful children', async () => {
    const { create, service, insert, patch, store, onCreated } = setup();
    const draft = newDraft();
    draft.subtasks.push(
      { ...newSubtask(other.id), title: 'First' }, { ...newSubtask(other.id), title: 'Second' },
    );
    const first = { ...child, parent: created.id, id: 'first', title: 'First' };
    const second = { ...first, id: 'second', title: 'Second' };
    create.mockResolvedValueOnce(created);
    insert.mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new RepositoryError('timeout', 'API_ERROR'))
      .mockResolvedValueOnce(second);
    await expect(service.create(draft)).rejects.toThrow(t('editor.saveFailed'));
    expect(draft.task.original).toEqual(created);
    expect(store.getTaskById(list.id, created.id)).toEqual(created);
    expect(store.getTaskById(list.id, first.id)).toEqual(first);
    expect(insert).toHaveBeenNthCalledWith(1, list.id, list.title, created.id, { title: first.title }, undefined);
    draft.task.title = 'Updated before retry';
    patch.mockResolvedValueOnce({ ...created, title: draft.task.title });
    const result = await service.create(draft);
    expect(create).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledOnce();
    expect(result.title).toBe('Updated before retry');
    expect(insert.mock.calls.map(call => call[3].title)).toEqual(['First', 'Second', 'Second']);
    expect(insert.mock.calls.map(call => call[4])).toEqual([undefined, first.id, first.id]);
    expect(store.getTaskById(list.id, second.id)).toEqual(second);
    expect(editorChanged(draft)).toBe(false);
  });

  it('can request a star on retry while Google still has no card for the new parent', async () => {
    const { create, service, dom, store, insert, star, onCreated } = setup();
    const draft = newDraft();
    draft.subtasks.push({ ...newSubtask(list.id), title: 'Child' });
    const queue = vi.spyOn(dom, 'queueCreatedStar');
    create.mockResolvedValueOnce(created);
    insert.mockRejectedValueOnce(new RepositoryError('timeout', 'API_ERROR'))
      .mockResolvedValueOnce({ ...child, parent: created.id, id: 'newChild', title: 'Child' });
    await expect(service.create(draft)).rejects.toThrow(t('editor.saveFailed'));
    draft.task.starred = true;
    await service.create(draft);
    expect(create).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledOnce();
    expect(star).not.toHaveBeenCalled();
    expect(queue).toHaveBeenCalledExactlyOnceWith(created);
    expect(store.getTaskById(list.id, created.id)?.starred).toBe(true);
  });

  it('refuses an ambiguous second parent POST after a lost response even when the target changed', async () => {
    const { create, service, refresh, onCreated, store } = setup();
    const draft = newDraft();
    create.mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR'));
    await expect(service.create(draft)).rejects.toThrow(t('editor.createUnconfirmed'));
    store.upsertTask(created);
    draft.task.listId = other.id;
    await expect(service.create(draft)).rejects.toThrow(t('editor.createUnconfirmed'));
    expect(refresh).toHaveBeenCalledExactlyOnceWith(true);
    expect(create).toHaveBeenCalledOnce();
    expect(onCreated).not.toHaveBeenCalled();
    expect(draft.task.original).toBeNull();
  });

  it('lets the user retry when no new parent appeared in the target list', async () => {
    const { create, service, refresh, onCreated } = setup();
    const draft = newDraft();
    create.mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR')).mockResolvedValueOnce(created);
    await expect(service.create(draft)).rejects.toThrow(t('editor.createUnconfirmed'));
    expect(await service.create(draft)).toEqual(created);
    expect(create).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it('does not silently switch lists if the selected destination has disappeared', async () => {
    const { create, service } = setup();
    const draft = newDraft();
    draft.task.listId = 'missing';
    await expect(service.create(draft)).rejects.toThrow(t('editor.createUnavailable'));
    expect(create).not.toHaveBeenCalled();
    draft.task.listId = list.id;
    create.mockRejectedValueOnce(new RepositoryError('404', 'CONFLICT'));
    await expect(service.create(draft)).rejects.toThrow(t('editor.createUnavailable'));
    expect(draft.task.original).toBeNull();
  });
});

describe('TaskEditorService attachments', () => {
  afterEach(() => vi.restoreAllMocks());

  function attachment(id: string) {
    const file = new File([id], id + '.pdf', { type: 'application/pdf' });
    const url = 'https://drive.google.com/file/d/' + id + '/view';
    return {
      pending: { id, file },
      uploaded: { attachmentId: id, fileId: id, name: file.name, size: file.size, mimeType: file.type, url },
    };
  }

  it('retries only the unfinished file after creating a task and linking the first upload', async () => {
    const { service, create, patch, store, onCreated } = setup();
    const draft = newDraft();
    const first = attachment('first');
    const second = attachment('second');
    draft.task.pendingFiles.push(first.pending, second.pending);
    const created = { ...parent, id: 'new', title: draft.task.title, notes: 'Read  \n:tags:old' };
    const one = { ...created, notes: created.notes + '\n:attachment:' + first.uploaded.url, etag: '"p2"' };
    const both = { ...one, notes: one.notes + '\n:attachment:' + second.uploaded.url, etag: '"p3"' };
    create.mockResolvedValueOnce(created);
    patch.mockResolvedValueOnce(one).mockResolvedValueOnce(both);
    const upload = vi.spyOn(AttachmentService.prototype, 'upload').mockResolvedValueOnce(first.uploaded)
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(second.uploaded);

    await expect(service.create(draft)).rejects.toThrow(t('attachment.error.partial', {
      name: second.pending.file.name, reason: 'offline',
    }));
    expect(create).toHaveBeenCalledBefore(upload);
    expect(draft.task.original).toEqual(one);
    expect(draft.task.pendingFiles).toEqual([second.pending]);
    expect(editorChanged(draft)).toBe(true);

    await expect(service.create(draft)).resolves.toEqual(both);
    expect(create).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledOnce();
    expect(upload.mock.calls.map(([item]) => item.id)).toEqual(['first', 'second', 'second']);
    expect(patch.mock.calls).toEqual([
      [list.id, list.title, created.id, { notes: one.notes }, created.etag],
      [list.id, list.title, created.id, { notes: both.notes }, one.etag],
    ]);
    expect(store.getTaskById(list.id, created.id)).toEqual(both);
    expect(editorChanged(draft)).toBe(false);
  });

  it('keeps the uploaded link in the draft when the notes PATCH fails and retries without uploading again', async () => {
    const { service, draft, patch, store } = setup();
    const { pending, uploaded } = attachment('report');
    draft.task.pendingFiles.push(pending);
    const upload = vi.spyOn(AttachmentService.prototype, 'upload').mockResolvedValueOnce(uploaded);
    const notes = 'Read  \n:tags:old\n:attachment:' + uploaded.url;
    patch.mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR'))
      .mockResolvedValueOnce({ ...parent, notes, etag: '"p2"' });

    await expect(service.save(draft)).rejects.toThrow(pending.file.name);
    expect(draft.task.pendingFiles).toEqual([]);
    expect(draft.task.attachments).toEqual([{ url: uploaded.url }]);
    expect(draft.task.original).toEqual(parent);
    expect(store.getTaskById(list.id, parent.id)).toEqual(parent);
    expect(editorChanged(draft)).toBe(true);

    await service.save(draft);
    const request = [list.id, list.title, parent.id, { notes }, parent.etag];
    expect(patch.mock.calls).toEqual([request, request]);
    expect(upload).toHaveBeenCalledOnce();
    expect(store.getTaskById(list.id, parent.id)?.notes).toBe(notes);
    expect(editorChanged(draft)).toBe(false);
  });

  it('links a new subtask upload to its returned ID, preserving literal tag text and leaving the parent alone', async () => {
    const { service, draft, insert, patch, store } = setup();
    const { pending, uploaded } = attachment('child');
    const created = { ...child, id: 'new-child', title: 'Child', notes: ':tags:literal', position: '1' };
    const notes = created.notes + '\n:attachment:' + uploaded.url;
    const row = { ...newSubtask(list.id), title: created.title, description: created.notes, pendingFiles: [pending] };
    draft.subtasks.push(row);
    insert.mockResolvedValueOnce(created);
    const upload = vi.spyOn(AttachmentService.prototype, 'upload').mockResolvedValueOnce(uploaded);
    patch.mockResolvedValueOnce({ ...created, notes, etag: '"s2"' });

    await service.save(draft);
    expect(insert).toHaveBeenCalledBefore(upload);
    expect(upload).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledExactlyOnceWith(list.id, list.title, created.id, { notes }, created.etag);
    expect(store.getTaskById(list.id, parent.id)).toEqual(parent);
    expect(row.attachments).toEqual([{ url: uploaded.url }]);
    expect(editorChanged(draft)).toBe(false);
  });

  it('saves an ordinary link in the initial task description without contacting Drive', async () => {
    const { service, create, patch } = setup();
    const draft = newDraft();
    draft.task.attachments.push({ url: 'https://example.org/report.pdf', name: 'Quarterly report' });
    const notes = 'Read  \n:tags:old\n:attachment:https://example.org/report.pdf Quarterly%20report';
    create.mockResolvedValueOnce({ ...parent, id: 'new', title: draft.task.title, notes });
    const authorize = vi.spyOn(AttachmentService.prototype, 'authorize');
    const metadata = vi.spyOn(AttachmentService.prototype, 'metadata');
    const upload = vi.spyOn(AttachmentService.prototype, 'upload');

    await service.create(draft);
    expect(create).toHaveBeenCalledExactlyOnceWith(list, expect.objectContaining({ notes }));
    expect(patch).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(metadata).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(editorChanged(draft)).toBe(false);
  });
});

describe('saving reordered subtasks', () => {
  function siblings() {
    const fixture = setup();
    const tasks = ['a', 'b', 'c', 'd'].map(id => ({ ...child, id, position: id, etag: id + '1' }));
    fixture.store.replaceAll([list, other], [parent, ...tasks]);
    fixture.draft.subtasks = tasks.map(taskDraft);
    const ids = () => fixture.store.getTaskTree()[0]!.subtasks.map(row => row.id);
    return { ...fixture, tasks, ids, rows: fixture.draft.subtasks };
  }

  it('uses the verified versions when siblings were renumbered before saving', async () => {
    const { draft, rows, service, get, remove, ids } = siblings();
    for (const row of rows.slice(0, 3)) row.deleted = true;
    get.mockImplementation(async row => row.parent
      ? { ...row, position: 'new-' + row.id, etag: row.id + '2', updated: '2026-12-28T10:00:00Z' }
      : row);
    await service.save(draft);
    expect(remove.mock.calls.map(([target]) => [target.taskId, target.etag])).toEqual([
      ['a', 'a2'], ['b', 'b2'], ['c', 'c2'],
    ]);
    expect(ids()).toEqual(['d']);
    expect(editorChanged(draft)).toBe(false);
  });

  it('resumes a partially saved deletion without repeating the first successful DELETE', async () => {
    const { draft, rows, service, get, remove, ids } = siblings();
    for (const row of rows.slice(0, 3)) row.deleted = true;
    remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new RepositoryError('stale version', 'CONFLICT'));
    await expect(service.save(draft)).rejects.toMatchObject({
      name: 'EditorConflictError', message: t('task.delete.subtaskConflict'),
    });
    expect(ids()).toEqual(['b', 'c', 'd']);
    expect(draft.subtasks.filter(row => row.deleted).map(row => row.original?.id)).toEqual(['b', 'c']);
    get.mockImplementation(async row => row.parent ? { ...row, position: 'new-' + row.id, etag: row.id + '2' } : row);
    await service.save(draft);
    expect(remove.mock.calls.map(([target]) => target.etag)).toEqual(['a1', 'b1', 'b2', 'c2']);
    expect(ids()).toEqual(['d']);
  });

  it.each([
    { from: 3, to: 0, after: undefined, position: '0', expected: ['d', 'a', 'b', 'c'] },
    { from: 0, to: 3, after: 'd', position: 'e', expected: ['b', 'c', 'd', 'a'] },
  ])('moves one row from $from to $to without writing unmodified fields', async ({ from, to, after, position, expected }) => {
    const { draft, service, tasks, rows, reposition, patch, insert, remove, ids, get } = siblings();
    moveSubtask(rows, rows[from]!, rows[to]!);
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    const moved = { ...tasks[from]!, position, etag: 'after-move' };
    reposition.mockResolvedValueOnce(moved);
    await service.save(draft);
    expect(reposition).toHaveBeenCalledExactlyOnceWith(tasks[from], after);
    expect(patch).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(ids()).toEqual(expected);
    expect(rows[to]?.original).toEqual(moved);
    expect(editorChanged(draft)).toBe(false);
    get.mockClear();
    await service.save(draft);
    expect(get).not.toHaveBeenCalled();
    expect(reposition).toHaveBeenCalledOnce();
  });

  it('uses the confirmed insert ID and edited ETag, ignoring a deleted sibling', async () => {
    const { draft, service, tasks, rows, reposition, patch, insert, remove, ids } = siblings();
    const fresh = { ...newSubtask(list.id), title: 'New' };
    rows[1]!.deleted = true;
    rows[3]!.title = 'Revised';
    rows.splice(1, 0, fresh);
    moveSubtask(rows, rows[4]!, rows[3]!);
    const revised = { ...tasks[3]!, title: 'Revised', etag: 'd2' };
    patch.mockResolvedValueOnce(revised);
    insert.mockResolvedValueOnce({ ...child, title: 'New', id: 'new', position: 'aa' });
    reposition.mockResolvedValueOnce({ ...revised, position: 'ab', etag: 'd3' });
    await service.save(draft);
    expect(insert.mock.calls[0]?.[4]).toBe('a');
    expect(reposition).toHaveBeenCalledExactlyOnceWith(revised, 'new');
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      listId: list.id, taskId: 'b', etag: 'b1', subtask: true, fingerprint: expect.any(String),
    });
    expect(ids()).toEqual(['a', 'new', 'd', 'c']);
    expect(editorChanged(draft)).toBe(false);
  });

  it('resumes after the last confirmed move and keeps the remaining order dirty', async () => {
    const { draft, rows, tasks, service, reposition, ids } = siblings();
    moveSubtask(rows, rows[3]!, rows[0]!);
    moveSubtask(rows, rows[3]!, rows[1]!);
    reposition.mockResolvedValueOnce({ ...tasks[3]!, position: '0', etag: 'd2' })
      .mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR'))
      .mockResolvedValueOnce({ ...tasks[2]!, position: '1', etag: 'c2' });
    await expect(service.save(draft)).rejects.toThrow(t('editor.saveFailed'));
    expect(ids()).toEqual(['d', 'a', 'b', 'c']);
    expect(editorChanged(draft)).toBe(true);
    await service.save(draft);
    expect(reposition.mock.calls.map(([task, after]) => [task.id, after])).toEqual([
      ['d', undefined], ['c', 'd'], ['c', 'd'],
    ]);
    expect(ids()).toEqual(['d', 'c', 'a', 'b']);
    expect(editorChanged(draft)).toBe(false);
  });

  it('detects an anchor moved by another tab before saving the parent or reordering', async () => {
    const { draft, rows, service, get, patch, reposition } = siblings();
    draft.task.title = 'Revised';
    moveSubtask(rows, rows[0]!, rows[3]!);
    get.mockImplementation(async task => task.id === 'd' ? { ...task, position: '0' } : task);
    await expect(service.save(draft)).rejects.toThrow(EditorConflictError);
    expect(patch).not.toHaveBeenCalled();
    expect(reposition).not.toHaveBeenCalled();
    expect(editorChanged(draft)).toBe(true);
  });

  it('moves completed siblings in the original list before transferring the parent and its children', async () => {
    const { draft, tasks, service, reposition, move, store, ids } = siblings();
    for (const task of tasks.slice(1)) task.status = 'completed';
    draft.subtasks = tasks.map(taskDraft);
    draft.task.listId = other.id;
    moveSubtask(draft.subtasks, draft.subtasks[3]!, draft.subtasks[1]!);
    reposition.mockResolvedValueOnce({ ...tasks[3]!, position: 'aa', etag: 'd2' });
    move.mockResolvedValueOnce({ ...parent, listId: other.id, listTitle: other.title, id: 'moved' });
    await service.save(draft);
    expect(reposition).toHaveBeenCalledExactlyOnceWith(tasks[3], 'a');
    expect(reposition).toHaveBeenCalledBefore(move);
    expect(ids()).toEqual(['a', 'd', 'b', 'c']);
    expect(store.getTaskById(other.id, 'd')).toMatchObject({ status: 'completed', parent: 'moved' });
    expect(editorChanged(draft)).toBe(false);
  });

  it('does not reinsert a subtask deleted elsewhere during a move', async () => {
    const { draft, rows, service, store, reposition, ids } = siblings();
    moveSubtask(rows, rows[0]!, rows[3]!);
    reposition.mockImplementationOnce(async task => {
      store.removeTask(task.listId, task.id);
      return { ...task, position: 'e' };
    });
    await expect(service.save(draft)).rejects.toThrow(EditorConflictError);
    expect(ids()).toEqual(['b', 'c', 'd']);
  });
});

describe('TaskEditorService', () => {
  it('writes only changed fields, preserving untouched Markdown and tag directives', async () => {
    const { service, draft, get, patch, store } = setup();
    await service.save(draft);
    expect(get).not.toHaveBeenCalled();
    draft.task.title = 'Revised';
    draft.task.due = '';
    const updated = { ...parent, title: 'Revised', due: undefined, etag: '"p2"' };
    patch.mockResolvedValueOnce(updated);
    await service.save(draft);
    expect(get).not.toHaveBeenCalled();
    expect(patch).toHaveBeenCalledExactlyOnceWith('l1', 'Home', 'p', { title: 'Revised', due: null }, '"p1"');
    expect(store.getTaskById('l1', 'p')).toEqual(updated);
    expect(editorChanged(draft)).toBe(false);
  });

  it('saves Markdown and tags together, then moves the family with the new ETag and parent ID', async () => {
    const { service, draft, patch, move, store } = setup();
    draft.task.description = '**text**  \nnext';
    draft.task.tags = ['new'];
    draft.task.listId = other.id;
    const notes = '**text**  \nnext\n:tags:new';
    const updated = { ...parent, notes, tags: ['new'], etag: '"p2"' };
    patch.mockResolvedValueOnce(updated);
    move.mockResolvedValueOnce({ ...updated, id: 'moved', listId: other.id, listTitle: other.title });
    await service.save(draft);
    expect(patch).toHaveBeenCalledExactlyOnceWith('l1', 'Home', 'p', { notes }, '"p1"');
    expect(move).toHaveBeenCalledExactlyOnceWith('l1', 'p', other, '"p2"');
    expect(store.getTaskById('l2', 's')?.parent).toBe('moved');
    expect(draft.subtasks[0]?.original).toMatchObject({ listId: 'l2', parent: 'moved' });
    expect(store.getTaskById('l1', 'p')).toBeUndefined();
    expect(editorChanged(draft)).toBe(false);
  });

  it('preserves literal tag text in a directly opened subtask', async () => {
    const { service, patch, store } = setup();
    const task = taskDraft(child);
    task.description = ':tags:literal';
    task.due = '2027-03-14';
    const due = '2027-03-14T00:00:00.000Z';
    patch.mockResolvedValueOnce({ ...child, notes: task.description, due });
    await service.save({ task, subtasks: [] });
    expect(patch).toHaveBeenCalledExactlyOnceWith('l1', 'Home', 's', { notes: ':tags:literal', due }, '"s1"');
    expect(store.getTaskById('l1', 's')?.tags).toEqual([]);
  });

  it.each([
    { title: 'Edited elsewhere' }, { notes: 'New notes' }, { parent: 'new parent' },
    { listId: other.id }, { due: '2026-12-31T00:00:00Z' }, { deadline: '2026-12-31' },
    { status: 'completed' as const }, { completed: '2026-12-26T14:00:00Z' },
  ])('detects a concurrent subtask edit before any destructive action or star click (%o)', async change => {
    const { service, draft, get, patch, remove, star } = setup();
    draft.task.starred = true;
    draft.task.title = 'Changed';
    draft.subtasks[0]!.deleted = true;
    get.mockResolvedValueOnce(parent).mockResolvedValueOnce({ ...child, etag: '"s2"', ...change });
    await expect(service.save(draft)).rejects.toMatchObject({
      name: 'EditorConflictError', message: t('task.delete.subtaskConflict'),
    });
    expect(star).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(draft.task.title).toBe('Changed');
  });

  it('treats failed conditional writes as conflicts without publishing the unconfirmed edit', async () => {
    const { service, draft, patch, store } = setup();
    draft.task.title = 'Draft title';
    patch.mockRejectedValueOnce(new RepositoryError('412', 'CONFLICT'));
    await expect(service.save(draft)).rejects.toThrow(EditorConflictError);
    expect(draft.task.original).toEqual(parent);
    expect(store.getTaskById('l1', 'p')).toEqual(parent);
    expect(editorChanged(draft)).toBe(true);
  });

  it('checks content and acquires a fresh ETag when the local snapshot has none', async () => {
    const { service, draft, get, patch } = setup();
    draft.task.original = { ...parent, etag: undefined };
    draft.task.title = 'Edited';
    get.mockResolvedValueOnce({ ...parent, notes: 'Different' }).mockResolvedValueOnce(parent);
    await expect(service.save(draft)).rejects.toThrow(EditorConflictError);
    expect(patch).not.toHaveBeenCalled();
    patch.mockResolvedValueOnce({ ...parent, title: 'Edited' });
    await service.save(draft);
    expect(patch).toHaveBeenCalledExactlyOnceWith('l1', 'Home', 'p', { title: 'Edited' }, '"p1"');
  });

  it('keeps an unavailable star and unsubmitted API edits pending', async () => {
    const { service, draft, star, patch, store } = setup();
    draft.task.starred = true;
    draft.task.title = 'Edited';
    star.mockReturnValueOnce({ ok: false, reason: 'No button' });
    await expect(service.save(draft)).rejects.toThrow('No button');
    expect(patch).not.toHaveBeenCalled();
    expect(draft.task.original).toEqual(parent);
    expect(store.getTaskById(list.id, parent.id)?.starred).toBe(false);
  });

  it('retries only the outstanding completion after a successful star, edit and insert', async () => {
    const { service, draft, insert, patch, star, store } = setup();
    draft.task.title = 'Edited';
    draft.task.starred = true;
    const row = newSubtask(list.id);
    row.title = 'New';
    row.status = 'completed';
    draft.subtasks.push(row);
    const created = { ...child, title: 'New', id: 'new', etag: '"n1"' };
    insert.mockResolvedValueOnce(created);
    patch.mockResolvedValueOnce({ ...parent, title: 'Edited', starred: true, etag: '"p2"' })
      .mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR'))
      .mockResolvedValueOnce({ ...created, status: 'completed' });
    await expect(service.save(draft)).rejects.toThrow();
    expect(row.original).toEqual(created);
    expect(store.getTaskById('l1', 'new')?.status).toBe('needsAction');
    await service.save(draft);
    expect(star).toHaveBeenCalledExactlyOnceWith(parent, true);
    expect(insert).toHaveBeenCalledOnce();
    expect(patch.mock.calls.map(call => call[2])).toEqual(['p', 'new', 'new']);
    expect(store.getTaskById('l1', 'new')?.status).toBe('completed');
    expect(editorChanged(draft)).toBe(false);
  });

  it('checks for a created child after a lost response before retrying a POST', async () => {
    const { service, draft, insert, store } = setup();
    draft.subtasks.push({ ...newSubtask(list.id), title: 'New' });
    insert.mockRejectedValueOnce(new RepositoryError('network interrupted', 'API_ERROR'));
    await expect(service.save(draft)).rejects.toThrow();
    store.upsertTask({ ...child, title: 'New', id: 'appeared' });
    await expect(service.save(draft)).rejects.toThrow(EditorConflictError);
    expect(insert).toHaveBeenCalledOnce();
  });

  it('does not repeat a successful deletion if the move failed', async () => {
    const { service, draft, move, remove, store } = setup();
    draft.subtasks[0]!.deleted = true;
    draft.task.listId = other.id;
    move.mockRejectedValueOnce(new RepositoryError('offline', 'API_ERROR'))
      .mockResolvedValueOnce({ ...parent, listId: other.id, listTitle: other.title });
    await expect(service.save(draft)).rejects.toThrow();
    expect(draft.subtasks).toHaveLength(0);
    expect(store.getTaskById('l1', 's')).toBeUndefined();
    expect(store.getTaskById('l1', 'p')).toEqual(parent);
    await service.save(draft);
    expect(remove).toHaveBeenCalledExactlyOnceWith({
      listId: 'l1', taskId: 's', etag: '"s1"', subtask: true, fingerprint: expect.any(String),
    });
    expect(move).toHaveBeenCalledTimes(2);
    expect(editorChanged(draft)).toBe(false);
  });
});
