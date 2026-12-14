import type { NativeTaskLookup } from '../data/TaskStore';
import { t } from '../i18n/i18n';
import { Icons } from '../ui/icons';
import { NATIVE_COLUMN } from './NativeBoard';

export const NATIVE_EDIT = '[data-gtt-native-edit]';
export type NativeEditHandler = (lookup: NativeTaskLookup, trigger: HTMLButtonElement) => Promise<void>;

export function nativeEditTarget(trigger: HTMLButtonElement): NativeTaskLookup | undefined {
  if (!trigger.isConnected || !trigger.checkVisibility({ checkVisibilityCSS: true })) return;
  const card = trigger.closest<HTMLElement>('[data-task-id]');
  const domTaskId = card?.dataset.taskId?.trim();
  const domListId = card?.closest<HTMLElement>(NATIVE_COLUMN)?.dataset.taskListId?.trim();
  if (domTaskId && domListId) return { domTaskId, domListId };
}

function blockCardAction(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function stopActivationKeys(event: KeyboardEvent): void {
  // Let the browser activate the button without also triggering Google's card shortcuts.
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
}

/** Mount alongside Google's actions, outside the menu and star controllers. */
export class NativeTaskEditButtons {
  private readonly owners = new WeakMap<HTMLElement, HTMLElement>();

  constructor(private readonly onEdit: NativeEditHandler) {}

  owns(button: HTMLElement): boolean {
    return this.owners.get(button) === button.closest('[data-task-id]');
  }

  sync(card: HTMLElement, isSubtask: boolean): void {
    const header = card.dataset.taskId && card.closest(NATIVE_COLUMN)
      ? card.querySelector<HTMLElement>('.NANCWd > .I85i7')
      : null;
    let button: HTMLButtonElement | undefined;
    for (const node of card.querySelectorAll<HTMLButtonElement>(NATIVE_EDIT)) {
      // A cloned card carries our attributes, but not our event listeners.
      if (header && !button && this.owners.get(node) === card && node.parentElement === header) {
        button = node;
      } else {
        this.owners.delete(node);
        node.remove();
      }
    }
    if (!header) return;

    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.gttNativeEdit = 'true';
      button.setAttribute('aria-haspopup', 'dialog');
      button.appendChild(Icons.edit(18));
      button.addEventListener('pointerdown', blockCardAction);
      button.addEventListener('mousedown', blockCardAction);
      button.addEventListener('dragstart', blockCardAction);
      button.addEventListener('keydown', stopActivationKeys);
      button.addEventListener('keyup', stopActivationKeys);
      button.addEventListener('click', this.handleClick);
      this.owners.set(button, card);
      header.appendChild(button);
    }
    const label = t(isSubtask ? 'editor.editSubtask' : 'editor.editTask');
    if (button.title !== label) {
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }

  restore(node: HTMLElement): void {
    const card = this.owners.get(node);
    if (!card?.isConnected || !card.closest(NATIVE_COLUMN)) return;
    const header = card.querySelector<HTMLElement>('.NANCWd > .I85i7');
    if (header && !header.querySelector(NATIVE_EDIT)) header.appendChild(node);
  }

  clear(): void {
    for (const button of document.querySelectorAll<HTMLElement>(NATIVE_EDIT)) {
      this.owners.delete(button);
      button.remove();
    }
  }

  private readonly handleClick = async (event: MouseEvent): Promise<void> => {
    blockCardAction(event);
    const button = event.currentTarget as HTMLButtonElement;
    const lookup = nativeEditTarget(button);
    if (!lookup || button.hasAttribute('aria-busy')) return;

    button.setAttribute('aria-busy', 'true');
    try {
      await this.onEdit(lookup, button);
    } finally {
      button.removeAttribute('aria-busy');
    }
  };
}
