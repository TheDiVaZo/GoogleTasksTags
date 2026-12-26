import { moveSubtask, newSubtask, type TaskDraft } from '../../domain/TaskEditorDraft';
import { t } from '../../i18n/i18n';
import { attachmentBadge } from '../AttachmentBadge';
import { createTaskDateChip, TASK_DATE_FIELDS } from '../DueDateChip';
import { Icons } from '../icons';
import { bindSubtaskReorder, createGrip } from '../tabReorder';
import { button, element } from './ModalManager';

export class SubtaskListEditor {
  readonly element = element('section', 'gtt-editor-subtasks');
  private readonly rows = element('div', 'gtt-editor-rows');
  private readonly count = element('span', 'gtt-editor-count');
  private readonly input = element('input', 'gtt-editor-inline');
  // Unsaved drafts do not have Google IDs and can have identical titles.
  private readonly rowIds = new Map<TaskDraft, string>();
  private collapsed = false;

  constructor(
    private readonly items: TaskDraft[],
    private readonly parent: TaskDraft,
    private readonly onEdit: (item: TaskDraft, focusAttachments?: boolean) => void,
    private readonly onChange: () => void,
  ) {
    bindSubtaskReorder(this.rows, (from, to) => {
      const source = this.items.find(item => this.rowIds.get(item) === from);
      const target = this.items.find(item => this.rowIds.get(item) === to);
      if (source && target && moveSubtask(this.items, source, target)) {
        this.refresh();
        this.onChange();
      }
    });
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
    this.updateControls();
    this.onChange();
  }

  get hasPendingTitle(): boolean {
    return Boolean(this.input.value.trim());
  }

  private updateControls(): void {
    const kept = this.items.filter(item => !item.deleted);
    const completed = kept.filter(item => item.status === 'completed').length;
    this.count.textContent = completed + ' / ' + kept.length;
    for (const grip of this.rows.querySelectorAll<HTMLButtonElement>('[data-gtt-subtask-grip]')) {
      const status = grip.parentElement?.dataset.gttReorderGroup;
      grip.disabled = !status || (status === 'completed' ? completed : kept.length - completed) < 2;
    }
  }

  refresh(): void {
    const active = this.items.filter(item => item.status !== 'completed');
    const completed = this.items.filter(item => item.status === 'completed');
    this.rows.replaceChildren(...active.map(item => this.row(item)));
    if (completed.length) this.appendCompleted(completed);
    this.updateControls();
  }

  private appendCompleted(completed: TaskDraft[]): void {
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
    if (!item.deleted) {
      if (!this.rowIds.has(item)) this.rowIds.set(item, String(this.rowIds.size));
      row.dataset.gttSubtask = this.rowIds.get(item)!;
      row.dataset.gttReorderGroup = item.status;
    }
    const moveLabel = () => t('editor.moveSubtask', { title: item.title || t('task.untitled') });
    const grip = createGrip('subtask', moveLabel());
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
      grip.title = moveLabel();
      grip.setAttribute('aria-label', grip.title);
      this.onChange();
    });
    title.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) title.blur();
    });
    row.append(grip, check, title);
    if (item.deleted) {
      row.append(button('gtt-editor-undo', t('editor.undo'), () => {
        item.deleted = false;
        update();
      }));
    } else {
      const count = item.attachments.length + item.pendingFiles.length;
      if (count) row.append(attachmentBadge(count, () => this.onEdit(item, true)));
      for (const field of TASK_DATE_FIELDS) {
        const chip = createTaskDateChip('time', field, item[field], done);
        if (chip) row.append(chip);
      }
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
