import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskService } from '../data/TaskService';
import { t } from '../i18n/i18n';
import { type TaskItem, V1_TASK_CAPABILITIES } from '../shared/types';
import { TaskCard } from '../ui/TaskCard';

class Part extends EventTarget {
  className = '';
  title = '';
  dataset = {};
  attrs = new Map<string, string>();
  children: Part[] = [];
  classList = { add: (name: string) => { this.className += ' ' + name; } };
  appendChild(child: Part) { this.children.push(child); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  click() { this.dispatchEvent(new Event('click')); }
}

function renderCard(canEditTitle = true) {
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
  const onEdit = vi.fn();
  new TaskCard({
    columnKey: 'work', node: { task, subtasks: [child] }, capabilities: { ...V1_TASK_CAPABILITIES, canEditTitle },
    highlightQuery: '', forceExpandSubtasks: false, showListBadge: false, showTags: false,
    availableLists: [], availableTags: [], taskService: {} as TaskService, onEdit, onNotify: vi.fn(),
  }).render();
  const editors = parts.filter(part => part.className === 'gtt-task-actions')
    .map(row => row.children.filter(button => /\bgtt-(open-parent|edit)-btn\b/.test(button.className)));
  return { editors, task, child, onEdit };
}

afterEach(() => vi.unstubAllGlobals());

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
