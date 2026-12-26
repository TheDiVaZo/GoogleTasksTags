import { TagParser } from '../../domain/TagParser';
import type { TaskDraft } from '../../domain/TaskEditorDraft';
import { i18n, t } from '../../i18n/i18n';
import type { GoogleTaskList } from '../../shared/types';
import { formatDueDate } from '../dateUtils';
import { taskDateIcons, type TaskDateField, updateDateHighlight } from '../DueDateChip';
import { Icons } from '../icons';
import { bindTagColor } from '../tagColors';
import { button, element } from './ModalManager';

interface Property {
  key: 'status' | 'list' | 'tags' | TaskDateField | 'updated';
  source: 'api' | 'description' | 'readonly';
  icon: (size: number) => SVGSVGElement;
  parentOnly?: boolean;
  render: () => HTMLElement;
}

export class TaskProperties {
  readonly element = element('dl', 'gtt-editor-properties');
  private readonly dates: HTMLInputElement[] = [];
  private readonly tags?: TagField;

  constructor(
    private readonly draft: TaskDraft,
    lists: readonly GoogleTaskList[],
    availableTags: () => readonly string[],
    private readonly onChange: () => void,
  ) {
    if (!draft.isSubtask) this.tags = new TagField(draft, availableTags, onChange);
    const properties: Property[] = [
      {
        key: 'status', source: 'api', icon: Icons.tasks,
        render: () => this.select('status', [
          { id: 'needsAction', title: t('board.op.needsAction') },
          { id: 'completed', title: t('board.op.completed') },
        ]),
      },
      {
        key: 'list', source: 'api', icon: Icons.list, parentOnly: true,
        render: () => this.select('list', lists),
      },
      {
        key: 'tags', source: 'description', icon: Icons.labelTag, parentOnly: true,
        render: () => this.tags!.element,
      },
      { key: 'due', source: 'api', icon: taskDateIcons.due, render: () => this.dateField('due') },
      { key: 'deadline', source: 'api', icon: taskDateIcons.deadline, render: () => this.dateField('deadline') },
      { key: 'updated', source: 'readonly', icon: Icons.schedule, render: () => this.updatedField() },
    ];
    for (const field of properties) {
      if (draft.isSubtask && field.parentOnly) continue;
      if (field.key === 'updated' && !draft.original?.updated) continue;
      const row = element('div', 'gtt-editor-property');
      row.dataset.property = field.key;
      row.dataset.source = field.source;
      const label = document.createElement('dt');
      label.append(field.icon(17), t('board.field.' + field.key));
      const value = document.createElement('dd');
      value.append(field.render());
      row.append(label, value);
      this.element.append(row);
    }
  }

  get hasPendingTag(): boolean { return !!this.tags?.input.value.trim(); }
  refreshTags(): void { this.tags?.refresh(); }
  closePopup(): boolean { return this.tags?.closePopup() ?? false; }
  flush(): boolean { return this.dates.every(input => input.reportValidity()) && (this.tags?.flush() ?? true); }

  private select(key: 'list' | 'status', entries: readonly GoogleTaskList[]): HTMLElement {
    const wrap = element('div', 'gtt-editor-select');
    const select = document.createElement('select');
    select.setAttribute('aria-label', t('board.field.' + key));
    const current = key === 'list' ? this.draft.listId : this.draft.status;
    if (!entries.some(item => item.id === current)) {
      select.add(new Option(this.draft.original?.listTitle ?? t('board.unknown_list'), current));
    }
    for (const item of entries) select.add(new Option(item.title, item.id));
    select.value = current;
    wrap.classList.toggle('is-complete', key === 'status' && current === 'completed');
    select.addEventListener('change', () => {
      if (key === 'list') this.draft.listId = select.value;
      else {
        this.draft.status = select.value === 'completed' ? 'completed' : 'needsAction';
        wrap.classList.toggle('is-complete', this.draft.status === 'completed');
        for (const input of this.dates) this.highlightDate(input);
      }
      this.onChange();
    });
    wrap.append(select, Icons.chevronDown(16));
    return wrap;
  }

  private highlightDate(input: HTMLInputElement): void {
    updateDateHighlight(input, formatDueDate(input.value), this.draft.status === 'completed');
  }

  private dateField(field: TaskDateField): HTMLElement {
    const wrap = element('div', 'gtt-editor-date-field');
    const input = element('input', 'gtt-editor-date');
    this.dates.push(input);
    input.type = 'date';
    input.min = '0001-01-01';
    input.max = '9999-12-31';
    input.value = this.draft[field];
    input.setAttribute('aria-label', t('board.field.' + field));
    const empty = element('span', 'gtt-editor-date-empty', t('editor.' + field + '.empty'));
    const refresh = () => {
      empty.hidden = !!input.value || input.validity.badInput;
      clear.hidden = !empty.hidden;
      this.highlightDate(input);
    };
    const update = () => {
      refresh();
      if (input.validity.valid) this.draft[field] = input.value;
      this.onChange();
    };
    input.addEventListener('input', update);
    const clear = button('gtt-editor-clear', t('editor.' + field + '.clear'), () => {
      input.value = '';
      update();
      input.focus();
    }, Icons.close(14));
    refresh();
    wrap.append(input, empty, clear);
    return wrap;
  }

  private updatedField(): HTMLElement {
    const time = document.createElement('time');
    time.dateTime = this.draft.original?.updated ?? '';
    const updated = new Date(time.dateTime);
    time.textContent = Number.isFinite(updated.getTime())
      ? updated.toLocaleString(i18n.getIntlLocale(), { dateStyle: 'medium', timeStyle: 'short' })
      : '—';
    return time;
  }
}

let nextTagListId = 0;

/** A local combobox keeps focus and suggestions inside the modal's top layer. */
class TagField {
  readonly element = element('div', 'gtt-editor-tags');
  readonly input = element('input', 'gtt-editor-tag-input');
  private readonly chips = element('div', 'gtt-editor-chips');
  private readonly popup = element('div', 'gtt-editor-suggestions');
  private available = new Set<string>();
  private active = -1;

  constructor(
    private readonly draft: TaskDraft,
    private loadTags: (() => readonly string[]) | undefined,
    private readonly onChange: () => void,
  ) {
    const entry = element('label', 'gtt-editor-tag-entry');
    const { input, popup } = this;
    popup.id = 'gtt-editor-tag-list-' + ++nextTagListId;
    popup.hidden = true;
    popup.setAttribute('role', 'listbox');
    popup.setAttribute('aria-label', t('board.field.tags'));
    popup.addEventListener('mousedown', event => event.preventDefault());
    popup.addEventListener('click', event => {
      const option = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[role="option"]') : null;
      if (option?.dataset.tag) this.add(option.dataset.tag);
    });
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = t('task.tag.add');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', t('tag_picker.input_aria'));
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', popup.id);
    input.setAttribute('aria-expanded', 'false');
    input.addEventListener('focus', () => this.suggest());
    input.addEventListener('click', () => { if (popup.hidden) this.suggest(); });
    input.addEventListener('input', () => { this.suggest(); this.onChange(); });
    input.addEventListener('blur', () => this.closePopup());
    input.addEventListener('keydown', event => this.keydown(event));
    entry.append(Icons.plus(16), input);
    this.element.append(this.chips, entry, popup);
    this.refresh();
  }

  refresh(): void {
    this.chips.replaceChildren();
    for (const tag of this.draft.tags) {
      this.available.add(tag);
      const chip = element('span', 'gtt-editor-chip');
      bindTagColor(chip, tag);
      const remove = button('gtt-editor-clear', t('task.tag.remove_aria', { tag }), () => {
        this.draft.tags = this.draft.tags.filter(item => item !== tag);
        this.refresh();
        this.onChange();
      }, Icons.close(14));
      chip.append(tag, remove);
      this.chips.append(chip);
    }
    if (!this.popup.hidden) this.suggest();
  }

  closePopup(): boolean {
    if (this.popup.hidden) return false;
    this.popup.hidden = true;
    this.active = -1;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    return true;
  }

  flush(): boolean {
    const name = this.input.value.trim();
    if (name && !TagParser.isValidTag(name)) {
      this.input.focus();
      this.suggest();
      return false;
    }
    if (name) this.add(name);
    this.closePopup();
    return true;
  }

  private add(tag: string): void {
    this.input.value = '';
    if (!this.draft.tags.includes(tag)) this.draft.tags.push(tag);
    this.refresh();
    this.onChange();
  }

  private keydown(event: KeyboardEvent): void {
    if (event.isComposing || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      const item = this.popup.children[this.active] as HTMLElement | undefined;
      if (item?.dataset.tag) this.add(item.dataset.tag);
      else if (this.flush()) this.suggest();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.popup.hidden) this.suggest();
      const options = this.popup.querySelectorAll<HTMLElement>('[role="option"]');
      if (!options.length) return;
      const up = event.key === 'ArrowUp';
      this.active = this.active < 0 ? (up ? options.length - 1 : 0)
        : (this.active + options.length + (up ? -1 : 1)) % options.length;
      options.forEach((option, i) => option.setAttribute('aria-selected', String(i === this.active)));
      const current = options[this.active]!;
      this.input.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    }
  }

  private suggest(): void {
    // Collect and sort suggestions only if this field is used. Keep removed chips available.
    if (this.loadTags) {
      this.available = new Set([...this.loadTags().filter(TagParser.isValidTag), ...this.available]);
      this.loadTags = undefined;
    }
    const query = this.input.value.trim();
    const selected = new Set(this.draft.tags);
    const pattern = query.toLowerCase();
    const matches = [...this.available].filter(tag => !selected.has(tag) && tag.toLowerCase().includes(pattern));
    const invalid = !!query && !TagParser.isValidTag(query);
    const canCreate = query && !invalid && !this.available.has(query);
    const { input, popup } = this;
    input.setAttribute('aria-invalid', String(invalid));
    input.removeAttribute('aria-activedescendant');
    this.active = -1;
    popup.replaceChildren();
    const option = (tag: string, label: string) => {
      const item = element('div', 'gtt-editor-suggestion', label);
      item.setAttribute('role', 'option');
      item.id = popup.id + '-' + popup.childElementCount;
      item.dataset.tag = tag;
      popup.append(item);
    };
    if (canCreate) option(query, t('tag_picker.create', { tag: query }));
    for (const tag of matches) option(tag, tag);
    if (!popup.childElementCount) {
      const hint = element('div', 'gtt-editor-tag-hint');
      hint.setAttribute('role', 'status');
      hint.textContent = invalid ? t('tag_picker.hint.invalid') : selected.has(query)
        ? t('tag_picker.hint.exists', { tag: query }) : t('tag_picker.empty.type_new');
      popup.append(hint);
    }
    popup.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
}
