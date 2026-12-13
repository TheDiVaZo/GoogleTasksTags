import type { TaskService } from '../data/TaskService';
import type { TaskActionCapabilities, TaskItem, TaskTreeNode } from '../shared/types';
import { addDaysYmd, extractYmdFromDue, formatDueDate } from './dateUtils';
import { renderHighlightedText } from './highlight';
import { Icons } from './icons';
import { openTagPickerPopup } from './TagPicker';

export interface TaskCardProps {
  columnKey: string;
  node: TaskTreeNode;
  capabilities: TaskActionCapabilities;
  highlightQuery: string;
  forceExpandSubtasks: boolean;
  showListBadge: boolean;
  availableTags: string[];
  taskService: TaskService;
  onNotify: (message: string, tone?: 'info' | 'error') => void;
}

/**
 * Reusable task card component shared by SearchView ("Фильтр задач") and TagsView ("Задачи по тегам").
 * Renders parent task, interactive tag chips, due date chip, action toolbar, inline due-date popover,
 * floating tag picker popup, inline subtask creation form, and nested subtasks.
 */
export class TaskCard {
  private activePopover: HTMLElement | null = null;
  private documentClickCleanup: (() => void) | null = null;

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

    const parentRow = this.renderTaskRow(
      node.task,
      false,
      () => {
        this.toggleAddSubtaskForm(subtaskFormSlot, node.task);
      },
      (triggerBtn, metaRow) => {
        this.toggleTagPicker(card, metaRow, triggerBtn, node.task);
      },
    );
    card.appendChild(parentRow);
    card.appendChild(subtaskFormSlot);

    if (node.subtasks.length > 0) {
      const subtasksList = document.createElement('div');
      subtasksList.className = 'gtt-subtasks-list';
      if (this.props.forceExpandSubtasks) {
        subtasksList.dataset.gttExpanded = 'true';
      }

      for (const subtask of node.subtasks) {
        subtasksList.appendChild(this.renderTaskRow(subtask, true));
      }
      card.appendChild(subtasksList);
    }

    return card;
  }

  private renderTaskRow(
    task: TaskItem,
    isSubtask: boolean,
    onRequestAddSubtask?: () => void,
    onRequestAddTag?: (triggerBtn: HTMLElement, anchorEl: HTMLElement) => void,
  ): HTMLElement {
    const { capabilities, highlightQuery, showListBadge, taskService, onNotify } = this.props;
    const isCompleted = task.status === 'completed';

    const row = document.createElement('div');
    row.className = isSubtask ? 'gtt-task-row gtt-subtask-row' : 'gtt-task-row';
    if (isCompleted) {
      row.classList.add('gtt-row-completed');
    }

    // 1. Completion checkbox
    if (capabilities.canToggleComplete) {
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = isCompleted ? 'gtt-check-btn gtt-checked' : 'gtt-check-btn';
      checkBtn.setAttribute(
        'aria-label',
        isCompleted ? 'Отметить как невыполненную' : 'Отметить как выполненную',
      );
      checkBtn.setAttribute('aria-pressed', String(isCompleted));
      checkBtn.title = isCompleted ? 'Отметить как невыполненную' : 'Отметить как выполненную';
      checkBtn.appendChild(isCompleted ? Icons.checkboxChecked(18) : Icons.checkboxUnchecked(18));
      checkBtn.addEventListener('click', async () => {
        const res = await taskService.toggleComplete(task);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      });
      row.appendChild(checkBtn);
    }

    // 2. Main content block (title, description, tags, due chip, list badge)
    const content = document.createElement('div');
    content.className = 'gtt-task-content';

    const titleEl = document.createElement('div');
    titleEl.className = 'gtt-task-title';
    titleEl.appendChild(renderHighlightedText(task.title || '(Без названия)', highlightQuery));
    content.appendChild(titleEl);

    const descriptionText = isSubtask ? task.notes : task.displayNotes;
    if (descriptionText) {
      const notesEl = document.createElement('div');
      notesEl.className = 'gtt-task-notes';
      notesEl.appendChild(renderHighlightedText(descriptionText, highlightQuery));
      content.appendChild(notesEl);
    }

    const metaRow = document.createElement('div');
    metaRow.className = 'gtt-task-meta';

    // Due date pill
    const formattedDue = formatDueDate(task.due);
    if (formattedDue) {
      const dueBtn = document.createElement('button');
      dueBtn.type = 'button';
      dueBtn.className = 'gtt-due-chip';
      if (formattedDue.isOverdue && !isCompleted) {
        dueBtn.classList.add('gtt-due-overdue');
      } else if (formattedDue.isToday && !isCompleted) {
        dueBtn.classList.add('gtt-due-today');
      }
      dueBtn.title = 'Изменить срок или дату';
      dueBtn.appendChild(Icons.calendar(14));
      const dueLabel = document.createElement('span');
      dueLabel.textContent = formattedDue.label;
      dueBtn.appendChild(dueLabel);
      if (capabilities.canSetDueDate) {
        dueBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          this.toggleDuePopover(row, dueBtn, task);
        });
      }
      metaRow.appendChild(dueBtn);
    }

    // Tag chips + hover "+" add-tag button (parent tasks only)
    let addTagBtn: HTMLButtonElement | null = null;
    if (!isSubtask) {
      for (const tag of task.tags) {
        const chip = document.createElement('span');
        chip.className = 'gtt-tag-chip';

        const chipLabel = document.createElement('span');
        chipLabel.className = 'gtt-tag-chip-label';
        chipLabel.appendChild(renderHighlightedText(tag, highlightQuery));
        chip.appendChild(chipLabel);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'gtt-tag-remove-btn';
        removeBtn.title = `Удалить тег «${tag}»`;
        removeBtn.setAttribute('aria-label', `Удалить тег ${tag}`);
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
        addTagBtn.title = 'Добавить тег';
        addTagBtn.setAttribute('aria-label', 'Добавить тег');
        addTagBtn.appendChild(Icons.plus(13));
        addTagBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          onRequestAddTag(addTagBtn!, metaRow);
        });
        metaRow.appendChild(addTagBtn);
      }
    }

    // Source list badge (parent tasks only)
    if (!isSubtask && showListBadge && task.listTitle) {
      const listBadge = document.createElement('span');
      listBadge.className = 'gtt-list-badge';
      listBadge.textContent = task.listTitle;
      metaRow.appendChild(listBadge);
    }

    if (metaRow.childElementCount > 0) {
      if (addTagBtn && metaRow.childElementCount === 1) {
        metaRow.classList.add('gtt-task-meta-only-add');
      }
      content.appendChild(metaRow);
    }

    row.appendChild(content);

    // 3. Actions toolbar
    const actions = document.createElement('div');
    actions.className = 'gtt-task-actions';

    if (capabilities.canSetDueDate) {
      const dueActionBtn = document.createElement('button');
      dueActionBtn.type = 'button';
      dueActionBtn.className = 'gtt-icon-btn';
      dueActionBtn.title = 'Установить срок / дату';
      dueActionBtn.setAttribute('aria-label', 'Установить срок или дату');
      dueActionBtn.appendChild(Icons.calendar(17));
      dueActionBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        this.toggleDuePopover(row, dueActionBtn, task);
      });
      actions.appendChild(dueActionBtn);
    }

    if (!isSubtask && capabilities.canAddSubtask && onRequestAddSubtask) {
      const addSubBtn = document.createElement('button');
      addSubBtn.type = 'button';
      addSubBtn.className = 'gtt-icon-btn';
      addSubBtn.title = 'Добавить подзадачу';
      addSubBtn.setAttribute('aria-label', 'Добавить подзадачу');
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
      deleteBtn.title = isSubtask ? 'Удалить подзадачу' : 'Удалить задачу';
      deleteBtn.setAttribute('aria-label', isSubtask ? 'Удалить подзадачу' : 'Удалить задачу');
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

    if (capabilities.canToggleStar) {
      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = task.starred ? 'gtt-icon-btn gtt-star-btn gtt-starred' : 'gtt-icon-btn gtt-star-btn';
      starBtn.title = task.starred ? 'Убрать из помеченных' : 'Добавить в помеченные';
      starBtn.setAttribute('aria-label', starBtn.title);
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

  private toggleDuePopover(row: HTMLElement, anchor: HTMLElement, task: TaskItem): void {
    const existing = this.activePopover;
    this.closePopover();
    if (existing && existing.dataset.gttAnchorTaskId === task.id) {
      return;
    }

    const { capabilities, taskService, onNotify } = this.props;
    const popover = document.createElement('div');
    popover.className = 'gtt-due-popover';
    popover.dataset.gttAnchorTaskId = task.id;
    popover.addEventListener('click', (e) => e.stopPropagation());

    const header = document.createElement('div');
    header.className = 'gtt-popover-title';
    header.textContent = 'Срок и дата';
    popover.appendChild(header);

    const quickRow = document.createElement('div');
    quickRow.className = 'gtt-popover-quick';

    const quickPresets: Array<{ label: string; ymd: string }> = [
      { label: 'Сегодня', ymd: addDaysYmd(0) },
      { label: 'Завтра', ymd: addDaysYmd(1) },
      { label: '+7 дней', ymd: addDaysYmd(7) },
    ];

    for (const preset of quickPresets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gtt-btn gtt-btn-subtle';
      btn.textContent = preset.label;
      btn.addEventListener('click', async () => {
        this.closePopover();
        const res = await taskService.setDueDate(task, preset.ymd);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      });
      quickRow.appendChild(btn);
    }
    popover.appendChild(quickRow);

    const dateRow = document.createElement('div');
    dateRow.className = 'gtt-popover-date-row';

    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'gtt-date-input';
    dateInput.value = extractYmdFromDue(task.due) ?? '';
    dateInput.addEventListener('change', async () => {
      const value = dateInput.value || null;
      this.closePopover();
      const res = await taskService.setDueDate(task, value);
      if (!res.ok && res.message) {
        onNotify(res.message, 'error');
      }
    });
    dateRow.appendChild(dateInput);
    popover.appendChild(dateRow);

    const footer = document.createElement('div');
    footer.className = 'gtt-popover-footer';

    if (capabilities.canOpenNativeDateTime) {
      const nativeTimeBtn = document.createElement('button');
      nativeTimeBtn.type = 'button';
      nativeTimeBtn.className = 'gtt-btn gtt-btn-text';
      nativeTimeBtn.appendChild(Icons.schedule(15));
      const span = document.createElement('span');
      span.textContent = 'Время в Google Tasks';
      nativeTimeBtn.appendChild(span);
      nativeTimeBtn.addEventListener('click', () => {
        this.closePopover();
        const res = taskService.openNativeDateTime(task);
        if (res.message) {
          onNotify(res.message, res.ok ? 'info' : 'error');
        }
      });
      footer.appendChild(nativeTimeBtn);
    }

    if (task.due) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'gtt-btn gtt-btn-text gtt-btn-danger-text';
      clearBtn.textContent = 'Сбросить';
      clearBtn.addEventListener('click', async () => {
        this.closePopover();
        const res = await taskService.setDueDate(task, null);
        if (!res.ok && res.message) {
          onNotify(res.message, 'error');
        }
      });
      footer.appendChild(clearBtn);
    }

    if (footer.childElementCount > 0) {
      popover.appendChild(footer);
    }

    row.appendChild(popover);
    this.activePopover = popover;

    // Position popover cleanly near the clicked trigger if needed
    anchor.setAttribute('aria-expanded', 'true');

    const handleDocClick = () => {
      anchor.removeAttribute('aria-expanded');
      this.closePopover();
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (!popover.isConnected || e.key === 'Escape') {
        handleDocClick();
      }
    };
    document.addEventListener('click', handleDocClick);
    document.addEventListener('keydown', handleEsc);
    this.documentClickCleanup = () => {
      document.removeEventListener('click', handleDocClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }

  private closePopover(): void {
    this.activePopover?.remove();
    this.activePopover = null;
    this.documentClickCleanup?.();
    this.documentClickCleanup = null;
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
    input.placeholder = 'Название подзадачи...';
    input.setAttribute('aria-label', 'Название подзадачи');

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'gtt-btn gtt-btn-primary gtt-btn-sm';
    submitBtn.textContent = 'Добавить';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'gtt-btn gtt-btn-subtle gtt-btn-sm';
    cancelBtn.textContent = 'Отмена';
    cancelBtn.addEventListener('click', () => {
      slot.replaceChildren();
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
        slot.replaceChildren();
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
        slot.replaceChildren();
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
    this.closePopover();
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
}
