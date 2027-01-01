import { t } from '../i18n/i18n';
import { button, element } from './editor/ModalManager';
import { Icons } from './icons';

interface ColumnOptions {
  kind: 'list' | 'tag';
  title: string;
  heading: HTMLElement;
  onRename: (title: string) => void | Promise<void>;
  onDelete?: () => void | Promise<void>;
  container?: HTMLElement;
}

/** The Google header and our columns use the same controls and keyboard behavior. */
export function columnActions(options: ColumnOptions): HTMLElement {
  const { heading, title, kind, onRename, onDelete } = options;
  let busy = false;
  const actions = options.container ?? document.createElement('div');
  actions.className = 'gtt-column-actions';
  const renameLabel = kind === 'tag' ? t('tags.rename', { tag: title }) : t('column.renameList', { title });
  const edit = button('gtt-icon-btn', renameLabel, beginEdit, Icons.edit(17));
  actions.append(edit);
  if (onDelete) {
    const label = kind === 'tag' ? t('tags.delete', { tag: title }) : t('column.deleteList', { title });
    const trash = button('gtt-icon-btn gtt-icon-btn-danger', label, () => submit(trash, onDelete), Icons.trash(17));
    trash.setAttribute('aria-haspopup', 'dialog');
    actions.append(trash);
  }
  for (const type of ['pointerdown', 'mousedown', 'click', 'keydown']) {
    actions.addEventListener(type, event => event.stopPropagation());
  }

  async function submit(trigger: HTMLButtonElement, run: () => void | Promise<void>): Promise<void> {
    if (busy) return;
    const pending = run();
    if (!pending) return;
    busy = true;
    trigger.setAttribute('aria-busy', 'true');
    try {
      await pending;
    } finally {
      busy = false;
      trigger.removeAttribute('aria-busy');
    }
  }

  function beginEdit(): void {
    if (busy || !heading.isConnected || heading.classList.contains('gtt-column-renaming')) return;
    const input = element('input', 'gtt-column-name-input');
    input.value = title;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', renameLabel);
    let done = false;
    function finish(save: boolean, restoreFocus: boolean): void {
      if (done) return;
      done = true;
      const changed = input.value.trim();
      const active = heading.isConnected && actions.isConnected;
      heading.classList.remove('gtt-column-renaming');
      input.remove();
      if (!active) return;
      if (restoreFocus) edit.focus({ preventScroll: true });
      if (save && changed !== title) void submit(edit, () => onRename(changed));
    }
    input.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      finish(event.key === 'Enter', true);
    });
    for (const type of ['pointerdown', 'mousedown', 'click', 'input', 'keyup']) {
      input.addEventListener(type, event => event.stopPropagation());
    }
    input.addEventListener('blur', () => finish(true, false));
    heading.classList.add('gtt-column-renaming');
    heading.before(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  return actions;
}
