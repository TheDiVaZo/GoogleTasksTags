import type { TaskService } from '../data/TaskService';
import { parseAttachmentNotes } from '../domain/AttachmentNotes';
import { attachmentBadge } from './AttachmentBadge';
import { t } from '../i18n/i18n';
import type {
  GoogleTaskList,
  TaskActionCapabilities,
  TaskEditTarget,
  TaskItem,
  TaskTreeNode,
} from '../shared/types';
import { createTaskDateChip, TASK_DATE_FIELDS, taskDateIcons, type TaskDateField } from './DueDateChip';
import { bindTagColor } from './tagColors';
import { openTaskDatePicker } from './DueDatePicker';
import { renderHighlightedText } from './highlight';
import { Icons } from './icons';
import { openListPickerPopup } from './ListPicker';
import { openTagPickerPopup } from './TagPicker';
import { bindSubtaskReorder, createGrip } from './tabReorder';
import type { SubtaskFolds } from './SubtaskFolds';

let nextSubtaskList = 0;

export type TaskEditHandler = (task: TaskItem, trigger: HTMLButtonElement, target?: TaskEditTarget) => void;

export interface TaskCardProps {
  columnKey: string;
  node: TaskTreeNode;
  capabilities: TaskActionCapabilities;
  highlightQuery: string;
  forceExpandSubtasks: boolean;
  subtaskFolds: SubtaskFolds;
  showListBadge: boolean;
  showListBadgeIcon?: boolean;
  showTags: boolean;
  availableTags: string[];
  availableLists: GoogleTaskList[];
  taskService: TaskService;
  onEdit: TaskEditHandler;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * Task card shared by the search view and boards grouped by list or tag.
 * Renders parent task, interactive tag chips, list badge, date and deadline, action toolbar,
 * floating date/tag/list pickers, inline subtask creation form, and nested subtasks.
 */
export class TaskCard {
  constructor(private readonly props: TaskCardProps) {}

  render(): HTMLElement {
    const { node } = this.props;
    const card = document.createElement('article');
    card.className = 'gtt-task-card';
    card.dataset.gttTaskId = node.task.id;
    card.dataset.gttListId = node.task.listId;
    if (node.task.status === 'completed') {
      card.classList.add('gtt-task-completed');
    }

    const subtaskFormSlot = document.createElement('div');
    subtaskFormSlot.className = 'gtt-subtask-form-slot';
    subtaskFormSlot.dataset.gttSubtaskSlot = JSON.stringify([this.props.columnKey, node.task.listId, node.task.id]);
    const toggle = node.subtasks.length ? document.createElement('button') : undefined;
    let expand: (() => void) | undefined;

    const parentRow = this.renderTaskRow(
      node.task,
      false,
      () => {
        expand?.();
        this.toggleAddSubtaskForm(subtaskFormSlot, node.task);
      },
      (triggerBtn, metaRow) => {
        this.toggleTagPicker(card, metaRow, triggerBtn, node.task);
      },
      (triggerBtn, metaRow) => {
        this.toggleListPicker(card, metaRow, triggerBtn, node.task);
      },
      toggle,
    );
    card.appendChild(parentRow);
    card.appendChild(subtaskFormSlot);

    if (toggle) expand = this.appendSubtasks(card, toggle);
    return card;
  }

  private appendSubtasks(card: HTMLElement, toggle: HTMLButtonElement): () => void {
    const { node, forceExpandSubtasks, subtaskFolds, taskService, onNotify } = this.props;
    const list = document.createElement('div');
    list.className = 'gtt-subtasks-list';
    list.id = 'gtt-subtasks-' + ++nextSubtaskList;
    card.appendChild(list);
    const total = node.subtasks.length;
    const done = node.subtasks.filter(child => child.status === 'completed').length;
    toggle.type = 'button';
    toggle.className = 'gtt-subtask-toggle';
    toggle.setAttribute('aria-controls', list.id);
    toggle.append(Icons.chevronDown(16), `${done}/${total}`);

    const show = subtaskFolds.bind(node.task, forceExpandSubtasks, expanded => {
      toggle.title = t(expanded ? 'task.subtask.collapse' : 'task.subtask.expand', { done, total });
      toggle.setAttribute('aria-label', toggle.title);
      toggle.setAttribute('aria-expanded', String(expanded));
      list.hidden = !expanded;
      if (expanded && !list.childElementCount) {
        for (const child of node.subtasks) list.appendChild(this.renderTaskRow(child, true));
      }
    });
    toggle.addEventListener('click', event => {
      event.stopPropagation();
      show(list.hidden === true);
    });
    if (total > 1) {
      bindSubtaskReorder(list, async (from, to) => {
        const result = await taskService.reorderSubtask(node, from, to);
        if (!result.ok && result.message) onNotify(result.message, 'error');
      });
    }
    return () => { if (list.hidden) show(true); };
  }

  private renderTaskRow(
    task: TaskItem,
    isSubtask: boolean,
    onRequestAddSubtask?: () => void,
    onRequestAddTag?: (triggerBtn: HTMLElement, anchorEl: HTMLElement) => void,
    onRequestChangeList?: (triggerBtn: HTMLElement, anchorEl: HTMLElement) => void,
    subtaskToggle?: HTMLButtonElement,
  ): HTMLElement {
    const {
      capabilities,
      highlightQuery,
      showListBadge,
      showListBadgeIcon = true,
      taskService,
      onNotify,
    } = this.props;
    const isCompleted = task.status === 'completed';

    const row = document.createElement('div');
    row.className = isSubtask ? 'gtt-task-row gtt-subtask-row' : 'gtt-task-row';
    if (isCompleted) {
      row.classList.add('gtt-row-completed');
    }

    if (isSubtask && this.props.node.subtasks.length > 1) {
      row.dataset.gttSubtask = task.id;
      const grip = createGrip('subtask', t('editor.moveSubtask', { title: task.title || t('task.untitled') }));
      grip.dataset.gttSubtaskGrip = JSON.stringify([this.props.columnKey, task.listId, task.id]);
      row.appendChild(grip);
    }

    // 1. Completion checkbox
    if (capabilities.canToggleComplete) {
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = isCompleted ? 'gtt-check-btn gtt-checked' : 'gtt-check-btn';
      const checkLabel = isCompleted ? t('task.check.uncomplete') : t('task.check.complete');
      checkBtn.setAttribute('aria-label', checkLabel);
      checkBtn.setAttribute('aria-pressed', String(isCompleted));
      checkBtn.title = checkLabel;
      checkBtn.appendChild(isCompleted ? Icons.checkboxChecked(20) : Icons.checkboxUnchecked(20));
      if (!isCompleted) checkBtn.appendChild(Icons.checkboxChecked(14));
      checkBtn.addEventListener('click', async () => {
        const res = await taskService.toggleComplete(task);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      });
      row.appendChild(checkBtn);
    }

    // 2. Main content block (title, description, tags, dates, list badge)
    const content = document.createElement('div');
    content.className = 'gtt-task-content';

    const titleEl = document.createElement('div');
    titleEl.className = 'gtt-task-title';
    if (this.props.node.hiddenBySidebar) titleEl.classList.add('gtt-hidden-title');
    titleEl.appendChild(renderHighlightedText(task.title || t('task.untitled'), highlightQuery));
    content.appendChild(titleEl);

    const descriptionText = task.displayNotes;
    if (descriptionText) {
      const notesEl = document.createElement('div');
      notesEl.className = 'gtt-task-notes';
      notesEl.appendChild(renderHighlightedText(descriptionText, highlightQuery));
      content.appendChild(notesEl);
    }

    const metaRow = document.createElement('div');
    metaRow.className = 'gtt-task-meta';
    if (subtaskToggle) metaRow.appendChild(subtaskToggle);
    const count = parseAttachmentNotes(task.notes).attachments.length;
    if (count) metaRow.appendChild(attachmentBadge(count, trigger => this.props.onEdit(task, trigger)));

    const actions = document.createElement('div');
    actions.className = 'gtt-task-actions';
    for (const field of TASK_DATE_FIELDS) {
      const editable = field === 'due' ? capabilities.canSetDueDate : capabilities.canSetDeadline;
      const chip = createTaskDateChip(editable ? 'button' : 'time', field, task[field], isCompleted);
      if (chip) metaRow.appendChild(chip);
      if (!editable) continue;

      const action = document.createElement('button');
      action.className = 'gtt-icon-btn';
      action.dataset.dateField = field;
      action.title = t('task.' + field + (chip ? '.edit_title' : '.set_title'));
      action.setAttribute('aria-label', chip ? action.title : t('task.' + field + '.set_aria'));
      action.appendChild(taskDateIcons[field](17));
      actions.appendChild(action);
      for (const trigger of [action, chip]) {
        if (!trigger) continue;
        trigger.setAttribute('type', 'button');
        trigger.setAttribute('aria-haspopup', 'dialog');
        trigger.addEventListener('click', event => {
          event.stopPropagation();
          this.toggleDatePopover(row, trigger, task, field);
        });
      }
    }

    // Source list badge (parent tasks only, always present before tag chips, opens ListPicker)
    if (!isSubtask && showListBadge) {
      const listTitle = task.listTitle || t('task.default_list');
      const listBadge = document.createElement('button');
      listBadge.type = 'button';
      listBadge.className = 'gtt-list-badge';
      listBadge.title = t('task.list_badge.title');
      listBadge.setAttribute('aria-label', t('task.list_badge.aria', { title: listTitle }));

      if (showListBadgeIcon) {
        listBadge.appendChild(Icons.list(13));
      }
      const listBadgeLabel = document.createElement('span');
      listBadgeLabel.className = 'gtt-list-badge-label';
      listBadgeLabel.textContent = listTitle;
      listBadge.appendChild(listBadgeLabel);

      if (onRequestChangeList) {
        listBadge.addEventListener('click', (event) => {
          event.stopPropagation();
          onRequestChangeList(listBadge, metaRow);
        });
      }
      metaRow.appendChild(listBadge);
    }

    // Tag chips + hover "+" add-tag button (parent tasks only)
    let addTagBtn: HTMLButtonElement | null = null;
    if (!isSubtask && this.props.showTags) {
      for (const tag of task.tags) {
        const chip = document.createElement('span');
        chip.className = 'gtt-tag-chip';
        bindTagColor(chip, tag);

        const chipLabel = document.createElement('span');
        chipLabel.className = 'gtt-tag-chip-label';
        chipLabel.appendChild(renderHighlightedText(tag, highlightQuery));
        chip.appendChild(chipLabel);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'gtt-tag-remove-btn';
        removeBtn.title = t('task.tag.remove_title', { tag });
        removeBtn.setAttribute('aria-label', t('task.tag.remove_aria', { tag }));
        removeBtn.appendChild(Icons.close(12));
        removeBtn.addEventListener('click', async (event) => {
          event.stopPropagation();
          const res = await taskService.removeTag(task, tag);
          if (!res.ok && res.message) {
            onNotify(res.message, 'error');
          }
        });
        chip.appendChild(removeBtn);

        metaRow.appendChild(chip);
      }

      if (onRequestAddTag) {
        addTagBtn = document.createElement('button');
        addTagBtn.type = 'button';
        addTagBtn.className = 'gtt-tag-add-btn';
        addTagBtn.title = t('task.tag.add');
        addTagBtn.setAttribute('aria-label', t('task.tag.add'));
        addTagBtn.appendChild(Icons.plus(13));
        addTagBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          onRequestAddTag(addTagBtn!, metaRow);
        });
        metaRow.appendChild(addTagBtn);
      }
    }

    if (metaRow.childElementCount > 0) {
      if (addTagBtn && metaRow.childElementCount === 1) {
        metaRow.classList.add('gtt-task-meta-only-add');
      }
      content.appendChild(metaRow);
    }

    row.appendChild(content);

    // 3. Remaining actions
    if (!isSubtask && capabilities.canAddSubtask && onRequestAddSubtask) {
      const addSubBtn = document.createElement('button');
      addSubBtn.type = 'button';
      addSubBtn.className = 'gtt-icon-btn';
      addSubBtn.title = t('task.subtask.add');
      addSubBtn.setAttribute('aria-label', t('task.subtask.add'));
      addSubBtn.appendChild(Icons.addSubtask(17));
      addSubBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        onRequestAddSubtask();
      });
      actions.appendChild(addSubBtn);
    }

    if (capabilities.canDelete) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'gtt-icon-btn gtt-icon-btn-danger';
      const deleteLabel = isSubtask ? t('task.delete.subtask') : t('task.delete.task');
      deleteBtn.title = deleteLabel;
      deleteBtn.setAttribute('aria-label', deleteLabel);
      deleteBtn.appendChild(Icons.trash(17));
      deleteBtn.addEventListener('click', async (event) => {
        event.stopPropagation();
        const res = await taskService.deleteTask(task);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      });
      actions.appendChild(deleteBtn);
    }

    if (capabilities.canEditTitle) {
      if (isSubtask) actions.appendChild(this.editorButton(task, 'parent'));
      actions.appendChild(this.editorButton(task, 'task'));
    }

    if (capabilities.canToggleStar && (!isCompleted || task.starred)) {
      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = task.starred ? 'gtt-icon-btn gtt-star-btn gtt-starred' : 'gtt-icon-btn gtt-star-btn';
      const starLabel = task.starred ? t('task.star.remove') : t('task.star.add');
      starBtn.title = starLabel;
      starBtn.setAttribute('aria-label', starLabel);
      starBtn.setAttribute('aria-pressed', String(task.starred));
      starBtn.appendChild(task.starred ? Icons.starFilled(18) : Icons.starOutline(18));
      starBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const res = taskService.toggleStar(task);
        if (!res.ok && res.message) {
          onNotify(res.message, 'info');
        }
      });
      actions.appendChild(starBtn);
    }

    row.appendChild(actions);
    return row;
  }

  private editorButton(task: TaskItem, target: TaskEditTarget): HTMLButtonElement {
    const parent = target === 'parent';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = parent ? 'gtt-icon-btn gtt-open-parent-btn' : 'gtt-icon-btn gtt-edit-btn';
    button.title = t(parent ? 'editor.openParent' : task.parent ? 'editor.editSubtask' : 'editor.editTask');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
    button.appendChild(parent ? Icons.openParent(16) : Icons.edit(17));
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (parent) this.props.onEdit(task, button, 'parent');
      else this.props.onEdit(task, button);
    });
    return button;
  }

  private toggleDatePopover(row: HTMLElement, anchor: HTMLElement, task: TaskItem, field: TaskDateField): void {
    const { columnKey, capabilities, taskService, onNotify } = this.props;
    const card = row.closest<HTMLElement>('.gtt-task-card') ?? row;
    const isDark = card.closest('.gtt-theme-dark') !== null;

    const handle = openTaskDatePicker({
      field,
      anchorKey: `${field}:${columnKey}:${task.id}`,
      triggerEl: anchor,
      currentDate: task[field],
      isDark,
      onSelect: async (dateYmd) => {
        const res = field === 'deadline'
          ? await taskService.setDeadline(task, dateYmd)
          : await taskService.setDueDate(task, dateYmd);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      },
      onOpenNativeDateTime: field === 'due' && capabilities.canOpenNativeDateTime ? async () => {
        const res = await taskService.openNativeDateTime(task);
        if (res.message) {
          onNotify(res.message, res.ok ? 'info' : 'error');
        }
      } : undefined,
      onClose: () => {
        delete card.dataset.gttPickerOpen;
      },
    });

    if (handle) {
      card.dataset.gttPickerOpen = 'true';
    } else {
      delete card.dataset.gttPickerOpen;
    }
  }

  private toggleAddSubtaskForm(slot: HTMLElement, parentTask: TaskItem): void {
    if (slot.childElementCount > 0) {
      slot.replaceChildren();
      return;
    }

    const { taskService, onNotify } = this.props;
    const form = document.createElement('form');
    form.className = 'gtt-subtask-form';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'gtt-subtask-input';
    input.placeholder = t('task.subtask.placeholder');
    input.setAttribute('aria-label', t('task.subtask.input_aria'));

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'gtt-btn gtt-btn-primary gtt-btn-sm';
    submitBtn.textContent = t('task.subtask.submit');

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'gtt-btn gtt-btn-subtle gtt-btn-sm';
    cancelBtn.textContent = t('task.subtask.cancel');
    cancelBtn.addEventListener('click', () => {
      form.remove();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) {
        return;
      }
      submitBtn.disabled = true;
      input.disabled = true;
      const res = await taskService.addSubtask(parentTask, title);
      if (res.ok) {
        form.remove();
      } else {
        submitBtn.disabled = false;
        input.disabled = false;
        input.focus();
        if (res.message) {
          onNotify(res.message, 'error');
        }
      }
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        form.remove();
      }
    });

    form.appendChild(input);
    form.appendChild(submitBtn);
    form.appendChild(cancelBtn);
    slot.appendChild(form);
    input.focus();
  }

  private toggleTagPicker(
    card: HTMLElement,
    anchorEl: HTMLElement,
    triggerBtn: HTMLElement,
    task: TaskItem,
  ): void {
    const { columnKey, availableTags, taskService, onNotify } = this.props;
    const isDark = card.closest('.gtt-theme-dark') !== null;

    const handle = openTagPickerPopup({
      anchorKey: `custom:${columnKey}:${task.id}`,
      anchorEl,
      triggerEl: triggerBtn,
      currentTags: task.tags,
      availableTags,
      isDark,
      onSelectTag: async (tag) => {
        const res = await taskService.addTag(task, tag);
        if (res.message) {
          onNotify(res.message, res.ok ? 'info' : 'error');
        }
      },
      onClose: () => {
        delete card.dataset.gttPickerOpen;
      },
    });

    if (handle) {
      card.dataset.gttPickerOpen = 'true';
    } else {
      delete card.dataset.gttPickerOpen;
    }
  }

  private toggleListPicker(
    card: HTMLElement,
    anchorEl: HTMLElement,
    triggerBtn: HTMLElement,
    task: TaskItem,
  ): void {
    const { columnKey, availableLists, taskService, onNotify } = this.props;
    const isDark = card.closest('.gtt-theme-dark') !== null;

    const handle = openListPickerPopup({
      anchorKey: `custom-list:${columnKey}:${task.id}`,
      anchorEl,
      triggerEl: triggerBtn,
      currentListId: task.listId,
      availableLists,
      isDark,
      onSelectList: async (list) => {
        const res = await taskService.moveTaskToList(task, list);
        if (res.message) {
          onNotify(res.message, res.ok ? 'info' : 'error');
        }
      },
      onCreateList: async (title) => {
        const res = await taskService.moveTaskToNewList(task, title);
        if (res.message) {
          onNotify(res.message, res.ok ? 'info' : 'error');
        }
      },
      onClose: () => {
        delete card.dataset.gttPickerOpen;
      },
    });

    if (handle) {
      card.dataset.gttPickerOpen = 'true';
    } else {
      delete card.dataset.gttPickerOpen;
    }
  }
}
