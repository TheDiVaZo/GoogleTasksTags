import type { NativeTaskLookup } from '../data/TaskStore';
import { t } from '../i18n/i18n';
import type { TaskEditTarget } from '../shared/types';
import { Icons } from '../ui/icons';
import { NATIVE_COLUMN } from './NativeBoard';

export const NATIVE_EDIT = '[data-gtt-native-edit]';
export const NATIVE_DELETE = '[data-gtt-native-delete]';
export type NativeEditHandler = (
  lookup: NativeTaskLookup, trigger: HTMLButtonElement, target?: TaskEditTarget,
) => Promise<void>;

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
export class NativeTaskActionButtons {
  private readonly owners = new WeakMap<HTMLElement, HTMLElement>();

  constructor(
    private readonly selector: typeof NATIVE_EDIT | typeof NATIVE_DELETE,
    private readonly onAction: NativeEditHandler,
  ) {}

  owns(button: HTMLElement): boolean {
    return this.owners.get(button) === button.closest('[data-task-id]');
  }

  sync(card: HTMLElement, isSubtask: boolean): void {
    const header = card.dataset.taskId && card.closest(NATIVE_COLUMN)
      ? card.querySelector<HTMLElement>('.NANCWd > .I85i7')
      : null;
    const showParent = this.selector === NATIVE_EDIT && isSubtask;
    let button: HTMLButtonElement | undefined;
    let parent: HTMLButtonElement | undefined;
    for (const node of card.querySelectorAll<HTMLButtonElement>(this.selector)) {
      // Google can clone the header or recycle a subtask card for a top-level task.
      const isParent = node.dataset.gttNativeEdit === 'parent';
      const keep = isParent ? showParent && !parent : !button;
      if (header && keep && this.owners.get(node) === card && node.parentElement === header) {
        if (isParent) parent = node;
        else button = node;
      } else {
        this.owners.delete(node);
        node.remove();
      }
    }
    if (!header) return;

    if (showParent) {
      this.label(parent ?? this.mount(card, header, true), t('editor.openParent'));
    }
    this.label(button ?? this.mount(card, header), this.selector === NATIVE_EDIT
      ? t(isSubtask ? 'editor.editSubtask' : 'editor.editTask')
      : t(isSubtask ? 'task.delete.subtask' : 'task.delete.task'));
  }

  private mount(card: HTMLElement, header: HTMLElement, parent = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    if (this.selector === NATIVE_EDIT) {
      button.dataset.gttNativeEdit = parent ? 'parent' : 'true';
      button.setAttribute('aria-haspopup', 'dialog');
      button.appendChild(parent ? Icons.openParent(18) : Icons.edit(18));
    } else {
      button.dataset.gttNativeDelete = 'true';
      button.appendChild(Icons.trash(18));
    }
    button.addEventListener('pointerdown', blockCardAction);
    button.addEventListener('mousedown', blockCardAction);
    button.addEventListener('dragstart', blockCardAction);
    button.addEventListener('keydown', stopActivationKeys);
    button.addEventListener('keyup', stopActivationKeys);
    button.addEventListener('click', this.handleClick);
    this.owners.set(button, card);
    header.appendChild(button);
    return button;
  }

  private label(button: HTMLButtonElement, label: string): void {
    if (button.title !== label) {
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }

  restore(node: HTMLElement): void {
    const card = this.owners.get(node);
    if (!card?.isConnected || !card.closest(NATIVE_COLUMN)) return;
    const header = card.querySelector<HTMLElement>('.NANCWd > .I85i7');
    const selector = this.selector === NATIVE_DELETE ? NATIVE_DELETE :
      node.dataset.gttNativeEdit === 'parent' ? '[data-gtt-native-edit="parent"]' : '[data-gtt-native-edit="true"]';
    if (header && !header.querySelector(selector)) header.appendChild(node);
  }

  clear(root: ParentNode = document): void {
    for (const button of root.querySelectorAll<HTMLElement>(this.selector)) {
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
      if (button.dataset.gttNativeEdit === 'parent') await this.onAction(lookup, button, 'parent');
      else await this.onAction(lookup, button);
    } finally {
      button.removeAttribute('aria-busy');
    }
  };
}
