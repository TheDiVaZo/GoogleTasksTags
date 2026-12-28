import { t } from '../../i18n/i18n';
import type { ThemeAdapter } from '../../integration/ThemeAdapter';

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(className: string, label: string, action: () => void, icon?: SVGElement): HTMLButtonElement {
  const node = element('button', className);
  node.type = 'button';
  if (icon) {
    node.title = label;
    node.setAttribute('aria-label', label);
    node.append(icon);
  } else node.textContent = label;
  node.addEventListener('click', action);
  return node;
}

/** Native modal dialogs isolate focus and stay mounted across board rerenders. */
export class ModalManager {
  private readonly stack: Array<{ dialog: HTMLDialogElement; release: () => void }> = [];

  constructor(private readonly theme: ThemeAdapter) {}

  get active(): boolean {
    return this.stack.length > 0;
  }

  show(dialog: HTMLDialogElement, close: () => void, save?: () => void): void {
    const previous = document.activeElement;
    const detach = this.theme.attach(dialog);
    const release = () => {
      detach();
      dialog.close();
      dialog.remove();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
    this.stack.push({ dialog, release });

    let outside = false;
    function isOutside(event: MouseEvent): boolean {
      const r = dialog.getBoundingClientRect();
      return event.target === dialog && (event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom);
    }
    dialog.addEventListener('pointerdown', event => { outside = isOutside(event); });
    dialog.addEventListener('click', event => {
      event.stopPropagation();
      if (outside && isOutside(event)) close();
      outside = false;
    });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && save) {
        event.preventDefault();
        if (!event.repeat) save();
      }
    });
    dialog.addEventListener('keyup', event => event.stopPropagation());
    document.body.append(dialog);
    dialog.showModal();
  }

  dismiss(dialog: HTMLDialogElement): void {
    if (this.stack.at(-1)?.dialog === dialog) this.stack.pop()?.release();
  }

  dispose(): void {
    while (this.stack.length) this.stack.pop()?.release();
  }

  confirmOpenParent(onSave: () => void, onDiscard: () => void, canSave: boolean): void {
    this.confirmChanges(t('editor.saveBeforeParent'), t('editor.saveBeforeParentInfo'), onDiscard, {
      save: onSave, canSave,
    });
  }

  confirmDiscard(onDiscard: () => void, reload = false): void {
    this.confirmChanges(t(reload ? 'editor.reloadTitle' : 'editor.discardTitle'), t('editor.discardInfo'), onDiscard, {
      reload,
    });
  }

  private confirmChanges(
    title: string, info: string, onDiscard: () => void,
    options: { save?: () => void; canSave?: boolean; reload?: boolean },
  ): void {
    const dialog = element('dialog', 'gtt-editor gtt-editor-confirm');
    dialog.setAttribute('aria-label', title);
    const cancel = () => this.dismiss(dialog);
    const accept = (action: () => void) => () => {
      cancel();
      action();
    };
    const actions = element('footer', 'gtt-editor-actions');
    actions.append(
      button('gtt-editor-secondary', t(options.save ? 'task.subtask.cancel' : 'editor.continue'), cancel),
      button('gtt-editor-danger', t(options.reload ? 'editor.reload' : 'editor.discard'), accept(onDiscard)),
    );
    const save = options.save && accept(options.save);
    if (save) {
      const saveButton = button('gtt-editor-primary', t('editor.save'), save);
      saveButton.disabled = !options.canSave;
      actions.append(saveButton);
    }
    dialog.append(element('h2', '', title), element('p', '', info), actions);
    this.show(dialog, cancel, options.canSave ? save : undefined);
  }
}
