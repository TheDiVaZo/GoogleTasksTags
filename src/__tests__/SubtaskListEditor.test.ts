import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newSubtask, newTask } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import { addDaysYmd, formatDueDate } from '../ui/dateUtils';
import { SubtaskListEditor } from '../ui/editor/SubtaskListEditor';
import * as reorder from '../ui/tabReorder';

class Part extends EventTarget {
  constructor(readonly tag: string) { super(); }
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  disabled = false;
  value = '';
  parentElement?: Part;
  children: Part[] = [];
  className = '';
  classList = {
    add: (name: string) => { this.className += ' ' + name; },
    toggle: (name: string, on: boolean) => { if (on) this.classList.add(name); },
  };
  dateTime = '';
  private text = '';
  set textContent(value: string) { this.text = value; }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
    if (name === 'datetime') this.dateTime = value;
  }
  append(...parts: Part[]) {
    for (const part of parts) part.parentElement = this;
    this.children.push(...parts);
  }
  querySelectorAll(selector: string) {
    return this.children.flatMap(row => row.children.filter(part => part.attrs.has(selector.slice(1, -1))));
  }
  querySelector(selector: string) { return this.children.find(child => child.className === selector.slice(1)); }
  insertBefore(child: Part, before?: Part) {
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
  }
  appendChild(part: Part) { this.append(part); }
  prepend(part: Part) { this.children.unshift(part); }
  replaceChildren(...parts: Part[]) { this.children = parts; }
  click() { this.dispatchEvent(new Event('click')); }
}

function render(due = '') {
  vi.stubGlobal('document', {
    createElement: (tag: string) => new Part(tag),
    createElementNS: (_ns: string, tag: string) => new Part(tag),
  });
  const child = { ...newSubtask('work'), title: 'Send report', due };
  const edit = vi.fn();
  const change = vi.fn();
  const items = [child];
  const bind = vi.spyOn(reorder, 'bindSubtaskReorder');
  const editor = new SubtaskListEditor(items, newTask('work'), edit, change);
  const move = bind.mock.calls[0]![1];
  bind.mockRestore();
  const section = editor.element as unknown as Part;
  const rows = section.children.find(node => node.className === 'gtt-editor-rows')!;
  const input = section.children.find(node => node.className === 'gtt-editor-add')!.children.at(-1)!;
  const allRows = () => rows.children.filter(node => node.className.includes('gtt-editor-row'));
  const row = () => allRows()[0]!.children;
  const date = () => row().find(node => node.tag === 'time');
  return { editor, child, row, date, edit, change, move, input, items, allRows };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('subtask due dates in the parent editor', () => {
  it('places a read-only date between the title and the edit and delete buttons', () => {
    const { row, date, child, edit, change } = render(addDaysYmd(1));
    expect(row().map(node => node.tag)).toEqual(['button', 'button', 'input', 'time', 'button', 'button']);
    expect(date()).toMatchObject({ dateTime: child.due, textContent: t('date.tomorrow') });
    date()!.click();
    expect(edit).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    row().at(-2)!.click();
    expect(edit).toHaveBeenCalledExactlyOnceWith(child);
    row().at(-1)!.click();
    expect(child.deleted).toBe(true);
    expect(date()).toBeUndefined();
    row().at(-1)!.click();
    expect(date()?.dateTime).toBe(child.due);
  });

  it('shows the latest draft date after adding, changing or clearing it', () => {
    const { editor, child, row, date } = render();
    expect(row().map(node => node.tag)).toEqual(['button', 'button', 'input', 'button', 'button']);
    child.due = addDaysYmd(0);
    editor.refresh();
    expect(date()?.textContent).toBe(t('date.today'));
    expect(date()?.className).toContain('gtt-due-today');
    child.due = addDaysYmd(30);
    editor.refresh();
    expect(date()).toMatchObject({ dateTime: child.due, textContent: formatDueDate(child.due)!.label });
    expect(date()?.className).not.toContain('gtt-due-today');
    child.due = '';
    editor.refresh();
    expect(date()).toBeUndefined();
  });

  it('keeps the date but removes overdue highlighting after completion', () => {
    const { row, date } = render(addDaysYmd(-1));
    expect(date()?.className).toContain('gtt-due-overdue');
    row()[1]!.click();
    expect(date()?.textContent).toBe(t('date.yesterday'));
    expect(date()?.className).not.toContain('gtt-due-overdue');
  });

  it('distinguishes scheduled dates and deadlines, even when both fall on the same day', () => {
    const { editor, child, row } = render(addDaysYmd(0));
    const dates = () => row().filter(part => part.tag === 'time');
    child.deadline = child.due;
    editor.refresh();
    expect(dates().map(part => part.attrs.get('data-date-field'))).toEqual(['due', 'deadline']);
    expect(dates()[0]!.attrs.get('aria-label')).toContain(t('board.field.due'));
    expect(dates()[1]!.attrs.get('aria-label')).toContain(t('board.field.deadline'));
    expect(dates().every(part => part.className.includes('gtt-due-today'))).toBe(true);

    child.deadline = addDaysYmd(-1);
    editor.refresh();
    expect(dates()[0]!.className).toContain('gtt-due-today');
    expect(dates()[1]!.className).toContain('gtt-due-overdue');
    row()[1]!.click();
    expect(dates().map(part => part.className)).toEqual(['gtt-due-chip', 'gtt-due-chip']);
    child.due = '';
    editor.refresh();
    expect(dates().map(part => part.dateTime)).toEqual([child.deadline]);
  });
});

describe('subtask reordering in the parent editor', () => {
  it('moves same-titled new drafts by identity, keeping dates, labels and edit actions on the right draft', () => {
    const { editor, items, child, move, input, row, date, allRows, edit, change } = render(addDaysYmd(1));
    const grip = row()[0]!;
    expect(grip.disabled).toBe(true);
    input.value = child.title;
    editor.flush();
    expect(grip.disabled).toBe(false);
    const ids = () => allRows().map(part => part.dataset.gttSubtask!);
    const [first, second] = ids();
    expect(second).not.toBe(first);
    change.mockClear();
    move(second!, first!);
    expect(ids()).toEqual([second, first]);
    expect(items[1]).toBe(child);
    expect(date()).toBeUndefined();
    row().at(-2)!.click();
    expect(edit.mock.calls[0]![0]).toBe(items[0]);
    move(first!, second!);
    expect(change).toHaveBeenCalledTimes(2);
    expect(date()?.dateTime).toBe(child.due);
    const title = row()[2]!;
    title.value = 'Updated';
    title.dispatchEvent(new Event('input'));
    expect(row()[0]!.attrs.get('aria-label')).toBe(t('editor.moveSubtask', { title: 'Updated' }));
  });

  it('only enables grips for groups with at least two kept drafts and skips deleted rows', () => {
    const { editor, items, move, row, allRows, change } = render();
    const done = { ...newSubtask('work'), status: 'completed' as const };
    items.push({ ...newSubtask('work'), deleted: true }, done, { ...done });
    editor.refresh();
    const disabled = () => allRows().map(part => part.children[0]!.disabled);
    expect(disabled()).toEqual([true, true, false, false]);
    const [active, deleted, a, b] = allRows();
    expect(deleted!.dataset.gttSubtask).toBeUndefined();
    move(a!.dataset.gttSubtask!, active!.dataset.gttSubtask!);
    expect(change).not.toHaveBeenCalled();
    move(a!.dataset.gttSubtask!, b!.dataset.gttSubtask!);
    expect(change).toHaveBeenCalledOnce();
    expect(items.at(-1)).toBe(done);
    allRows()[1]!.children.at(-1)!.click();
    expect(disabled()).toEqual([false, false, false, false]);
    row()[1]!.click();
    expect(disabled()).toEqual([true, false, false, false]);
  });
});
