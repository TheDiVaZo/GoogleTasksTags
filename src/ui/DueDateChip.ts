import { formatDueDate } from './dateUtils';
import { Icons } from './icons';

/** Cards use a button, while the parent editor only displays the subtask's date. */
export function createDueChip<K extends 'button' | 'time'>(
  tag: K, due: string | undefined, completed: boolean,
): HTMLElementTagNameMap[K] | null {
  const date = formatDueDate(due);
  if (!date) return null;

  const chip = document.createElement(tag);
  chip.className = 'gtt-due-chip';
  if (tag === 'time') chip.setAttribute('datetime', date.ymd);
  if (!completed) {
    if (date.isOverdue) chip.classList.add('gtt-due-overdue');
    else if (date.isToday) chip.classList.add('gtt-due-today');
  }
  const label = document.createElement('span');
  label.textContent = date.label;
  chip.append(Icons.calendar(14), label);
  return chip;
}
