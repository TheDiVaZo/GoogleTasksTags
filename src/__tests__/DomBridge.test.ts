import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectCandidateDomIds,
  DomBridge,
  isDateTimeDialogButtonLabel,
  matchesTaskInDomIdSet,
} from '../integration/DomBridge';

class NativeElement {
  private readonly children: NativeElement[] = [];
  constructor(readonly selectors: string[], readonly parentElement?: NativeElement) {
    parentElement?.children.push(this);
  }
  matches(selector: string) {
    return selector.split(', ').some(part => this.selectors.includes(part));
  }
  closest(selector: string): NativeElement | undefined {
    return this.matches(selector) ? this : this.parentElement?.closest(selector);
  }
  querySelector(selector: string): NativeElement | undefined {
    return this.children.find(child => child.matches(selector) || child.querySelector(selector));
  }
  getAttribute = vi.fn(() => 'new');
}

function observe() {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('Element', NativeElement);
  const body = new NativeElement([]);
  vi.stubGlobal('document', { body, querySelector: () => null });
  let notify!: (records: object[]) => void;
  let options!: MutationObserverInit;
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe(_target: unknown, init: MutationObserverInit) { options = init; }
    disconnect() {}
  });
  const changed = vi.fn();
  const active = vi.fn(() => false);
  const stop = new DomBridge().observeNativeChanges(changed, active);
  const column = new NativeElement(['[data-task-list-id]'], body);
  const task = new NativeElement(['[data-task-id]'], column);
  const children = (target: NativeElement, addedNodes: object[], removedNodes: object[] = []) =>
    ({ type: 'childList', target, addedNodes, removedNodes });
  const attribute = (target: NativeElement, attributeName: string, oldValue = 'old') => {
    expect(options.attributeFilter).toContain(attributeName);
    expect(options.attributeOldValue).toBe(true);
    return { type: 'attributes', target, attributeName, oldValue };
  };
  return { body, column, task, changed, active, notify, children, attribute, stop };
}

describe('DomBridge.observeNativeChanges', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ignores menus, tooltips, hover repaints and extension controls on a page observed from body', () => {
    const { task, column, body, notify, changed, children, attribute } = observe();
    const menu = new NativeElement(['[role="menu"]']);
    const option = new NativeElement(['[data-task-list-id]'], menu);
    const field = new NativeElement(['[jsname="NorrI"]', '[data-rendered-value]'], task);
    const editor = new NativeElement(['.gtt-editor'], body);
    const toolbar = new NativeElement(['[data-gtt-list-actions]'], column);
    const toggle = new NativeElement(['[aria-pressed]'], toolbar);
    notify([
      children(body, [new NativeElement(['[role="tooltip"]'])]),
      children(column, [menu]), children(column, [], [menu]), attribute(option, 'aria-checked'),
      children(new NativeElement(['html-blob'], field), [new NativeElement(['a'])]),
      children(field, [new NativeElement(['textarea'])]),
      children(task, [new NativeElement(['[data-gtt-native-edit]'])]),
      children(column, [toolbar]), attribute(toggle, 'aria-pressed'),
      children(editor, [new NativeElement(['[data-task-id]'])]),
      attribute(task, 'class', 'KYeDle og1JP'), attribute(field, 'data-rendered-value', 'new'),
    ]);
    vi.runAllTimers();
    expect(changed).not.toHaveBeenCalled();
  });

  it('recognizes in-place edits, completion, parent and list changes, and new or removed rows', () => {
    const { task, column, body, notify, changed, children, attribute } = observe();
    const button = new NativeElement([], task);
    const wrapper = new NativeElement([]);
    new NativeElement(['[data-task-id]'], wrapper);
    const heading = new NativeElement(['h2'], column);
    const records = [
      attribute(button, 'aria-pressed'), attribute(button, 'aria-checked'),
      attribute(task, 'class', 'KYeDle meoBpd'), attribute(task, 'data-parent-task-id'),
      attribute(new NativeElement(['[jsname="GYcwYe"]'], task), 'data-rendered-value'),
      attribute(column, 'data-title'), attribute(column, 'data-task-list-id'),
      { type: 'characterData', target: { parentElement: heading } },
      children(new NativeElement(['[jsname="o1L2mb"]'], task), [new NativeElement([])]),
      children(body, [column]), children(body, [], [column]), children(column, [], [wrapper]),
    ];
    for (const [i, record] of records.entries()) {
      notify([record]);
      vi.runAllTimers();
      expect(changed).toHaveBeenCalledTimes(i + 1);
    }
  });

  it('debounces mixed bursts without letting UI noise delay real edits and cancels on disconnect', () => {
    const { active, notify, changed, body, task, children, attribute, stop } = observe();
    const noise = children(body, [new NativeElement([])]);
    const edit = attribute(task, 'data-task-id');
    active.mockReturnValueOnce(true);
    notify([edit]);
    vi.runAllTimers();
    expect(changed).not.toHaveBeenCalled();
    notify([noise, edit]);
    vi.advanceTimersByTime(1000);
    notify([edit]);
    vi.advanceTimersByTime(1000);
    expect(changed).not.toHaveBeenCalled();
    notify([noise]);
    vi.advanceTimersByTime(500);
    expect(changed).toHaveBeenCalledTimes(1);
    notify([edit]);
    stop();
    vi.runAllTimers();
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('collectCandidateDomIds', () => {
  it('decodes unpadded Base64 Google Tasks API IDs to raw 16-char DOM IDs', () => {
    const rawDomId = '9HyvYbg2ERT11BB5';
    const apiBase64Id = btoa(rawDomId).replace(/=+$/g, '');

    const candidates = collectCandidateDomIds(apiBase64Id);

    expect(candidates).toContain(apiBase64Id);
    expect(candidates).toContain(rawDomId);
  });

  it('extracts raw DOM task ID from webViewLink even when API ID is opaque', () => {
    const candidates = collectCandidateDomIds(
      'opaque-api-id',
      'https://tasks.google.com/task/DsrmsTP3CcbT7v8H?hl=ru',
    );

    expect(candidates).toContain('opaque-api-id');
    expect(candidates).toContain('DsrmsTP3CcbT7v8H');
  });

  it('matches starred DOM IDs via both Base64-encoded API ID and webViewLink', () => {
    const rawDomId1 = '9HyvYbg2ERT11BB5';
    const apiBase64Id1 = btoa(rawDomId1).replace(/=+$/g, '');
    const starredDomIds = new Set([rawDomId1, 'DsrmsTP3CcbT7v8H']);

    expect(matchesTaskInDomIdSet(apiBase64Id1, undefined, starredDomIds)).toBe(true);
    expect(
      matchesTaskInDomIdSet(
        'opaque-api-id',
        'https://tasks.google.com/task/DsrmsTP3CcbT7v8H',
        starredDomIds,
      ),
    ).toBe(true);
    expect(matchesTaskInDomIdSet('other-id', undefined, starredDomIds)).toBe(false);
  });
});

describe('isDateTimeDialogButtonLabel', () => {
  it('matches Russian and English scheduled date chips and Date & Time buttons', () => {
    expect(
      isDateTimeDialogButtonLabel('Запланировано на пятница, 25 декабря 2026 г.', 'пт, 25 дек.'),
    ).toBe(true);
    expect(isDateTimeDialogButtonLabel('Запланировано на 6 дней назад', '6 дн. назад')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Дата и время', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Задать дату и время', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Date and time', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Scheduled for Today', 'Today')).toBe(true);
  });

  it('rejects quick preset buttons, clear-date buttons, and non-date task actions', () => {
    expect(isDateTimeDialogButtonLabel('', 'Сегодня')).toBe(false);
    expect(isDateTimeDialogButtonLabel('', 'Завтра')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Today', 'Today')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Удалить дату и время', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Clear date', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Добавить в помеченные', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Параметры задачи', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Добавить срок', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Срок выполнения', 'Сегодня')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Change deadline date', 'Tomorrow')).toBe(false);
  });
});
