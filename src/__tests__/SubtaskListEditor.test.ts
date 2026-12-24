import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newSubtask, newTask } from '../domain/TaskEditorDraft';
import { t } from '../i18n/i18n';
import { addDaysYmd, formatDueDate } from '../ui/dateUtils';
import { SubtaskListEditor } from '../ui/editor/SubtaskListEditor';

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
  const editor = new SubtaskListEditor(items, newTask('work'), edit, change);
  const section = editor.element as unknown as Part;
  const rows = section.children.find(node => node.className === 'gtt-editor-rows')!;
  const input = section.children.find(node => node.className === 'gtt-editor-add')!.children.at(-1)!;
  const allRows = () => rows.children.filter(node => node.className.includes('gtt-editor-row'));
  const row = () => allRows()[0]!.children;
  const date = () => row().find(node => node.tag === 'time');
  return { editor, child, row, date, edit, change, input, items, allRows };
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
    expect(row().map(node => node.tag)).toEqual(['button', 'input', 'time', 'button', 'button']);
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
    expect(row().map(node => node.tag)).toEqual(['button', 'input', 'button', 'button']);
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
    row()[0]!.click();
    expect(date()?.textContent).toBe(t('date.yesterday'));
    expect(date()?.className).not.toContain('gtt-due-overdue');
  });
});
