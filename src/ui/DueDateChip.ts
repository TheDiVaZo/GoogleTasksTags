import { t } from '../i18n/i18n';
import { formatDueDate, type FormattedDueDate } from './dateUtils';
import { Icons } from './icons';

export const TASK_DATE_FIELDS = ['due', 'deadline'] as const;
export type TaskDateField = typeof TASK_DATE_FIELDS[number];
export const taskDateIcons = { due: Icons.calendar, deadline: Icons.deadline };

export function updateDateHighlight(el: HTMLElement, date: FormattedDueDate | null, completed: boolean): void {
  el.classList.toggle('gtt-due-overdue', !completed && !!date?.isOverdue);
  el.classList.toggle('gtt-due-today', !completed && !!date?.isToday);
}

/** Editable dates on cards use a button. The parent editor shows read-only subtask dates. */
export function createTaskDateChip<K extends 'button' | 'time'>(
  tag: K, field: TaskDateField, value: string | undefined, completed: boolean,
): HTMLElementTagNameMap[K] | null {
  const date = formatDueDate(value);
  if (!date) return null;

  const chip = document.createElement(tag);
  chip.className = 'gtt-due-chip';
  chip.setAttribute('data-date-field', field);
  const title = t(tag === 'time' ? 'board.field.' + field : 'task.' + field + '.edit_title');
  chip.title = title;
  chip.setAttribute('aria-label', title + ', ' + date.label);
  if (tag === 'time') chip.setAttribute('datetime', date.ymd);
  updateDateHighlight(chip, date, completed);
  const label = document.createElement('span');
  label.textContent = date.label;
  chip.append(taskDateIcons[field](14), label);
  return chip;
}
