import { BOARDS } from '../domain/BoardDefinitions';
import { describe, expect, it } from 'vitest';
import {
  applyBoardView, canMatchCompleted, compileBoardView, countFilters, defaultBoardSettings, filterBoardView,
  isValidCondition, parseBoardSettings, usesTaskDates,
  type BoardSettings, type FilterCondition, type FilterExpression, type SortRule,
} from '../domain/BoardView';
import type { TaskItem, TaskTreeNode } from '../shared/types';

function node(title: string, task: Partial<TaskItem> = {}, subtasks: TaskItem[] = []): TaskTreeNode {
  return {
    task: {
      title, id: title, listId: 'list-1', listTitle: 'Inbox', status: 'needsAction',
      notes: '', displayNotes: '', tags: [], position: '', starred: false, ...task,
    },
    subtasks,
  };
}

function settings(...children: FilterExpression[]): BoardSettings {
  return { ...defaultBoardSettings(), filters: { operator: 'and', children } };
}

const done = node('Done', { status: 'completed', completed: new Date(2025, 11, 28, 12).toISOString() });
const active = node('Active');
const noSystemFilters = BOARDS.search.systemFilters('');

describe('system filters', () => {
  const pinned = node('Report', { starred: true }, [node('Check invoices').task]);
  const unpinned = node('Report', {}, pinned.subtasks);

  it.each(Object.entries(BOARDS))('keeps a completed card in place by default on %s', (_, board) => {
    const prefs = settings();
    const finished = node('Review', { starred: true, status: 'completed', tags: ['work'] });
    const next = node('Next', { starred: true });
    const tasks = [pinned, finished, next];
    expect(filterBoardView(tasks, prefs, board.systemFilters('')).map(match => match.node)).toEqual(tasks);
    expect(filterBoardView(tasks, prefs, board.systemFilters('review')).map(match => match.node)).toEqual([finished]);
    prefs.filters.children.push({ field: 'tags', operator: 'any', value: ['work'] });
    expect(filterBoardView(tasks, prefs, board.systemFilters('')).map(match => match.node)).toEqual([finished]);
  });

  it.each(Object.entries(BOARDS))('applies live search on %s without changing the user tree', (_, board) => {
    const prefs = settings();
    expect(applyBoardView([pinned], prefs, board.systemFilters('missing'))).toEqual([]);
    expect(applyBoardView([pinned], prefs, board.systemFilters('  invoices '))).toEqual([
      { node: pinned, matchedInSubtask: true },
    ]);
    expect(applyBoardView([pinned], prefs, board.systemFilters('   '))).toHaveLength(1);
    expect(prefs).toEqual(defaultBoardSettings());
    expect(board.allowsField('search')).toBe(false);
  });

  it('keeps Starred mandatory outside negated user groups, including after a reset', () => {
    const prefs = settings({
      operator: 'or', negated: true, children: [
        { field: 'title', operator: 'contains', value: 'blocked' },
        { field: 'tags', operator: 'any', value: ['blocked'] },
      ],
    });
    const tasks = [unpinned, node('Other', { starred: true }), pinned,
      node('Blocked report', { starred: true })];
    expect(applyBoardView(tasks, prefs, BOARDS.starred.systemFilters('report')).map(m => m.node))
      .toEqual([pinned]);
    expect(countFilters(prefs.filters)).toBe(2);
    const reset = defaultBoardSettings();
    expect(applyBoardView([unpinned, pinned], reset, BOARDS.starred.systemFilters('')).map(m => m.node))
      .toEqual([pinned]);
    expect(applyBoardView([unpinned, pinned], reset, BOARDS.tags.systemFilters(''))).toHaveLength(2);
  });

  it('does not expose the fixed star rule as an editable field or accept it from storage', () => {
    expect(BOARDS.starred.allowsField('starred')).toBe(false);
    expect(BOARDS.lists.allowsField('starred')).toBe(true);
    const prefs = settings({ field: 'starred', operator: 'no' });
    expect(parseBoardSettings(prefs, 'starred')).toEqual(defaultBoardSettings());
    expect(parseBoardSettings(prefs, 'native')).toEqual(prefs);
    expect(applyBoardView([unpinned, pinned], prefs, BOARDS.starred.systemFilters(''))).toEqual([]);
  });

  it('preserves star restrictions when the user explicitly asks for completed tasks', () => {
    const prefs = settings({ field: 'status', operator: 'completed' });
    const completed = node('Finished', { starred: true, status: 'completed' });
    const matches = applyBoardView([done, completed, pinned], prefs, BOARDS.starred.systemFilters(''));
    expect(matches.map(result => result.node)).toEqual([completed]);
  });
});

describe('board filtering', () => {
  it('sorts by completion date without filtering out either status', () => {
    const prefs = settings();
    prefs.sorting = [{ field: 'completed', direction: 'desc' }];
    expect(applyBoardView([active, done], prefs, noSystemFilters).map(result => result.node)).toEqual([done, active]);
  });

  it('restricts results to active tasks with an explicit status or negation', () => {
    const onlyActive = settings({ field: 'status', operator: 'needsAction' });
    expect(applyBoardView([done, active], onlyActive, noSystemFilters).map(result => result.node)).toEqual([active]);
    const notDone = settings({ field: 'status', operator: 'completed', negated: true });
    expect(canMatchCompleted(notDone.filters)).toBe(false);
    expect(compileBoardView(notDone, noSystemFilters).matches(done)).toBe(false);
  });

  it('honors explicit status and completion-date filters, including existing OR workarounds', () => {
    const negatedActive = settings({
      operator: 'and', negated: true, children: [{ field: 'status', operator: 'needsAction' }],
    });
    expect(canMatchCompleted(negatedActive.filters)).toBe(true);
    expect(applyBoardView([active, done], negatedActive, noSystemFilters).map(result => result.node)).toEqual([done]);
    const all = settings({
      operator: 'or',
      children: [{ field: 'status', operator: 'completed' }, { field: 'status', operator: 'needsAction' }],
    });
    expect(applyBoardView([active, done], all, noSystemFilters)).toHaveLength(2);
    const byDate = settings({ field: 'completed', operator: 'on', value: '2025-12-28' });
    expect(applyBoardView([done, active], byDate, noSystemFilters).map(result => result.node)).toEqual([done]);
  });

  it('keeps native pagination only for branches that could match a completed task', () => {
    const activeOnly = { field: 'status', operator: 'needsAction' } as const;
    const byTitle = { field: 'title', operator: 'contains', value: 'Done' } as const;
    const prefs = settings({ operator: 'or', children: [activeOnly, byTitle] });
    expect(canMatchCompleted(prefs.filters)).toBe(true);
    expect(compileBoardView(prefs, noSystemFilters).matches(done)).toBe(true);
    expect(canMatchCompleted(settings(activeOnly, byTitle).filters)).toBe(false);
    const completed = { field: 'status', operator: 'completed' } as const;
    expect(canMatchCompleted({ operator: 'or', negated: true, children: [completed, byTitle] })).toBe(false);
    expect(canMatchCompleted({ operator: 'and', negated: true, children: [completed, byTitle] })).toBe(true);
    expect(canMatchCompleted({ field: 'due', operator: 'overdue' })).toBe(false);
  });

  it('combines search with A AND (B OR C) AND NOT D and keeps the full subtask tree', () => {
    const subtasks = [node('First').task, node('Second', { notes: 'Архитектура', displayNotes: 'Архитектура' }).task];
    const hit = node('Review', { tags: ['work'], starred: true }, subtasks);
    const prefs = settings(
      { field: 'tags', operator: 'any', value: ['work'] },
      {
        operator: 'or',
        children: [
          { field: 'starred', operator: 'yes' },
          { field: 'title', operator: 'startsWith', value: 'Urgent' },
        ],
      },
      { field: 'tags', operator: 'any', value: ['blocked'], negated: true },
    );
    const results = applyBoardView([
      hit,
      node('Unrelated', { tags: ['work'], starred: true }),
      node('Urgent', { tags: ['work', 'blocked'] }, subtasks),
      node('Other', { tags: ['work'] }, subtasks),
      node('Urgent', {}, subtasks),
    ], prefs, BOARDS.search.systemFilters('  АРХИТЕКТ  '));
    expect(countFilters(prefs.filters)).toBe(4);
    expect(results).toEqual([{ node: hit, matchedInSubtask: true }]);
    expect(results[0]?.node.subtasks).toBe(subtasks);
  });

  it('supports a search predicate anywhere in a tree but applies property filters only to the parent', () => {
    const parent = node('Parent', { notes: ':tags:work', tags: ['work'] }, [node('Child').task]);
    const tree = settings({
      operator: 'or', children: [
        { field: 'search', operator: 'contains', value: 'child' },
        { field: 'starred', operator: 'yes' },
      ],
    });
    expect(compileBoardView(tree, noSystemFilters).matches(parent)).toBe(true);
    expect(compileBoardView(settings({ field: 'title', operator: 'contains', value: 'child' }), noSystemFilters)
      .matches(parent)).toBe(false);
    expect(compileBoardView(settings({ field: 'notes', operator: 'empty' }), noSystemFilters).matches(parent)).toBe(true);
  });

  it('matches lists by ID, exact tags, counts, child statuses and cleaned notes', () => {
    const prefs = settings(
      { field: 'title', operator: 'endsWith', value: 'IEW' },
      { field: 'notes', operator: 'equals', value: 'план' },
      { field: 'tags', operator: 'all', value: ['work', 'team'] },
      { field: 'list', operator: 'any', value: ['list-2'] },
      { field: 'subtasks', operator: 'unfinished' },
      { field: 'subtaskCount', operator: 'equals', value: 2 },
      { field: 'tagCount', operator: 'gt', value: 1 },
      { field: 'tagCount', operator: 'lt', value: 3 },
    );
    const props = { displayNotes: 'План', listId: 'list-2', tags: ['team', 'work'] };
    const children = [active.task, done.task];
    const view = compileBoardView(prefs, noSystemFilters);
    expect(view.matches(node('Review', props, children))).toBe(true);
    expect(view.matches(node('Review', { ...props, listId: 'list-1' }, children))).toBe(false);
    expect(view.matches(node('Review', { ...props, tags: ['team', 'worker'] }, children))).toBe(false);
    const completedChildren = compileBoardView(settings({ field: 'subtasks', operator: 'allCompleted' }), noSystemFilters);
    expect(completedChildren.matches(node('Empty'))).toBe(false);
    expect(completedChildren.matches(node('Parent', {}, [done.task]))).toBe(true);
  });
});

describe('calendar filters', () => {
  it('requires calendar metadata for date sorting and nested date filters only', () => {
    const prefs = settings({ field: 'status', operator: 'completed' });
    expect(usesTaskDates(prefs)).toBe(false);
    prefs.sorting.push({ field: 'updated', direction: 'desc' });
    expect(usesTaskDates(prefs)).toBe(true);
    expect(usesTaskDates(settings({
      operator: 'or', negated: true, children: [{ field: 'due', operator: 'empty' }],
    }))).toBe(true);
  });

  it('distinguishes scheduled dates and deadlines and excludes completed tasks from overdue', () => {
    const now = new Date(2025, 11, 28);
    const dates = { due: '2025-12-29T00:00:00Z', deadline: '2025-12-27' };
    const late = node('Late', dates);
    const finished = node('Done', { ...dates, status: 'completed' });
    const overdue = { field: 'deadline', operator: 'overdue' } as const;
    const prefs = settings({ field: 'due', operator: 'tomorrow' }, overdue);
    const matches = compileBoardView(prefs, noSystemFilters, now).matches;
    expect(matches(late)).toBe(true);
    expect(matches(finished)).toBe(false);
    expect(canMatchCompleted(prefs.filters)).toBe(false);
    expect(canMatchCompleted({ ...overdue, negated: true })).toBe(true);
    expect(compileBoardView(settings({ ...overdue, negated: true }), noSystemFilters, now).matches(finished)).toBe(true);
  });
});

describe.each(['due', 'deadline'] as const)('calendar filters for %s', field => {
  const now = new Date(2025, 11, 28, 23, 30); // Sunday
  const days = ['2025-12-22', '2025-12-27', '2025-12-28', '2025-12-29', '2026-01-04', '2026-01-05'];
  const dateField = (day: string) => field === 'due' ? { due: day + 'T00:00:00.000Z' } : { deadline: day };
  const tasks = [...days.map(day => node(day, dateField(day))), node('Undated')];
  it.each<[FilterCondition['operator'], string[]]>([
    ['today', ['2025-12-28']],
    ['tomorrow', ['2025-12-29']],
    ['yesterday', ['2025-12-27']],
    ['overdue', ['2025-12-22', '2025-12-27']],
    ['thisWeek', days.slice(0, 3)],
    ['nextWeek', days.slice(3, 5)],
    ['empty', ['Undated']],
  ])('supports %s by local calendar days with Monday as week start', (operator, expected) => {
    const condition = { field, operator };
    expect(isValidCondition(condition)).toBe(true);
    const matches = applyBoardView(tasks, settings(condition), noSystemFilters, now);
    expect(matches.map(result => result.node.task.title)).toEqual(expected);
  });

  it('uses inclusive ranges and strict before/after, even across years', () => {
    const prefs = settings(
      { field, operator: 'between', value: ['2025-12-28', '2026-01-04'] },
      { field, operator: 'after', value: '2025-12-27' },
      { field, operator: 'before', value: '2026-01-05' },
    );
    expect(applyBoardView(tasks, prefs, noSystemFilters, now).map(result => result.node.task.title)).toEqual(days.slice(2, 5));
  });

  it('compares the calendar day to the local day of an update timestamp', () => {
    const prefs = settings(
      { field: 'updated', operator: 'on', value: '2025-12-28' },
      { field, operator: 'on', value: '2025-12-28' },
    );
    const task = node('Local', { ...dateField('2025-12-28'), updated: now.toISOString() });
    expect(compileBoardView(prefs, noSystemFilters, now).matches(task)).toBe(true);
  });
});

describe('board sorting', () => {
  it('can filter first in Google order without losing matches in subtasks', () => {
    const first = node('First', { tags: ['z'] }, [node('Look here').task]);
    const second = node('Look here', { tags: ['a'] });
    const tasks = [first, done, node('Other'), second];
    const prefs = settings();
    prefs.sorting = [{ field: 'tags', direction: 'asc' }];
    const filters = BOARDS.tags.systemFilters('look');
    expect(filterBoardView(tasks, prefs, filters)).toEqual([
      { node: first, matchedInSubtask: true }, { node: second, matchedInSubtask: false },
    ]);
    expect(applyBoardView(tasks, prefs, filters).map(match => match.node)).toEqual([second, first]);
  });

  it('respects precedence, preserves Google order for ties, and never mutates the input', () => {
    const a = node('A', { due: '2025-10-20' });
    const b = node('B', { due: '2025-10-21' });
    const c = node('C', { due: '2025-10-21' });
    const b2 = node('B', { due: '2025-10-21', id: 'b2' });
    const noDate = node('0');
    const input = Object.freeze([a, c, noDate, b2, b]);
    const order = (...sorting: SortRule[]) =>
      applyBoardView(input, { ...settings(), sorting }, noSystemFilters).map(result => result.node);
    expect(order()).toEqual(input);
    expect(order({ field: 'due', direction: 'desc' }, { field: 'title', direction: 'asc' }))
      .toEqual([b2, b, c, a, noDate]);
    expect(order({ field: 'due', direction: 'asc' })).toEqual([a, c, b2, b, noDate]);
  });

  it.each<[SortRule['field'], TaskTreeNode]>([
    ['list', node('High', { listTitle: 'Zoo' })],
    ['updated', node('High', { updated: '2025-01-02T10:01:00Z' })],
    ['completed', node('High', { completed: '2025-01-02T10:01:00Z', status: 'completed' })],
    ['starred', node('High', { starred: true })],
    ['subtaskCount', node('High', {}, [active.task])],
    ['tagCount', node('High', { tags: ['tag'] })],
  ])('sorts by %s in either direction', (field, high) => {
    const low = node('Low', { updated: '2025-01-02T10:00:00Z', completed: '2025-01-02T10:00:00Z' });
    const ascending = compileBoardView({ ...settings(), sorting: [{ field, direction: 'asc' }] }, noSystemFilters);
    const descending = compileBoardView({ ...settings(), sorting: [{ field, direction: 'desc' }] }, noSystemFilters);
    expect(ascending.compare(low, high)).toBeLessThan(0);
    expect(descending.compare(low, high)).toBeGreaterThan(0);
  });
});

describe('stored board preferences', () => {
  it.each(['native', 'lists', 'tags', 'starred', 'search'] as const)(
    'defaults, restores and resets sidebar visibility independently on %s', board => {
      const expected = board === 'search';
      expect(defaultBoardSettings(board).showHiddenTasks).toBe(expected);
      expect(parseBoardSettings(undefined, board).showHiddenTasks).toBe(expected);
      expect(parseBoardSettings({ hideEmpty: false }, board).showHiddenTasks).toBe(expected);
      expect(parseBoardSettings({ showHiddenTasks: 'true' }, board).showHiddenTasks).toBe(expected);
      expect(parseBoardSettings({ showHiddenTasks: !expected }, board).showHiddenTasks).toBe(!expected);
    },
  );

  it('remembers grouping without sort rules and rejects invalid or native grouping preferences', () => {
    const defaults = defaultBoardSettings();
    expect(defaults.groupBySort).toBe(false);
    for (const board of ['lists', 'tags', 'starred', 'search'] as const) {
      expect(parseBoardSettings({ groupBySort: true }, board)).toEqual({ ...defaultBoardSettings(board), groupBySort: true });
      expect(parseBoardSettings({ groupBySort: 'true' }, board)).toEqual(defaultBoardSettings(board));
    }
    const sorting = [{ field: 'tags', direction: 'asc' }];
    const custom = { ...defaults, groupBySort: true, sorting };
    expect(parseBoardSettings(custom, 'lists')).toEqual(custom);
    expect(parseBoardSettings(custom, 'native')).toEqual(defaults);
    expect(parseBoardSettings({ sorting }, 'tags')).toEqual({ ...defaults, sorting });
  });

  it('round-trips nested filters, sorting and empty-column visibility without transient queries', () => {
    const prefs = settings({
      operator: 'or', negated: true,
      children: [
        { field: 'tags', operator: 'any', value: ['work', 'study'] },
        { field: 'due', operator: 'between', value: ['2025-12-28', '2026-01-04'] },
      ],
    });
    prefs.sorting = [{ field: 'due', direction: 'asc' }];
    prefs.hideEmpty = false;
    expect(parseBoardSettings(JSON.parse(JSON.stringify({ ...prefs, query: 'private' })))).toEqual(prefs);
    expect(parseBoardSettings(settings({ field: 'search', operator: 'contains', value: 'private' })))
      .toEqual(defaultBoardSettings());
    expect(parseBoardSettings(settings({ field: 'title', operator: 'empty', value: 'stale' })))
      .toEqual(settings({ field: 'title', operator: 'empty' }));
  });

  it('rejects malformed rules without partially applying a negated tree or corrupting sort priority', () => {
    const invalid = settings({
      operator: 'and', negated: true, children: [
        { field: 'starred', operator: 'yes' },
        { field: 'due', operator: 'on', value: '2025-02-29' },
      ],
    });
    expect(parseBoardSettings({
      ...invalid,
      sorting: [
        { field: 'status', direction: 'asc' },
        { field: 'due', direction: 'desc' },
        { field: 'due', direction: 'asc' },
        { field: 'title', direction: 'invalid' },
      ],
    })).toEqual({ ...settings(), sorting: [{ field: 'due', direction: 'desc' }] });
    expect(isValidCondition({ field: '__proto__', operator: 'equals' })).toBe(false);
    expect(isValidCondition({ field: 'notes', operator: 'contains', value: '  ' })).toBe(false);
    expect(isValidCondition({ field: 'tagCount', operator: 'lt', value: -1 })).toBe(false);
    expect(isValidCondition({ field: 'tags', operator: 'any', value: [] })).toBe(false);
    expect(isValidCondition({ field: 'due', operator: 'between', value: ['2026-01-02', '2026-01-01'] }))
      .toBe(false);
    expect(isValidCondition({ field: 'due', operator: 'on', value: '2024-02-29' })).toBe(true);
  });
});
