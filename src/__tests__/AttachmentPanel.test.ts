import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttachmentService } from '../data/AttachmentService';
import { newTask, taskNotes } from '../domain/TaskEditorDraft';
import { AttachmentPanel } from '../ui/editor/AttachmentPanel';
import type { ModalManager } from '../ui/editor/ModalManager';

class Part extends EventTarget {
  className = '';
  classList = { remove: vi.fn() };
  children: Part[] = [];
  append(...parts: Part[]) { this.children.push(...parts); }
  appendChild(part: Part) { this.append(part); }
  prepend(...parts: Part[]) { this.children.unshift(...parts); }
  replaceChildren(...parts: Part[]) { this.children = parts; }
  setAttribute = vi.fn();
  find(name: string): Part {
    const child = this.children.find(node => node.className === name);
    if (!child) throw new Error('Missing ' + name);
    return child;
  }
}

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => new Part(), createElementNS: () => new Part() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('attachment panel', () => {
  it('only queues dropped files and clipboard images until Save, tracking progress by ID', () => {
    const upload = vi.spyOn(AttachmentService.prototype, 'upload');
    const auth = vi.spyOn(AttachmentService.prototype, 'authorize');
    const task = newTask('work');
    const changed = vi.fn();
    const panel = new AttachmentPanel(task, {} as ModalManager, changed);
    const pdf = new File(['report'], 'report.pdf', { type: 'application/pdf' });
    const image = new File(['image'], 'image.png', { type: 'image/png' });
    const drop = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer: { files: [pdf, image] } });
    const paste = Object.assign(new Event('paste', { cancelable: true }), { clipboardData: { files: [pdf, image] } });
    panel.element.dispatchEvent(drop);
    panel.element.dispatchEvent(paste);
    expect(drop.defaultPrevented && paste.defaultPrevented).toBe(true);
    expect(task.pendingFiles.map(item => item.file)).toEqual([pdf, image, image]);
    expect(new Set(task.pendingFiles.map(item => item.id)).size).toBe(3);
    expect(taskNotes(task)).toBe('');
    expect(changed).toHaveBeenCalledTimes(2);
    expect(upload).not.toHaveBeenCalled();
    expect(auth).not.toHaveBeenCalled();
    const rows = (panel.element as unknown as Part).find('gtt-attachment-rows');
    panel.progress(task.pendingFiles[1]!.id, 3, 5);
    expect(rows.children[0]!.find('gtt-attachment-progress')).toMatchObject({ hidden: true });
    expect(rows.children[1]!.find('gtt-attachment-progress')).toMatchObject({ hidden: false, value: 3, max: 5 });
    rows.children[0]!.find('gtt-editor-icon').dispatchEvent(new Event('click'));
    expect(task.pendingFiles.map(item => item.file)).toEqual([image, image]);
  });

  it('loads metadata only for Drive links and reuses it across draft changes', () => {
    const metadata = vi.spyOn(AttachmentService.prototype, 'metadata').mockResolvedValue(undefined);
    const task = newTask('work');
    task.attachments = [
      { url: 'https://example.test/guide', name: 'External guide' },
      { url: 'https://drive.google.com/file/d/task-file/view' },
    ];
    const panel = new AttachmentPanel(task, {} as ModalManager, vi.fn());
    panel.addFiles([new File([], 'notes.txt')]);
    panel.refresh();
    expect(metadata).toHaveBeenCalledExactlyOnceWith('task-file', expect.any(Function));
  });
});
