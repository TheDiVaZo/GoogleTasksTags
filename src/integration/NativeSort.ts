export const GROUP_HEADER = '[role="listitem"][data-type="1"]';

/** During a redraw the column and its menu may disagree. Only mode 1 is manual. */
export function isManualOrder(column: HTMLElement): boolean {
  const mode = column.dataset.sortOrder;
  if (mode !== undefined && mode !== '1') return false;
  const menus = column.querySelectorAll<HTMLElement>('[data-active-list-sort-order]');
  for (const menu of menus) {
    if (menu.dataset.activeListSortOrder !== '1') return false;
  }
  return mode === '1' || menus.length > 0;
}

/** Restore only flags we changed and Google hasn't since rewritten, even to "false". */
export class NativeSortLocks {
  private readonly locked = new Map<HTMLElement, string>();
  private observer?: MutationObserver;

  private readonly forget = (records: MutationRecord[]): void => {
    for (const record of records) {
      const element = record.target as HTMLElement;
      const key = record.attributeName;
      if (key && (key === this.locked.get(element) || record.oldValue !== element.getAttribute(key))) {
        this.locked.delete(element);
      }
    }
  };

  sync(requested: ReadonlyMap<HTMLElement, string>): void {
    if (this.observer) {
      this.forget(this.observer.takeRecords());
      this.observer.disconnect();
    }
    for (const [element, key] of this.locked) {
      if (requested.get(element) === key) continue;
      if (element.getAttribute(key) === 'false') element.setAttribute(key, 'true');
      this.locked.delete(element);
    }
    for (const [element, key] of requested) {
      if (element.getAttribute(key) !== 'true') continue;
      element.setAttribute(key, 'false');
      this.locked.set(element, key);
    }
    for (const [element, key] of this.locked) {
      this.observer ??= new MutationObserver(this.forget);
      this.observer.observe(element, {
        attributeOldValue: true,
        attributeFilter: [key, 'data-task-id', 'data-task-list-id'],
      });
    }
  }
}
