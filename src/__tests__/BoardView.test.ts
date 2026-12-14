import { describe, expect, it } from 'vitest';
import {
  applyBoardView, compileBoardView, countFilters, defaultBoardSettings, includesCompleted,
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

describe('board filtering', () => {
  it('excludes completed cards by default, including text matches and completion sorting', () => {
    const prefs = settings();
    prefs.sorting = [{ field: 'completed', direction: 'desc' }];
    expect(applyBoardView([done, active], prefs, '').map(result => result.node)).toEqual([active]);
    expect(applyBoardView([done, active], prefs, 'Done')).toEqual([]);
    const notDone = settings({ field: 'status', operator: 'completed', negated: true });
    expect(includesCompleted(notDone.filters)).toBe(false);
    expect(compileBoardView(notDone, '').matches(done)).toBe(false);
  });

  it('includes completed cards only on explicit status or completion-date requests', () => {
    const negatedActive = settings({
      operator: 'and', negated: true, children: [{ field: 'status', operator: 'needsAction' }],
    });
    expect(includesCompleted(negatedActive.filters)).toBe(true);
    expect(applyBoardView([active, done], negatedActive, '').map(result => result.node)).toEqual([done]);
    const all = settings({
      operator: 'or',
      children: [{ field: 'status', operator: 'completed' }, { field: 'status', operator: 'needsAction' }],
    });
    expect(applyBoardView([active, done], all, '')).toHaveLength(2);
    const byDate = settings({ field: 'completed', operator: 'on', value: '2025-12-28' });
    expect(applyBoardView([done, active], byDate, '').map(result => result.node)).toEqual([done]);
  });

  it('combines search with A AND (B OR C) AND NOT D and keeps the full subtask tree', () => {
    const subtasks = [node('First').task, node('Second', { notes: 'Архитектура' }).task];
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
    ], prefs, '  АРХИТЕКТ  ');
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
    expect(compileBoardView(tree, '').matches(parent)).toBe(true);
    expect(compileBoardView(settings({ field: 'title', operator: 'contains', value: 'child' }), '')
      .matches(parent)).toBe(false);
    expect(compileBoardView(settings({ field: 'notes', operator: 'empty' }), '').matches(parent)).toBe(true);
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
    const view = compileBoardView(prefs, '');
    expect(view.matches(node('Review', props, children))).toBe(true);
    expect(view.matches(node('Review', { ...props, listId: 'list-1' }, children))).toBe(false);
    expect(view.matches(node('Review', { ...props, tags: ['team', 'worker'] }, children))).toBe(false);
    const completedChildren = compileBoardView(settings({ field: 'subtasks', operator: 'allCompleted' }), '');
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

  const now = new Date(2025, 11, 28, 23, 30); // Sunday
  const due = (day: string) => node(day, { due: day + 'T00:00:00.000Z' });
  const days = ['2025-12-22', '2025-12-27', '2025-12-28', '2025-12-29', '2026-01-04', '2026-01-05'];
  const tasks = [...days.map(due), node('Undated')];
  it.each<[FilterCondition['operator'], string[]]>([
    ['today', ['2025-12-28']],
    ['tomorrow', ['2025-12-29']],
    ['yesterday', ['2025-12-27']],
    ['overdue', ['2025-12-22', '2025-12-27']],
    ['thisWeek', days.slice(0, 3)],
    ['nextWeek', days.slice(3, 5)],
    ['empty', ['Undated']],
  ])('supports %s by local calendar days with Monday as week start', (operator, expected) => {
    const matches = applyBoardView(tasks, settings({ field: 'due', operator }), '', now);
    expect(matches.map(result => result.node.task.title)).toEqual(expected);
  });

  it('uses inclusive ranges and strict before/after, even across years', () => {
    const prefs = settings(
      { field: 'due', operator: 'between', value: ['2025-12-28', '2026-01-04'] },
      { field: 'due', operator: 'after', value: '2025-12-27' },
      { field: 'due', operator: 'before', value: '2026-01-05' },
    );
    expect(applyBoardView(tasks, prefs, '', now).map(result => result.node.task.title)).toEqual(days.slice(2, 5));
  });

  it('interprets update timestamps in the local timezone and due dates as date-only values', () => {
    const prefs = settings(
      { field: 'updated', operator: 'on', value: '2025-12-28' },
      { field: 'due', operator: 'on', value: '2025-12-28' },
    );
    const task = node('Local', { due: '2025-12-28T00:00:00.000Z', updated: now.toISOString() });
    expect(compileBoardView(prefs, '', now).matches(task)).toBe(true);
  });
});

describe('board sorting', () => {
  it('respects precedence, preserves Google order for ties, and never mutates the input', () => {
    const a = node('A', { due: '2025-10-20' });
    const b = node('B', { due: '2025-10-21' });
    const c = node('C', { due: '2025-10-21' });
    const b2 = node('B', { due: '2025-10-21', id: 'b2' });
    const noDate = node('0');
    const input = Object.freeze([a, c, noDate, b2, b]);
    const order = (...sorting: SortRule[]) =>
      applyBoardView(input, { ...settings(), sorting }, '').map(result => result.node);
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
    const ascending = compileBoardView({ ...settings(), sorting: [{ field, direction: 'asc' }] }, '');
    const descending = compileBoardView({ ...settings(), sorting: [{ field, direction: 'desc' }] }, '');
    expect(ascending.compare(low, high)).toBeLessThan(0);
    expect(descending.compare(low, high)).toBeGreaterThan(0);
  });
});

describe('stored board preferences', () => {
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
