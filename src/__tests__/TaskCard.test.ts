import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskService } from '../data/TaskService';
import { t } from '../i18n/i18n';
import { type TaskItem, V1_TASK_CAPABILITIES } from '../shared/types';
import { TaskCard } from '../ui/TaskCard';
import { SubtaskFolds } from '../ui/SubtaskFolds';

class Part extends EventTarget {
  className = '';
  title = '';
  id = '';
  hidden = false;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: Part[] = [];
  classList = { add: (name: string) => { this.className += ' ' + name; } };
  appendChild(child: Part) { this.children.push(child); }
  append(...children: Part[]) { this.children.push(...children); }
  get childElementCount() { return this.children.length; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  click() { this.dispatchEvent(new Event('click')); }
  focus() {}
}

function renderCard(canEditTitle = true, count = 1, subtaskFolds = new SubtaskFolds()) {
  const parts: Part[] = [];
  const createElement = () => {
    const part = new Part();
    parts.push(part);
    return part;
  };
  vi.stubGlobal('document', {
    createElement, createElementNS: createElement, createDocumentFragment: createElement, createTextNode: createElement,
  });
  const task: TaskItem = {
    id: 'parent', title: 'Plan', listId: 'work', listTitle: 'Work', notes: '', displayNotes: '',
    status: 'needsAction', starred: false, tags: [], position: '1',
  };
  const child: TaskItem = { ...task, id: 'child', parent: task.id, title: 'Draft', status: 'completed' };
  const subtasks = Array.from({ length: count }, (_, i) => i ? { ...task, id: 's' + i, parent: task.id } : child);
  const onEdit = vi.fn();
  new TaskCard({
    columnKey: 'work', node: { task, subtasks }, capabilities: { ...V1_TASK_CAPABILITIES, canEditTitle },
    highlightQuery: '', forceExpandSubtasks: false, subtaskFolds, showListBadge: false, showTags: false,
    availableLists: [], availableTags: [], taskService: {} as TaskService, onEdit, onNotify: vi.fn(),
  }).render();
  const editors = parts.filter(part => part.className === 'gtt-task-actions')
    .map(row => row.children.filter(button => /\bgtt-(open-parent|edit)-btn\b/.test(button.className)));
  const fold = parts.find(part => part.className === 'gtt-subtask-toggle');
  const list = parts.find(part => part.className === 'gtt-subtasks-list');
  const grips = () => parts.filter(part => part.dataset.gttSubtaskGrip);
  return { editors, task, child, onEdit, fold, list, grips, parts };
}

afterEach(() => vi.unstubAllGlobals());

describe('subtasks on a board card', () => {
  it('only shows applicable controls for zero or one subtask', () => {
    expect(renderCard(true, 0).fold).toBeUndefined();
    const { fold, list, grips } = renderCard();
    expect(fold?.attrs.get('aria-controls')).toBe(list?.id);
    expect(grips()).toHaveLength(0);
    fold!.click();
    expect(list?.hidden).toBe(true);
    expect(fold?.attrs.get('aria-expanded')).toBe('false');
    fold!.click();
    expect(list?.hidden).toBe(false);
    expect(list?.childElementCount).toBe(1);
  });

  it('marks completed and active rows as movable and reports progress even when collapsed', () => {
    const { fold, list, grips } = renderCard(true, 3);
    expect(fold?.attrs.get('aria-expanded')).toBe('true');
    expect(fold?.title).toBe(t('task.subtask.collapse', { done: 1, total: 3 }));
    expect(list?.children.map(row => row.dataset.gttSubtask)).toEqual(['child', 's1', 's2']);
    expect(grips().map(grip => grip.attrs.get('aria-keyshortcuts'))).toEqual(Array(3).fill('ArrowUp ArrowDown'));
    fold!.click();
    expect(fold?.attrs.get('aria-label')).toBe(t('task.subtask.expand', { done: 1, total: 3 }));
  });

  it('renders folded rows on demand when adding a subtask after a redraw', () => {
    const folds = new SubtaskFolds();
    renderCard(true, 2, folds).fold!.click();
    const { list, parts, grips } = renderCard(true, 2, folds);
    expect(list?.hidden).toBe(true);
    expect(list?.childElementCount).toBe(0);
    parts.find(part => part.title === t('task.subtask.add'))!.click();
    expect(list?.hidden).toBe(false);
    expect(grips()).toHaveLength(2);
  });
});

describe('task card editor actions', () => {
  it('places the parent shortcut next to the subtask pencil and keeps both pencils independent', () => {
    const { editors, task, child, onEdit } = renderCard();
    expect(editors.map(row => row.map(button => button.title))).toEqual([
      [t('editor.editTask')], [t('editor.openParent'), t('editor.editSubtask')],
    ]);
    const parentEdit = editors[0]![0]!;
    const shortcut = editors[1]![0]!;
    const childEdit = editors[1]![1]!;
    expect(shortcut.attrs.get('aria-label')).toBe(t('editor.openParent'));
    expect(shortcut.attrs.get('aria-haspopup')).toBe('dialog');
    shortcut.click();
    childEdit.click();
    parentEdit.click();
    expect(onEdit.mock.calls).toEqual([[child, shortcut, 'parent'], [child, childEdit], [task, parentEdit]]);
  });

  it('omits both actions when editing is unavailable', () => {
    expect(renderCard(false).editors).toEqual([[], []]);
  });
});
