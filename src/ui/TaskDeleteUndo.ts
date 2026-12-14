import { t } from '../i18n/i18n';
import type { TaskItem } from '../shared/types';

/** Each deletion gets its own undo action, even when the user switches boards. */
export function showTaskDeleteUndo(task: TaskItem, cancel: () => Promise<boolean>, remaining: number): () => void {
  if (typeof document === 'undefined') return () => {};
  let stack = document.querySelector<HTMLElement>('.gtt-delete-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.className = 'gtt-delete-stack';
    document.body.appendChild(stack);
  }

  const notice = document.createElement('div');
  notice.className = 'gtt-delete-notice';
  notice.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = t(task.parent ? 'task.delete.pendingChild' : 'task.delete.pending', {
    title: task.title || t('task.untitled'),
  });
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.textContent = t('task.delete.undo');
  undo.addEventListener('click', async () => {
    undo.disabled = true;
    try {
      if (await cancel()) dismiss();
    } catch {
      text.textContent = t('task.delete.cancelFailed');
      undo.disabled = false;
    }
  });
  notice.append(text, undo);
  stack.appendChild(notice);

  // The timer only controls the notice. Only the worker may commit or cancel the DELETE.
  function dismiss(): void {
    clearTimeout(timer);
    notice.remove();
    if (!stack?.childElementCount) stack?.remove();
  }
  const timer = setTimeout(dismiss, remaining);
  return dismiss;
}
