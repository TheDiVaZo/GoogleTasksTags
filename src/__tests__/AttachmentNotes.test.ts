import { describe, expect, it } from 'vitest';
import { mapRawTask } from '../data/taskUpdates';
import {
  attachmentLine, driveFileId, normalizeAttachmentUrl, parseAttachmentNotes,
} from '../domain/AttachmentNotes';
import { TagParser } from '../domain/TagParser';
import {
  copyDraft, editorChanged, importAttachmentDirectives, importTagDirectives, newSubtask, newTask,
  sameDraft, taskChanged, taskDraft, taskNotes, validateDraft,
} from '../domain/TaskEditorDraft';
import { TaskSearchService } from '../domain/TaskSearchService';

const link = 'https://drive.google.com/file/d/file_1-2/view?usp=drivesdk';
const directive = ':attachment:' + link;
const external = { url: 'https://example.org/doc?a=1&b=2#page', name: 'План работ 100% :tags:foo' };

function item(notes: string, parent?: string) {
  return mapRawTask({ id: parent ? 'child' : 'root', notes, parent, status: 'needsAction' }, 'a', 'Inbox', false);
}

describe('attachment directives', () => {
  it('leaves ordinary links and malformed directives visible and preserves Markdown formatting', () => {
    const text = [
      '  **Heading**  ', '', '', '    code', link, 'text ' + directive, '    ' + directive,
      ':attachment:javascript:alert(1)', ':attachment:', directive + ' bad%encoding', directive + ' x y',
      directive + ' line%0Abreak', ':attachment:https://name:password@example.org/',
    ].join('\n');
    expect(parseAttachmentNotes(text)).toEqual({ description: text, attachments: [] });
    expect(parseAttachmentNotes(text + '\n' + directive)).toEqual({ description: text, attachments: [{ url: link }] });
  });

  it('round-trips an optional encoded name alongside a directly usable URL', () => {
    expect(attachmentLine(external)).toBe(':attachment:' + external.url + ' ' + encodeURIComponent(external.name));
    const text = [directive, attachmentLine(external), directive, 'Visible'].join('\r\n');
    expect(parseAttachmentNotes(text)).toEqual({ description: 'Visible', attachments: [{ url: link }, external] });
  });

  it('accepts only explicit web links without embedded credentials', () => {
    expect(normalizeAttachmentUrl('  https://EXAMPLE.org  ')).toBe('https://example.org/');
    expect(normalizeAttachmentUrl('http://example.org/path')).toBe('http://example.org/path');
    for (const unsafe of [
      'file:///local', '//example.org', 'data:text/html,test', 'blob:https://example.org/id', 'javascript:alert(1)',
      'https://user:pass@example.org', 'https://example.org\n:tags:injected', 'https:///example.org',
      'https://example.org\\path', 'https://', 'http:example.org',
    ]) expect(normalizeAttachmentUrl(unsafe)).toBeUndefined();
  });

  it('recognizes Drive file paths only on the exact HTTPS origin', () => {
    expect(driveFileId(link)).toBe('file_1-2');
    expect(driveFileId('https://drive.google.com/open?id=file_1-2')).toBe('file_1-2');
    for (const other of [
      link.replace('https:', 'http:'), link.replace('.com', '.com.evil.test'), link.replace('.com', '.com:8080'),
      link.replace('/view', '/view/more'), link.replace('file_1-2', 'file%2F2'), link.replace('/file/d/', '/drive/folders/'),
      'https://drive.google.com/open?id=a&id=b', 'https://example.org/?id=file_1-2',
    ]) expect(driveFileId(other)).toBeUndefined();
  });

  it('separates tags and links during quick and bulk tag changes, even for URLs containing :tags:', () => {
    const url = 'https://example.org/path/:tags:keep';
    const line = ':attachment:' + url;
    const raw = 'Read ' + url + '\r\n:tags:keep\r\n' + line;
    expect(TagParser.parse(raw)).toEqual({ tags: ['keep'], displayNotes: 'Read ' + url });
    expect(TagParser.addTag(raw, 'new')).toBe(raw.replace('\r\n:tags:keep', '\r\n:tags:keep,new'));
    expect(TagParser.replaceTag(raw, 'keep', 'other')).toBe(raw.replace('\r\n:tags:keep', '\r\n:tags:other'));
    expect(TagParser.removeTag(raw, 'keep')).toBe('Read ' + url + '\r\n' + line);
    expect(TagParser.extractTags(line)).toEqual([]);
    expect(TagParser.addTag(line, 'keep')).toBe(line + '\n:tags:keep');
    expect(TagParser.extractTags(url + ' :tags:visible')).toEqual(['visible']);
  });
});

describe('task drafts with attachments', () => {
  it.each([undefined, 'root'])('round-trips raw bytes on unrelated edits and keeps links separate for parent=%s', parent => {
    const source = '    code  \r\n\r\n:tags:work\r\n' + directive + '\r\nend  ';
    const draft = taskDraft(item(source, parent));
    draft.title = 'Updated';
    expect(draft.description).toBe('    code  \n\n' + (parent ? ':tags:work\n' : '') + 'end  ');
    expect(draft.tags).toEqual(parent ? [] : ['work']);
    expect(draft.attachments).toEqual([{ url: link }]);
    expect(taskNotes(draft)).toBe(source);
    draft.attachments.push(external);
    const saved = taskDraft(item(taskNotes(draft), parent));
    expect(saved.description).toBe(draft.description);
    expect(saved.attachments).toEqual([{ url: link }, external]);
    expect(saved.tags).toEqual(draft.tags);
    saved.attachments.splice(0, 1);
    expect(taskChanged(saved)).toBe(true);
    expect(taskNotes(saved)).not.toContain(link);
  });

  it('imports pasted attachment directives without duplicating them or swallowing subtask tag text', () => {
    for (const draft of [newTask('a'), newSubtask('a')]) {
      draft.description = ['Text', ':tags:project', directive, directive].join('\n');
      expect(importAttachmentDirectives(draft)).toBe(true);
      expect(importTagDirectives(draft)).toBe(!draft.isSubtask);
      expect(importAttachmentDirectives(draft)).toBe(false);
      expect(draft.description).toBe(draft.isSubtask ? 'Text\n:tags:project' : 'Text');
      expect(draft.attachments).toEqual([{ url: link }]);
    }
  });

  it('keeps unsaved files local, detects pending edits in children and isolates nested copies', () => {
    const task = taskDraft(item(''));
    const child = taskDraft(item(directive, 'root'));
    const nested = copyDraft(child);
    nested.attachments[0]!.name = 'Local';
    expect(child.attachments).toEqual([{ url: link }]);
    expect(sameDraft(child, nested)).toBe(false);
    child.pendingFiles.push({ id: 'local', file: new File(['data'], 'sample.txt') });
    const before = copyDraft(child);
    expect(sameDraft(child, before)).toBe(true);
    expect(taskNotes(child)).toBe(directive);
    expect(taskChanged(child)).toBe(false);
    expect(editorChanged({ task, subtasks: [child] })).toBe(true);
    child.pendingFiles.pop();
    expect(sameDraft(child, before)).toBe(false);
    expect(editorChanged({ task, subtasks: [child] })).toBe(false);
  });

  it('counts link and encoded label characters toward the notes limit', () => {
    const draft = { ...newTask('a'), title: 'Ready', attachments: [external] };
    draft.description = 'x'.repeat(8191 - attachmentLine(external).length);
    expect(validateDraft(draft)).toBeNull();
    draft.description += 'x';
    expect(validateDraft(draft)).toBe('editor.notesLimit');
  });

  it('does not expose metadata as descriptions or textual search matches', () => {
    const tree = [{ task: item('Intro\n' + directive), subtasks: [item(':tags:plain\n' + directive, 'root')] }];
    const search = new TaskSearchService();
    expect(tree[0]!.task.displayNotes).toBe('Intro');
    expect(tree[0]!.subtasks[0]!.displayNotes).toBe(':tags:plain');
    expect(search.search(tree, 'drive.google.com')).toEqual([]);
    expect(search.search(tree, 'attachment')).toEqual([]);
    expect(search.search(tree, ':tags:plain')).toHaveLength(1);
  });
});
