import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SortGroup, SortGroupValue } from '../domain/BoardSorting';
import { t } from '../i18n/i18n';
import { addDaysYmd } from '../ui/dateUtils';
import { bindTagColor } from '../ui/tagColors';
import { renderSortGroup } from '../ui/TaskSortGroup';

vi.mock('../ui/tagColors', () => ({ bindTagColor: vi.fn() }));

class Part extends EventTarget {
  className = '';
  classList = { add() {} };
  children: Part[] = [];
  attributes = new Map<string, string>();
  title = '';
  textContent = '';
  append(...parts: Part[]) { this.children.push(...parts); }
  appendChild(part: Part) { this.append(part); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
}

function render(values: SortGroupValue[], collapsed = new Set<string>(), column = 'lists:one', tag?: string) {
  const nodes: SortGroup['nodes'] = [{
    task: {
      id: 'a', listId: 'one', listTitle: 'Work', title: 'Test', notes: '', displayNotes: '',
      tags: [], status: 'needsAction', position: '1', starred: false,
    },
    subtasks: [],
  }];
  const cards = document.createElement('div');
  const group = { values, key: JSON.stringify(values), nodes };
  const section = renderSortGroup(group, cards, column, tag, collapsed) as unknown as Part;
  const toggle = section.children[0]!.children[0]!;
  return { cards, toggle };
}

describe('sort group headings', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { createElement: () => new Part(), createElementNS: () => new Part() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows a count for one task and labels values in priority order, including colored tags', () => {
    const { toggle } = render([
      { field: 'due', value: addDaysYmd(1) }, { field: 'tags', value: ['A', 'B'] }, { field: 'starred', value: 1 },
    ]);
    expect(toggle.children.at(-1)?.textContent).toBe('1');
    expect(toggle.title.split(' · ')).toEqual([
      t('board.field.due') + ' — ' + t('date.tomorrow'),
      t('board.field.tags') + ' — A, B',
      t('board.field.starred') + ' — ' + t('group.starred'),
    ]);
    expect(vi.mocked(bindTagColor).mock.calls.map(([, name]) => name)).toEqual(['A', 'B']);
    expect(toggle.attributes.get('aria-label')).toContain(t('board.task_count', { count: 1 }));
  });

  it('distinguishes untagged tasks from tasks with only the column tag', () => {
    const values: SortGroupValue[] = [{ field: 'tags', value: null }];
    expect(render(values).toggle.title).toContain(t('starred.untagged'));
    expect(render(values, new Set(), 'tags:Work', 'Work').toggle.title).toContain(t('group.noOtherTags'));
  });

  it.each([[0, 'group.incomplete'], [1, 'group.completed']] as const)('labels status %i in mixed groups', (value, label) => {
    const { toggle } = render([{ field: 'status', value }, { field: 'title', value: 'Demo' }]);
    expect(toggle.title).toContain(t('board.field.status') + ' — ' + t(label));
    expect(toggle.children[1]?.children[0]?.children.at(-1)?.textContent).toBe(t(label));
  });

  it('keeps a group collapsed on redraw only in the corresponding column and view', () => {
    const values: SortGroupValue[] = [{ field: 'due', value: null }];
    const state = new Set<string>();
    const first = render(values, state);
    expect(first.toggle.attributes.get('aria-controls')).toBe(first.cards.id);
    first.toggle.dispatchEvent(new Event('click'));
    expect(first.cards.hidden).toBe(true);
    const next = render(values, state);
    expect(next.toggle.attributes.get('aria-expanded')).toBe('false');
    expect(next.cards.hidden).toBe(true);
    expect(render(values, state, 'lists:two').cards.hidden).toBe(false);
    expect(render([{ field: 'updated', value: null }], state).cards.hidden).toBe(false);
    expect(render(values).cards.hidden).toBe(false);
    next.toggle.dispatchEvent(new Event('click'));
    expect(next.toggle.attributes.get('aria-expanded')).toBe('true');
    expect(render(values, state).cards.hidden).toBe(false);
  });
});
