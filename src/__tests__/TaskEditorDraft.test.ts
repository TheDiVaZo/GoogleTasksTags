import { describe, expect, it, vi } from 'vitest';
import {
  copyDraft, editorChanged, importTagDirectives, newSubtask, sameDraft, taskDraft, taskNotes, validateDraft,
} from '../domain/TaskEditorDraft';
import { TagParser } from '../domain/TagParser';
import { DomBridge } from '../integration/DomBridge';
import type { TaskItem } from '../shared/types';

function parent(notes: string): TaskItem {
  return {
    id: 'example', title: 'Review', listId: 'l', listTitle: 'Personal', notes,
    ...TagParser.parse(notes), status: 'needsAction', position: '1', starred: false,
  };
}

describe('Markdown source and task tags', () => {
  it('preserves raw notes byte for byte on metadata edits, including line endings and multiple directives', () => {
    const notes = '  **Bold**  \r\n\r\n:tags:one, two\r\n\r\n\r\n    code  \r\n:tags:one';
    const draft = taskDraft(parent(notes));
    expect(draft.tags).toEqual(['one', 'two']);
    expect(draft.description).toBe('  **Bold**  \n\n\n\n    code  ');
    draft.title = 'Edited';
    expect(taskNotes(draft)).toBe(notes);
  });

  it.each(['', '    code\n', '# Heading\n\n\nText  ', 'a\n\n\nb\n\n', '<b>plain</b>'])(
    'round-trips %j with a separate tag field', source => {
      const draft = taskDraft(parent(source));
      draft.tags.push('work');
      const reopened = taskDraft(parent(taskNotes(draft)));
      expect(reopened.description).toBe(source);
      expect(reopened.tags).toEqual(['work']);
      reopened.tags = [];
      expect(taskNotes(reopened)).toBe(source);
    },
  );

  it('merges pasted directives once, retains invalid text and keeps child descriptions literal', () => {
    const draft = taskDraft(parent(':tags:work'));
    draft.description = 'Intro\n:tags:work,проект\n:tags:bad token,other';
    expect(importTagDirectives(draft)).toBe(true);
    expect(importTagDirectives(draft)).toBe(false);
    expect(draft.tags).toEqual(['work', 'проект', 'other']);
    expect(draft.description).toBe('Intro\n:tags:bad token');
    const child = newSubtask('l');
    child.description = 'More\n:tags:work';
    expect(importTagDirectives(child)).toBe(false);
    expect(taskNotes(child)).toBe(child.description);
  });

  it('isolates nested edits, supports undoing a deletion and ignores discarded new children', () => {
    const task = taskDraft(parent(':tags:tag'));
    const subtask = taskDraft({ ...parent('Text'), parent: 'example', id: 'old' });
    const nested = copyDraft(subtask);
    nested.title = 'Edited';
    const draft = { task, subtasks: [subtask, { ...newSubtask('l'), deleted: true }] };
    expect(sameDraft(nested, subtask)).toBe(false);
    expect(editorChanged(draft)).toBe(false);
    subtask.deleted = true;
    expect(editorChanged(draft)).toBe(true);
    subtask.deleted = false;
    expect(editorChanged(draft)).toBe(false);
    Object.assign(subtask, nested);
    expect(editorChanged(draft)).toBe(true);
  });

  it('counts the complete saved notes with their directive before sending any updates', () => {
    const draft = taskDraft(parent('a'.repeat(8192)));
    expect(validateDraft(draft)).toBeNull();
    draft.tags = ['new'];
    expect(validateDraft(draft)).toBe('editor.notesLimit');
    draft.title = '   ';
    expect(validateDraft(draft)).toBe('editor.titleRequired');
    draft.title = 't'.repeat(1025);
    expect(validateDraft(draft)).toBe('editor.titleLimit');
  });
});

describe('editor star', () => {
  it('can read the clicked Google card directly, but only when its ID matches', () => {
    const dom = new DomBridge();
    const task = { ...parent(''), id: btoa('card') };
    const button = {
      getAttribute: (key: string) => key === 'jsname' ? 'uMAeE' : key === 'aria-pressed' ? 'false' : null,
      matches: () => false, closest: () => null,
    };
    const card = { dataset: { taskId: 'card' }, querySelectorAll: () => [button], closest: () => null };
    const trigger = { closest: () => card } as unknown as HTMLElement;
    const find = vi.spyOn(dom, 'findNativeTaskElement').mockReturnValue(null);
    expect(dom.editorStar(task, trigger)).toBe(false);
    expect(find).not.toHaveBeenCalled();
    card.dataset.taskId = 'reused';
    expect(dom.editorStar(task, trigger)).toBeUndefined();
    expect(find).toHaveBeenCalledOnce();
  });

  it('uses exact task identity and never toggles a star twice on retry', () => {
    const dom = new DomBridge();
    const task = parent('');
    let pressed = false;
    const button = {
      getAttribute: (key: string) => key === 'aria-label' ? 'Star' : key === 'aria-pressed' ? String(pressed) : null,
      click: vi.fn(() => { pressed = !pressed; }), matches: () => false, closest: () => null,
    };
    const find = vi.spyOn(dom, 'findNativeTaskElement').mockReturnValue(null);
    expect(dom.editorStar(task)).toBeUndefined();
    expect(dom.setEditorStar(task, true).ok).toBe(false);
    expect(find).toHaveBeenCalledWith(task.id, { webViewLink: task.webViewLink });
    find.mockReturnValue({ querySelectorAll: () => [button] } as unknown as HTMLElement);
    expect(dom.setEditorStar(task, true).ok).toBe(true);
    expect(dom.setEditorStar(task, true).ok).toBe(true);
    expect(button.click).toHaveBeenCalledOnce();
  });
});
