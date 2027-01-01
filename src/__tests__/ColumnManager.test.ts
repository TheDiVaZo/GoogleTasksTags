import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskMutationService } from '../data/TaskMutationService';
import { TaskRepository } from '../data/TaskRepository';
import { TaskStore } from '../data/TaskStore';
import { t } from '../i18n/i18n';
import { DomBridge } from '../integration/DomBridge';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';
import type { BackgroundRequest, BackgroundResponse } from '../shared/messages';
import type { GoogleTaskList } from '../shared/types';
import { ColumnManager } from '../ui/ColumnManager';

const domId = '1234567890abcdef';
const list = { id: btoa(domId).replace(/=+$/, ''), title: 'Project', isDefault: false };
const preview = { kind: 'confirm', title: list.title, count: 18, confirmation: 'token' };

class Part extends EventTarget {
  children: Part[] = [];
  textContent = '';
  append(...nodes: Part[]) { this.children.push(...nodes); }
  showModal() {}
  setAttribute() {}
  close() {}
  remove() {}
}

function setup() {
  const body = new Part();
  vi.stubGlobal('HTMLElement', Part);
  vi.stubGlobal('document', { body, createElement: () => new Part() });
  const requests: BackgroundRequest[] = [];
  const replies: ((value: BackgroundResponse) => void)[] = [];
  const sendMessage = (message: BackgroundRequest, reply: (value: BackgroundResponse) => void) => {
    requests.push(message);
    replies.push(reply);
  };
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
  const store = new TaskStore();
  const changed = vi.fn();
  const repository = new TaskRepository(store, new DomBridge(), changed);
  const theme = new ThemeAdapter();
  vi.spyOn(theme, 'attach').mockReturnValue(() => {});
  const notify = vi.fn();
  const columns = new ColumnManager(repository, new TaskMutationService(repository, store), theme, notify);
  const active = vi.fn(() => true);
  const remove = (cached?: GoogleTaskList) => columns.changeNativeList(domId, list.title, null, cached, active);
  const reply = async (index: number, data: unknown) => {
    await vi.waitFor(() => expect(replies[index]).toBeDefined(), { interval: 1 });
    replies[index]!({ ok: true, data });
  };
  const confirm = async (accept: boolean) => {
    await vi.waitFor(() => expect(body.children).toHaveLength(1), { interval: 1 });
    const [title, description, actions] = body.children[0]!.children;
    expect(title!.textContent).toBe(t('column.deleteListTitle', { title: list.title }));
    expect(description!.textContent).toBe(t('column.deleteListText', { count: preview.count }));
    actions!.children[accept ? 1 : 0]!.dispatchEvent(new Event('click'));
  };
  return { requests, replies, reply, remove, confirm, active, changed, notify, columns, body };
}

describe('native column actions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('times the preview and deletion independently of user delay, propagating only trace IDs', async () => {
    const { requests, reply, remove, confirm, body } = setup();
    const events: LogEntry[] = [];
    const disconnect = logger.connect(entry => events.push(entry), 'content');
    let ms = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ms);
    try {
      const pending = remove(list);
      ms = 1001;
      await reply(0, preview);
      await vi.waitFor(() => expect(body.children).toHaveLength(1), { interval: 1 });
      const shown = events.find(event => event.stage === 'finish')!;
      expect(shown).toMatchObject({
        operation: 'column.confirm', level: 'WARN', slow: true, source: 'native', count: 18, durationMs: 1001,
      });
      expect(requests[0]).toMatchObject({ traceId: shown.id });
      ms = 70_000;
      await confirm(true);
      await vi.waitFor(() => expect(requests).toHaveLength(2), { interval: 1 });
      ms += 45;
      await reply(1, { kind: 'done' });
      await pending;
      const result = events.at(-1)!;
      expect(result).toMatchObject({ operation: 'column.delete', stage: 'finish', durationMs: 45, level: 'INFO' });
      expect(requests[1]).toMatchObject({ traceId: result.id });
      expect(result.id).toBe(shown.id);
      expect(JSON.stringify(events)).not.toMatch(/Project|token|1234567890abcdef/);
    } finally {
      clock.mockRestore();
      disconnect();
    }
  });

  it('logs tag operation failures without the names or raw service error', async () => {
    const { requests, replies, columns } = setup();
    const events: LogEntry[] = [];
    const disconnect = logger.connect(entry => events.push(entry), 'content');
    try {
      const pending = columns.change({ kind: 'tag', title: 'privateTag' }, 'renamed');
      await vi.waitFor(() => expect(requests).toHaveLength(1), { interval: 1 });
      replies[0]!({ ok: false, code: 'API_ERROR', error: 'private error' });
      await pending;
      expect(events.at(-1)).toMatchObject({ operation: 'tag.change', stage: 'failed', level: 'ERROR' });
      expect(requests[0]).toMatchObject({ traceId: events[0]!.id });
      expect(JSON.stringify(events)).not.toMatch(/private|renamed/);
    } finally {
      disconnect();
    }
  });

  it('previews a known list directly, without refreshing tasks, and never deletes on cancel', async () => {
    const { requests, reply, remove, confirm, changed } = setup();
    const pending = remove(list);
    await reply(0, preview);
    await confirm(false);
    await pending;
    expect(requests).toEqual([{ type: 'DELETE_TASK_LIST', listId: list.id, confirmation: undefined }]);
    expect(changed).not.toHaveBeenCalled();
  });

  it('locks before resolving a cold list and only hides it after a confirmed delete', async () => {
    const { requests, reply, remove, confirm, changed, notify } = setup();
    const pending = remove();
    await remove();
    expect(requests).toEqual([{ type: 'FETCH_TASK_LISTS' }]);
    expect(notify).toHaveBeenCalledWith(t('column.busy'));
    await reply(0, [{ ...list, id: 'other' }, list]);
    await reply(1, preview);
    await confirm(true);
    expect(changed).not.toHaveBeenCalled();
    await reply(2, { kind: 'done' });
    await pending;
    expect(requests.slice(1)).toEqual([
      { type: 'DELETE_TASK_LIST', listId: list.id, confirmation: undefined },
      { type: 'DELETE_TASK_LIST', listId: list.id, confirmation: 'token' },
    ]);
    expect(changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(list), null);
    expect(notify).toHaveBeenLastCalledWith(t('column.listDeleted'));
  });

  it.each([
    { lists: [{ ...list, id: 'another' }] },
    { lists: [{ ...list, title: 'Other' }] },
    { lists: [list, { ...list, id: domId }] },
    { lists: [{ ...list, isDefault: true }] },
    { lists: [{ ...list, isDefault: undefined }] },
  ])('rejects changed, ambiguous or protected lists ($lists)', async ({ lists }) => {
    const { remove, requests, reply, notify } = setup();
    const pending = remove({ ...list, isDefault: undefined });
    await reply(0, lists);
    await pending;
    expect(requests).toEqual([{ type: 'FETCH_TASK_LISTS' }]);
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('does not confirm a stale heading after Google has renamed the cached list', async () => {
    const { remove, requests, reply, notify, body } = setup();
    const pending = remove(list);
    await reply(0, { ...preview, title: 'Other' });
    await pending;
    expect(requests).toHaveLength(1);
    expect(body.children).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith(t('column.listChanged'), 'error');
  });

  it('renames a list before tasks load using just the current list metadata', async () => {
    const { requests, columns, reply, active, changed } = setup();
    const cached = { ...list, title: 'Earlier name' };
    const pending = columns.changeNativeList(domId, list.title, 'New', cached, active);
    await reply(0, [list]);
    await reply(1, { ...list, title: 'New' });
    await pending;
    expect(requests).toEqual([
      { type: 'FETCH_TASK_LISTS' },
      { type: 'RENAME_TASK_LIST', listId: list.id, title: list.title, nextTitle: 'New' },
    ]);
    expect(changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(list), 'New');
  });

  it('retries the list metadata after sign-in and stops when the user has left the board', async () => {
    const { requests, replies, remove, reply, active, body } = setup();
    const pending = remove();
    replies[0]!({ ok: false, code: 'AUTH_REQUIRED', error: 'Auth' });
    await reply(1, { authenticated: true });
    await reply(2, [list]);
    active.mockReturnValue(false);
    await pending;
    expect(requests.map(r => r.type)).toEqual(['FETCH_TASK_LISTS', 'AUTH_SIGN_IN', 'FETCH_TASK_LISTS']);
    expect(body.children).toHaveLength(0);
  });
});
