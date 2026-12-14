import type { TaskDraft } from '../../domain/TaskEditorDraft';
import { t } from '../../i18n/i18n';
import { element } from './ModalManager';

/** A future preview can supply safe DOM without changing the stored Markdown source. */
export type MarkdownRenderer = (source: string) => DocumentFragment;

export class TaskDescriptionEditor {
  readonly element = element('section', 'gtt-editor-description');
  readonly textarea = element('textarea', 'gtt-editor-markdown');
  private readonly preview?: HTMLElement;

  constructor(
    private readonly draft: TaskDraft,
    onChange: () => void,
    onBlur: () => void,
    private readonly renderMarkdown?: MarkdownRenderer,
  ) {
    const label = t('board.field.notes');
    const heading = element('h3', 'gtt-editor-heading', label);
    const input = this.textarea;
    input.rows = 3;
    input.dir = 'auto';
    input.placeholder = t('editor.notes.placeholder');
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => {
      draft.description = input.value;
      this.refresh();
      onChange();
    });
    input.addEventListener('blur', onBlur);
    input.addEventListener('keydown', event => this.formatSelection(event));
    this.element.append(heading, input);
    if (renderMarkdown) {
      this.preview = document.createElement('div');
      this.element.append(this.preview);
    }
    this.refresh();
  }

  refresh(): void {
    if (this.textarea.value !== this.draft.description) this.textarea.value = this.draft.description;
    this.resize();
    if (this.preview && this.renderMarkdown) {
      this.preview.replaceChildren(this.renderMarkdown(this.draft.description));
    }
  }

  private resize(): void {
    if (!this.textarea.isConnected || CSS.supports('field-sizing', 'content')) return;
    this.textarea.style.height = 'auto';
    this.textarea.style.height = `${this.textarea.scrollHeight}px`;
  }

  private formatSelection(event: KeyboardEvent): void {
    if (event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
    const marker = event.code === 'KeyB' ? '**' : event.code === 'KeyI' ? '*' : '';
    if (!marker) return;
    event.preventDefault();
    const input = this.textarea;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.setRangeText(marker + input.value.slice(start, end) + marker, start, end);
    input.setSelectionRange(start + marker.length, end + marker.length);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
