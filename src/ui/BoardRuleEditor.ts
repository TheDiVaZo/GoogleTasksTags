import {
  FILTER_OPERATORS,
  SORT_FIELDS,
  isValidCondition,
  type BoardSettings,
  type FilterCondition,
  type FilterExpression,
  type FilterField,
  type FilterGroup,
  type SortField,
  type SortRule,
} from '../domain/BoardView';
import { t } from '../i18n/i18n';
import { BOARDS } from '../domain/BoardDefinitions';
import type { BoardToolbarOptions } from './BoardToolbar';
import { Icons } from './icons';
import { bindTagColor } from './tagColors';

const fields = Object.keys(FILTER_OPERATORS) as FilterField[];
const fieldLabel = (field: string): string => t(`board.field.${field}`);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  if (text) element.textContent = text;
  return element;
}

function action(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = el('button', `gtt-board-action ${className}`, label);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function select<T extends string>(
  className: string, label: string, values: readonly T[], value: T,
  format: (item: T) => string, onChange: (item: T) => void,
): HTMLSelectElement {
  const input = el('select', className);
  input.setAttribute('aria-label', label);
  for (const item of values) input.add(new Option(format(item), item));
  input.value = value;
  input.addEventListener('change', () => onChange(input.value as T));
  return input;
}

function directionLabel(field: SortField, direction: SortRule['direction']): string {
  if (field === 'tags' || field === 'list' || field === 'title') return t(`board.text.${direction}`);
  if (field === 'starred' || field === 'status') return t(`board.${field}.${direction}`);
  if (field === 'tagCount' || field === 'subtaskCount') return t(`board.number.${direction}`);
  return t(`board.date.${direction}`);
}

function operatorLabel({ field }: FilterCondition, operator: string): string {
  if (field === 'subtasks') return t(`board.subtasks.${operator}`);
  if (field === 'list') return t('board.list.any');
  if (['today', 'tomorrow', 'yesterday'].includes(operator)) return t(`date.${operator}`);
  return t(`board.op.${operator}`);
}

/** Mutates a private draft. Only the toolbar's Apply button commits it. */
export class BoardRuleEditor {
  readonly root = el('div', 'gtt-board-rules');
  private readonly rows = new Map<FilterExpression | SortRule, HTMLElement>();
  private draggedIndex: number | null = null;

  constructor(
    private readonly kind: 'sort' | 'filter',
    private readonly draft: BoardSettings,
    private readonly options: BoardToolbarOptions,
  ) {
    this.render();
  }

  render(focus?: FilterExpression | SortRule): void {
    const scroll = this.root.scrollTop;
    this.root.replaceChildren();
    this.rows.clear();
    if (this.kind === 'sort') {
      this.renderSorting();
      this.renderOption('groupBySort', 'group-by-sort', 'board.group_by_sort');
    } else {
      this.root.append(this.renderGroup(this.draft.filters));
      if (!this.options.singleColumn) this.renderOption('hideEmpty', 'hide-empty', 'board.hide_empty');
      this.renderOption('showHiddenTasks', 'show-hidden-tasks',
        this.options.id === 'native' ? 'board.show_hidden_tags' : 'board.show_hidden_tasks');
    }
    this.root.scrollTop = scroll;
    if (focus) this.rows.get(focus)?.querySelector('select')?.focus();
  }

  private renderOption(
    key: 'groupBySort' | 'hideEmpty' | 'showHiddenTasks', className: string, labelKey: string,
  ): void {
    const label = el('label', 'gtt-board-option gtt-board-' + className);
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = this.draft[key];
    checkbox.disabled = key === 'groupBySort' && this.draft.sorting.length === 0;
    if (checkbox.disabled) label.title = t('board.group_by_sort_disabled');
    checkbox.addEventListener('change', () => { this.draft[key] = checkbox.checked; });
    label.append(checkbox, t(labelKey));
    this.root.append(label);
  }

  validate(): boolean {
    if (this.kind === 'sort') return true;
    this.root.querySelector('.gtt-board-error')?.remove();
    for (const [item, row] of this.rows) {
      if ('direction' in item) continue;
      const valid = 'children' in item
        ? item === this.draft.filters || item.children.length > 0
        : isValidCondition(item);
      if (valid) continue;
      const error = el('div', 'gtt-board-error', t('board.invalid'));
      error.setAttribute('role', 'alert');
      row.after(error);
      row.querySelector<HTMLElement>('input, summary, .gtt-board-add-rule')?.focus();
      error.scrollIntoView({ block: 'nearest' });
      return false;
    }
    return true;
  }

  private addButton(name: 'rule' | 'group', label: string, onClick: () => void): HTMLButtonElement {
    const button = action(`gtt-board-add-${name}`, label, onClick);
    button.prepend(Icons.plus(17));
    return button;
  }

  private remove(items: unknown[], index: number): HTMLButtonElement {
    const button = action('gtt-board-remove', '', () => {
      items.splice(index, 1);
      this.render();
    });
    button.append(Icons.close(16));
    button.title = t('board.remove');
    button.setAttribute('aria-label', button.title);
    return button;
  }

  private renderSorting(): void {
    const rules = this.draft.sorting;
    const unused = SORT_FIELDS.filter((field) =>
      BOARDS[this.options.id].allowsField(field) && !rules.some((rule) => rule.field === field));
    this.root.append(el('div', 'gtt-board-sort-hint', t(rules.length ? 'board.priority' : 'board.default')));
    rules.forEach((rule, index) => {
      const row = el('div', 'gtt-board-sort-row');
      this.rows.set(rule, row);
      const grip = el('button', 'gtt-board-grip');
      grip.type = 'button';
      grip.draggable = true;
      grip.title = t('board.move');
      grip.setAttribute('aria-label', grip.title);
      grip.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        this.moveRule(index, event.key === 'ArrowUp' ? index - 1 : index + 1);
      });
      grip.addEventListener('dragstart', (event) => {
        this.draggedIndex = index;
        event.stopPropagation();
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setDragImage(row, 10, 16);
        }
      });
      grip.addEventListener('dragend', () => { this.draggedIndex = null; });
      row.addEventListener('dragover', (event) => {
        if (this.draggedIndex === null) return;
        event.preventDefault();
        row.classList.toggle('gtt-board-drop', this.draggedIndex !== index);
      });
      row.addEventListener('dragleave', () => row.classList.remove('gtt-board-drop'));
      row.addEventListener('drop', (event) => {
        if (this.draggedIndex === null) return;
        event.preventDefault();
        event.stopPropagation();
        this.moveRule(this.draggedIndex, index);
      });
      const field = select('gtt-board-field', t('board.field'), SORT_FIELDS.filter((item) =>
        item === rule.field || unused.includes(item)), rule.field, fieldLabel, (value) => {
        rule.field = value;
        rule.direction = value === 'starred' ? 'desc' : 'asc';
        this.render(rule);
      });
      const direction = select('gtt-board-direction', t('board.direction'), ['asc', 'desc'] as const,
        rule.direction, (item) => directionLabel(rule.field, item), (value) => { rule.direction = value; });
      row.append(grip, field, direction, this.remove(rules, index));
      this.root.append(row);
    });
    const field = unused[0];
    if (field) this.root.append(this.addButton('rule', t('board.add_sort'), () => {
      const rule: SortRule = { field, direction: field === 'starred' ? 'desc' : 'asc' };
      rules.push(rule);
      this.render(rule);
    }));
  }

  private moveRule(from: number, to: number): void {
    this.draggedIndex = null;
    const rules = this.draft.sorting;
    if (from === to || !rules[to]) return;
    const rule = rules.splice(from, 1)[0]!;
    rules.splice(to, 0, rule);
    this.render();
    this.rows.get(rule)?.querySelector('button')?.focus();
  }

  private negate(item: FilterExpression): HTMLButtonElement {
    const toggle = action('gtt-board-not', t('board.not'), () => {
      item.negated = !item.negated;
      toggle.setAttribute('aria-pressed', String(item.negated));
    });
    toggle.title = t('board.negate');
    toggle.setAttribute('aria-pressed', String(!!item.negated));
    return toggle;
  }

  private renderGroup(group: FilterGroup, remove?: HTMLButtonElement): HTMLElement {
    const box = el('div', 'gtt-board-group');
    this.rows.set(group, box);
    const header = el('div', 'gtt-board-group-header');
    header.append(this.negate(group), select(
      'gtt-board-logic', t('board.logic'), ['and', 'or'] as const, group.operator,
      (item) => t(`board.${item}`), (value) => { group.operator = value; },
    ));
    if (remove) header.append(remove);
    box.append(header);
    group.children.forEach((item, index) => {
      const del = this.remove(group.children, index);
      box.append('children' in item ? this.renderGroup(item, del) : this.renderCondition(item, del));
    });
    const actions = el('div', 'gtt-board-group-actions');
    const add = (nested: boolean): void => {
      const rule: FilterCondition = { field: 'title', operator: 'contains' };
      group.children.push(nested ? { operator: group.operator === 'and' ? 'or' : 'and', children: [rule] } : rule);
      this.render(rule);
    };
    actions.append(
      this.addButton('rule', t('board.add_rule'), () => add(false)),
      this.addButton('group', t('board.add_group'), () => add(true)),
    );
    box.append(actions);
    return box;
  }

  private renderCondition(rule: FilterCondition, remove: HTMLButtonElement): HTMLElement {
    const row = el('div', 'gtt-board-condition');
    this.rows.set(rule, row);
    const available = fields.filter(BOARDS[this.options.id].allowsField);
    const field = select<FilterField>('gtt-board-field', t('board.field'), available, rule.field, fieldLabel, (value) => {
      rule.field = value;
      rule.operator = FILTER_OPERATORS[value][0];
      delete rule.value;
      this.render(rule);
    });
    const operator = select('gtt-board-operator', t('board.operator'), FILTER_OPERATORS[rule.field],
      rule.operator, (op) => operatorLabel(rule, op), (value) => {
        rule.operator = value;
        delete rule.value;
        this.render();
        this.rows.get(rule)?.querySelector<HTMLSelectElement>('.gtt-board-operator')?.focus();
      });
    row.append(this.negate(rule), field, operator);
    if (rule.operator !== 'empty') {
      if (rule.field === 'tags' || rule.field === 'list') {
        row.append(this.multiValue(rule));
      } else if (['title', 'notes', 'search'].includes(rule.field)) {
        row.append(this.input(rule, 'text'));
      } else if (rule.field === 'tagCount' || rule.field === 'subtaskCount') {
        row.append(this.input(rule, 'number'));
      } else if (rule.operator === 'between') {
        row.append(this.input(rule, 'date', 0), this.input(rule, 'date', 1));
      } else if (['before', 'after', 'on'].includes(rule.operator)) {
        row.append(this.input(rule, 'date'));
      }
    }
    row.append(remove);
    return row;
  }

  private input(rule: FilterCondition, type: 'text' | 'number' | 'date', index?: 0 | 1): HTMLInputElement {
    const input = el('input', 'gtt-board-value');
    input.type = type;
    if (type === 'number') input.min = '0';
    input.placeholder = t('board.value');
    input.setAttribute('aria-label', index === undefined ? input.placeholder : t(index ? 'board.to' : 'board.from'));
    if (index === undefined) {
      input.value = String(rule.value ?? '');
    } else {
      if (!Array.isArray(rule.value)) rule.value = ['', ''];
      input.value = rule.value[index] ?? '';
    }
    input.addEventListener('input', () => {
      if (index !== undefined && Array.isArray(rule.value)) rule.value[index] = input.value;
      else rule.value = type === 'number' ? input.valueAsNumber : input.value;
    });
    return input;
  }

  private multiValue(rule: FilterCondition): HTMLElement {
    const details = el('details', 'gtt-board-value gtt-board-choices');
    const summary = el('summary', '');
    const selected = new Set(Array.isArray(rule.value) ? rule.value : []);
    const choices = new Map<string, string>();
    const isTag = rule.field === 'tags';
    if (isTag) {
      for (const tag of this.options.getTags()) choices.set(tag, tag);
    } else {
      for (const list of this.options.getLists()) choices.set(list.id, list.title);
    }
    // A saved rule may reference a list or tag that has since been deleted.
    for (const id of selected) {
      if (!choices.has(id)) choices.set(id, isTag ? id : t('board.unknown_list'));
    }
    const update = (): void => {
      summary.textContent = Array.from(selected, (id) => choices.get(id)).join(', ') || t('board.choose');
      summary.title = summary.textContent;
    };
    update();
    const list = el('div', 'gtt-board-choices-list');
    for (const [id, name] of choices) {
      const item = el('label', '');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(id);
        else selected.delete(id);
        rule.value = [...selected];
        update();
      });
      const text = el('span', '', name);
      if (isTag) bindTagColor(text, id);
      item.append(checkbox, text);
      list.append(item);
    }
    if (!choices.size) list.textContent = t('board.no_values');
    details.append(summary, list);
    return details;
  }
}
