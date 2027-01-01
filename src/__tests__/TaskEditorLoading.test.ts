import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorConflictError, TaskEditorService } from '../data/TaskEditorService';
import { TaskMutationService } from '../data/TaskMutationService';
import { TaskRepository } from '../data/TaskRepository';
import { TaskStore } from '../data/TaskStore';
import { newTask } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import { DomBridge } from '../integration/DomBridge';
import { ThemeAdapter } from '../integration/ThemeAdapter';
import { logger } from '../shared/Logger';
import type { LogEntry } from '../shared/LogTypes';
import { TaskEditor } from '../ui/editor/TaskEditor';

// Exercise the real dialog and submit/cancel handlers without rendering field widgets.
vi.mock('../ui/editor/editorLayout', () => ({ fitEditorLayout() {} }));
vi.mock('../ui/editor/TaskProperties', () => ({
  TaskProperties: class { element = new Part(); flush() { return true; } },
}));
vi.mock('../ui/editor/TaskDescriptionEditor', () => ({
  TaskDescriptionEditor: class { element = new Part(); },
}));
vi.mock('../ui/editor/AttachmentPanel', () => ({
  AttachmentPanel: class { element = new Part(); refresh() {} },
}));
vi.mock('../ui/editor/SubtaskListEditor', () => ({
  SubtaskListEditor: class { element = new Part(); refresh() {} flush() {} },
}));

class Part extends EventTarget {
  children: Part[] = [];
  textContent = '';
  isConnected = true;
  classList = { toggle() {} };
  append(...nodes: Part[]) { this.children.push(...nodes); }
  appendChild(node: Part) { this.children.push(node); }
  prepend(...nodes: Part[]) { this.children.unshift(...nodes); }
  replaceChildren(...nodes: Part[]) { this.children = nodes; }
  setSelectionRange() {}
  hasAttribute() { return false; }
  focus() {}
  setAttribute() {}
  showModal = vi.fn();
  close = vi.fn();
  remove() { this.isConnected = false; }
}

function setup() {
  vi.useFakeTimers();
  const body = new Part();
  vi.stubGlobal('HTMLElement', Part);
  vi.stubGlobal('document', { body, createElement: () => new Part(), createElementNS: () => new Part() });
  const theme = new ThemeAdapter();
  vi.spyOn(theme, 'attach').mockReturnValue(() => {});
  const store = new TaskStore();
  const dom = new DomBridge();
  vi.spyOn(dom, 'editorStar').mockReturnValue(undefined);
  const repository = new TaskRepository(store, dom);
  const editor = new TaskEditor(store, repository, dom, theme, () => [],
    new TaskMutationService(repository, store), vi.fn());
  let finish!: (ok: boolean) => void;
  const read = new Promise<boolean>(resolve => { finish = resolve; });
  const trigger = new Part() as unknown as HTMLButtonElement;
  const click = (action: 'submit' | 'cancel') => {
    const footer = body.children.at(-1)!.children.at(-1)!;
    footer.children[action === 'submit' ? 2 : 1]!.dispatchEvent(new Event('click'));
  };
  return { editor, body, read, finish, trigger, click };
}

describe('waiting for a native editor', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not flash a dialog on a fast read', async () => {
    const { editor, body } = setup();
    expect(await editor.waitForTask(Promise.resolve(true))).toBe(true);
    vi.runAllTimers();
    expect(body.children).toHaveLength(0);
  });

  it('allows cancellation before a slow response and leaves the shared read available', async () => {
    const { editor, body, read, finish } = setup();
    const opening = editor.waitForTask(read);
    vi.advanceTimersByTime(200);
    const dialog = body.children[0]!;
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(dialog.children[0]?.textContent).toBe(t('editor.loading'));
    dialog.children[1]!.children[0]!.dispatchEvent(new Event('click'));
    await expect(opening).resolves.toBe(false);
    expect(dialog.close).toHaveBeenCalledOnce();
    finish(true);
    await expect(editor.waitForTask(read)).resolves.toBe(true);
  });

  it('does not open a stale editor on navigation or disposal', async () => {
    const { editor, body, read, finish } = setup();
    const opening = editor.waitForTask(read);
    editor.dispose();
    await expect(opening).resolves.toBe(false);
    vi.runAllTimers();
    finish(true);
    expect(body.children).toHaveLength(0);
  });
});

describe('editor diagnostics', () => {
  const task = {
    id: 'private-id', listId: 'private-list', listTitle: 'private-board', title: 'private-title',
    tags: [], status: 'needsAction' as const, position: '1', starred: false, notes: '', displayNotes: '',
  };
  let disconnect: () => void;
  function record() {
    const fixture = setup();
    const events: LogEntry[] = [];
    disconnect = logger.connect(entry => events.push(entry), 'content');
    return { ...fixture, events };
  }
  afterEach(() => {
    disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('records a slow save separately from time spent in the editor', async () => {
    const { editor, trigger, click, events } = record();
    vi.spyOn(TaskEditorService.prototype, 'save').mockImplementation(() =>
      new Promise(resolve => setTimeout(resolve, 3001)));
    editor.open(task, trigger);
    vi.advanceTimersByTime(15_000);
    click('submit');
    await vi.advanceTimersByTimeAsync(3001);
    expect(events.at(-1)).toMatchObject({
      operation: 'editor.save', stage: 'finish', source: 'editor', durationMs: 3001, level: 'WARN', slow: true,
    });
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('distinguishes conflict, failure and cancellation without recording task or error text', async () => {
    const { editor, trigger, click, events } = record();
    vi.spyOn(TaskEditorService.prototype, 'save').mockRejectedValue(new EditorConflictError('private reason'));
    editor.open(task, trigger);
    click('submit');
    await vi.advanceTimersByTimeAsync(0);
    click('cancel');
    expect(events.filter(event => event.operation === 'editor.save').map(event => event.stage))
      .toEqual(['start', 'requested', 'conflict', 'failed', 'cancelled']);
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('records task creation once, without the draft or saved task', async () => {
    const { editor, trigger, click, events } = record();
    vi.spyOn(TaskEditorService.prototype, 'create').mockResolvedValue(task);
    const created = vi.fn();
    editor.create({ ...newTask(task.listId), title: task.title }, trigger, created);
    click('submit');
    await vi.advanceTimersByTimeAsync(0);
    expect(created).toHaveBeenCalledExactlyOnceWith(task);
    expect(events.filter(entry => entry.stage === 'finish')).toMatchObject([
      { operation: 'editor.create', subtasks: 0, subtask: false },
    ]);
    expect(JSON.stringify(events)).not.toContain('private');
  });
});
