import { newSubtask, type TaskDraft } from '../../domain/TaskEditorDraft';
import { t } from '../../i18n/i18n';
import { createDueChip } from '../DueDateChip';
import { Icons } from '../icons';
import { button, element } from './ModalManager';

export class SubtaskListEditor {
  readonly element = element('section', 'gtt-editor-subtasks');
  private readonly rows = element('div', 'gtt-editor-rows');
  private readonly count = element('span', 'gtt-editor-count');
  private readonly input = element('input', 'gtt-editor-inline');
  private collapsed = false;

  constructor(
    private readonly items: TaskDraft[],
    private readonly parent: TaskDraft,
    private readonly onEdit: (item: TaskDraft) => void,
    private readonly onChange: () => void,
  ) {
    const heading = element('h3', 'gtt-editor-heading', t('editor.subtasks'));
    heading.append(this.count);
    const add = element('div', 'gtt-editor-add');
    this.input.placeholder = t('task.subtask.add');
    this.input.setAttribute('aria-label', t('task.subtask.input_aria'));
    this.input.maxLength = 1024;
    this.input.autocomplete = 'off';
    this.input.addEventListener('input', onChange);
    this.input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        this.flush();
      }
    });
    this.input.addEventListener('blur', () => this.flush());
    add.append(button('gtt-editor-icon', t('task.subtask.add'), () => {
      this.flush();
      this.input.focus();
    }, Icons.plus(18)), this.input);
    this.element.append(heading, this.rows, add);
    this.refresh();
  }

  flush(): void {
    const title = this.input.value.trim();
    if (!title) return;
    const item = { ...newSubtask(this.parent.listId), title };
    this.items.push(item);
    this.input.value = '';
    // Blur can be caused by clicking another row. Keep its click target alive.
    this.rows.insertBefore(this.row(item), this.rows.querySelector('.gtt-editor-fold'));
    this.updateCount();
    this.onChange();
  }

  get hasPendingTitle(): boolean {
    return Boolean(this.input.value.trim());
  }

  private updateCount(): void {
    const kept = this.items.filter(item => !item.deleted);
    this.count.textContent = kept.filter(item => item.status === 'completed').length + ' / ' + kept.length;
  }

  refresh(): void {
    this.updateCount();
    const active = this.items.filter(item => item.status !== 'completed');
    const completed = this.items.filter(item => item.status === 'completed');
    this.rows.replaceChildren(...active.map(item => this.row(item)));
    if (!completed.length) return;
    const label = t('editor.completed', { count: completed.length });
    const toggle = button('gtt-editor-fold', label, () => {
      this.collapsed = !this.collapsed;
      this.refresh();
      this.rows.querySelector<HTMLButtonElement>('.gtt-editor-fold')?.focus({ preventScroll: true });
    });
    toggle.prepend(this.collapsed ? Icons.chevronRight(16) : Icons.chevronDown(16));
    toggle.setAttribute('aria-expanded', String(!this.collapsed));
    this.rows.append(toggle);
    if (!this.collapsed) this.rows.append(...completed.map(item => this.row(item)));
  }

  private row(item: TaskDraft): HTMLElement {
    const row = element('div', 'gtt-editor-row');
    const done = item.status === 'completed';
    row.classList.toggle('is-complete', done);
    row.classList.toggle('is-deleted', item.deleted);
    const update = () => {
      this.refresh();
      this.onChange();
    };
    const check = button('gtt-editor-icon gtt-editor-check', t(done ? 'task.check.uncomplete' : 'task.check.complete'), () => {
      item.status = done ? 'needsAction' : 'completed';
      update();
    }, done ? Icons.checkboxChecked(18) : Icons.checkboxUnchecked(18));
    check.setAttribute('aria-pressed', String(done));
    check.disabled = item.deleted;

    const title = element('input', 'gtt-editor-inline');
    title.value = item.title;
    title.maxLength = 1024;
    title.disabled = item.deleted;
    title.setAttribute('aria-label', t('task.subtask.input_aria'));
    title.autocomplete = 'off';
    title.addEventListener('input', () => {
      item.title = title.value;
      this.onChange();
    });
    title.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) title.blur();
    });
    row.append(check, title);
    if (item.deleted) {
      row.append(button('gtt-editor-undo', t('editor.undo'), () => {
        item.deleted = false;
        update();
      }));
    } else {
      const due = createDueChip('time', item.due, done);
      if (due) row.append(due);
      row.append(
        button('gtt-editor-icon', t('editor.editSubtask'), () => this.onEdit(item), Icons.edit(16)),
        button('gtt-editor-icon gtt-editor-delete', t('task.delete.subtask'), () => {
          item.deleted = true;
          update();
        }, Icons.trash(16)),
      );
    }
    return row;
  }
}
