import type { SortGroup, SortGroupValue } from '../domain/BoardSorting';
import { t } from '../i18n/i18n';
import { formatDueDate } from './dateUtils';
import { element } from './editor/ModalManager';
import { Icons } from './icons';
import { bindTagColor } from './tagColors';

interface GroupLabel {
  text: string;
  icon?: SVGSVGElement;
  tags?: readonly string[];
}

function groupLabel({ field, value }: SortGroupValue, columnTag?: string): GroupLabel {
  switch (field) {
    case 'tags':
      if (Array.isArray(value) && value.length) return { text: value.join(', '), tags: value };
      return { text: t(columnTag ? 'group.noOtherTags' : 'starred.untagged'), icon: Icons.labelTag(16) };
    case 'due':
    case 'deadline':
    case 'updated':
    case 'completed': {
      const date = typeof value === 'string' ? formatDueDate(value, 'long')?.label : undefined;
      if (field === 'deadline') return { text: date ?? t('group.noDeadline'), icon: Icons.deadline(16) };
      if (field === 'updated') return { text: date ?? t('group.noUpdated'), icon: Icons.schedule(16) };
      if (field === 'completed') return { text: date ?? t('group.noCompleted'), icon: Icons.tasks(16) };
      return { text: date ?? t('group.noDue'), icon: Icons.calendar(16) };
    }
    case 'status':
      return value
        ? { text: t('group.completed'), icon: Icons.checkboxChecked(17) }
        : { text: t('group.incomplete'), icon: Icons.checkboxUnchecked(17) };
    case 'starred':
      return value
        ? { text: t('group.starred'), icon: Icons.starFilled(17) }
        : { text: t('group.unstarred'), icon: Icons.starOutline(17) };
    case 'tagCount': return { text: String(value), icon: Icons.labelTag(16) };
    case 'subtaskCount': return { text: String(value), icon: Icons.addSubtask(16) };
    case 'list': return { text: value === null ? t('group.noList') : String(value), icon: Icons.list(16) };
    case 'title': return { text: value === null ? t('task.untitled') : String(value) };
  }
}

let nextGroupId = 0;

/** The group toggle is the only interactive element in the heading, including its chips. */
export function renderSortGroup(
  group: SortGroup, cards: HTMLElement, columnKey: string, columnTag: string | undefined,
  collapsed: Set<string>,
): HTMLElement {
  const key = JSON.stringify([columnKey, group.key]);
  const section = element('section', 'gtt-sort-group');
  const heading = element('h3', 'gtt-sort-group-heading');
  const toggle = element('button', 'gtt-sort-group-toggle');
  toggle.type = 'button';
  const arrow = element('span', 'gtt-sort-group-arrow');
  const values = element('span', 'gtt-sort-group-values');
  const labels: string[] = [];
  for (const item of group.values) {
    const { text, tags, icon } = groupLabel(item, columnTag);
    const field = element('span', 'gtt-sort-group-value');
    labels.push(t('board.field.' + item.field) + ' — ' + text);
    if (icon) field.append(icon);
    if (tags) {
      field.classList.add('gtt-sort-group-tags');
      for (const tag of tags) {
        const chip = element('span', 'gtt-tag-chip');
        bindTagColor(chip, tag);
        chip.append(element('span', 'gtt-tag-chip-label', tag));
        field.append(chip);
      }
    } else if (item.field !== 'starred' || group.values.length === 1) {
      field.append(element('span', 'gtt-sort-group-text', text));
    }
    if (item.field === 'starred' && item.value) field.classList.add('gtt-sort-group-starred');
    values.append(field);
  }
  const count = group.nodes.length;
  toggle.title = labels.join(' · ');
  toggle.setAttribute('aria-label', toggle.title + '. ' + t('board.task_count', { count }));
  cards.id = 'gtt-sort-group-' + ++nextGroupId;
  toggle.setAttribute('aria-controls', cards.id);
  toggle.append(arrow, values, element('span', 'gtt-sort-group-count', String(count)));
  const setExpanded = (expanded: boolean) => {
    cards.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
  };
  setExpanded(!collapsed.has(key));
  toggle.addEventListener('click', () => {
    const expand = cards.hidden === true;
    if (expand) collapsed.delete(key);
    else collapsed.add(key);
    setExpanded(expand);
  });
  heading.append(toggle);
  section.append(heading, cards);
  return section;
}
