import { describe, expect, it } from 'vitest';
import { sortColumn } from '../domain/BoardSorting';
import { defaultBoardSettings, parseBoardSettings, type BoardSettings, type SortField } from '../domain/BoardView';
import type { TaskItem, TaskTreeNode } from '../shared/types';

function row(id: string, fields: Partial<TaskItem> = {}, subtasks: TaskItem[] = []): TaskTreeNode {
  return {
    task: {
      id, title: id, status: 'needsAction', notes: '', displayNotes: '', listId: 'l', listTitle: 'List',
      position: '', tags: [], starred: false, ...fields,
    },
    subtasks,
  };
}

function by(...fields: SortField[]): BoardSettings {
  return {
    ...defaultBoardSettings(), groupBySort: true,
    sorting: fields.map(field => ({ field, direction: 'asc' })),
  };
}

describe('sorting and grouping by tags', () => {
  it('uses ordered tag sets, sorts prefixes first and preserves Google order within a tie', () => {
    const a = row('First', { tags: ['B', 'A'] });
    const b = row('Second', { tags: ['A', 'B'] });
    const prefix = row('Prefix', { tags: ['A'] });
    const other = row('Other', { tags: ['C', 'A'] });
    const empty = row('Empty');
    Object.freeze(a.task.tags);
    const source = Object.freeze([a, empty, other, b, prefix]);
    const prefs = by('tags');
    const ascending = sortColumn(source, prefs);
    expect(ascending.nodes).toEqual([prefix, a, b, other, empty]);
    expect(ascending.groups?.map(group => group.nodes)).toEqual([[prefix], [a, b], [other], [empty]]);
    expect(ascending.groups?.map(group => group.values[0]?.value)).toEqual([['A'], ['A', 'B'], ['A', 'C'], null]);
    prefs.sorting[0]!.direction = 'desc';
    const descending = sortColumn(source, prefs);
    expect(descending.nodes).toEqual([other, a, b, prefix, empty]);
    expect(descending.groups?.[1]?.key).toBe(ascending.groups?.[1]?.key);
    expect(descending.groups?.[3]?.key).toBe(ascending.groups?.[3]?.key);
    expect(a.task.tags).toEqual(['B', 'A']);
  });

  it('excludes the current column tag from the tag value but counts the full set', () => {
    const a = row('A', { tags: ['Home', 'Urgent'] });
    const b = row('B', { tags: ['Home'] });
    const c = row('C', { tags: ['Urgent', 'Work'] });
    const prefs = by('tags', 'tagCount');
    const home = sortColumn([b, a], prefs, 'Home');
    const urgent = sortColumn([c, a], prefs, 'Urgent');
    expect(home.nodes).toEqual([a, b]);
    expect(home.groups?.map(g => g.values)).toEqual([
      [{ field: 'tags', value: ['Urgent'] }, { field: 'tagCount', value: 2 }],
      [{ field: 'tags', value: null }, { field: 'tagCount', value: 1 }],
    ]);
    expect(urgent.groups?.map(g => g.values[0]?.value)).toEqual([['Home'], ['Work']]);
    expect(sortColumn([b, a], { ...prefs, groupBySort: false }, 'Home').nodes).toEqual([a, b]);
    expect(sortColumn([b, a], prefs).nodes).toEqual([b, a]);
  });

  it('separates exact tag identities even when the collator considers them equivalent', () => {
    const a = row('A', { tags: ['Work'] });
    const b = row('B', { tags: ['work'] });
    const c = row('C', { tags: ['work', 'Work'] });
    const d = row('D', { tags: ['Work', 'work'] });
    const { groups } = sortColumn([a, b, c, d], by('tags'));
    expect(groups).toHaveLength(3);
    expect(groups?.find(group => group.nodes.includes(c))?.nodes).toEqual([c, d]);
  });
});

describe('column groups', () => {
  it('orders and groups by the parent status independently of completion timestamps', () => {
    const done = row('C', { status: 'completed' }, [row('C.1').task]);
    const open = row('Z', { completed: '2026-12-01T10:00:00Z' });
    const other = row('B', { status: 'completed', completed: '2026-12-01T10:00:00Z' });
    const tasks = [done, open, other];
    const prefs = by('status');
    expect(sortColumn(tasks, prefs).groups?.map(g => g.nodes)).toEqual([[open], [done, other]]);
    prefs.sorting[0]!.direction = 'desc';
    expect(sortColumn(tasks, prefs).groups?.map(g => g.nodes)).toEqual([[done, other], [open]]);
    expect(sortColumn(tasks, { ...by('status', 'title'), groupBySort: false }).nodes).toEqual([open, other, done]);
    expect(sortColumn(tasks, by('title', 'status')).nodes).toEqual([other, done, open]);
    expect(done.subtasks[0]?.id).toBe('C.1');
  });

  it('round-trips the status rule on all custom boards and keeps native sorting off', () => {
    const prefs = by('status', 'completed');
    for (const board of ['search', 'tags', 'starred', 'lists'] as const) {
      expect(parseBoardSettings(prefs, board)).toEqual(prefs);
    }
    expect(parseBoardSettings(prefs, 'native').sorting).toEqual([]);
  });

  it('groups equal deadlines, keeps undated tasks last in either direction and honors the scheduled date separately', () => {
    const first = row('A', { deadline: '2026-12-31', due: '2026-12-03' });
    const same = row('B', { deadline: '2026-12-31', due: '2026-12-02', status: 'completed' });
    const next = row('C', { deadline: '2027-01-01', due: '2026-12-01' });
    const missing = row('D', { due: '2026-12-01' });
    const tasks = [missing, next, first, same];
    const prefs = by('deadline');
    const { groups } = sortColumn(tasks, prefs);
    expect(groups?.map(group => group.nodes)).toEqual([[first, same], [next], [missing]]);
    expect(groups?.map(group => group.values[0]?.value)).toEqual(['2026-12-31', '2027-01-01', null]);
    prefs.sorting[0]!.direction = 'desc';
    expect(sortColumn(tasks, prefs).nodes).toEqual([next, first, same, missing]);
    expect(sortColumn(tasks, by('deadline', 'due')).nodes).toEqual([same, first, next, missing]);
  });

  it('leaves the column flat without an enabled switch and at least one rule', () => {
    const tasks = [row('B'), row('A')];
    expect(sortColumn(tasks, by())).toEqual({ nodes: tasks });
    const sorted = sortColumn(tasks, { ...by('title'), groupBySort: false });
    expect(sorted.nodes).toEqual([...tasks].reverse());
    expect(sorted.groups).toBeUndefined();
    expect(sortColumn([], by('starred')).groups).toEqual([]);
  });

  it('uses all rules for equality, retains singleton groups, and keeps subtasks attached', () => {
    const a = row('A', { due: '2026-12-14T00:00:00Z', starred: true }, [row('A.1').task]);
    const b = row('B', { due: '2026-12-14', starred: false });
    const c = row('C', { starred: true });
    const d = row('D', { due: '2026-12-14', starred: true });
    const prefs = by('due', 'starred');
    prefs.sorting[1]!.direction = 'desc';
    const { groups, nodes } = sortColumn([b, c, d, a], prefs);
    expect(groups?.map(group => group.nodes)).toEqual([[d, a], [b], [c]]);
    expect(groups?.flatMap(group => group.nodes)).toEqual(nodes);
    expect(groups?.[0]?.values).toEqual([{ field: 'due', value: '2026-12-14' }, { field: 'starred', value: 1 }]);
    expect(groups?.[2]?.values).toEqual([{ field: 'due', value: null }, { field: 'starred', value: 1 }]);
    expect(nodes[1]).toBe(a);
    expect(sortColumn([a], prefs).groups?.[0]?.key).toBe(groups?.[0]?.key);
    expect(sortColumn([a], by('starred', 'due')).groups?.[0]?.key).not.toBe(groups?.[0]?.key);
  });

  it('uses sort equivalence for grouping text and different keys for different fields', () => {
    const a = row('First', { title: 'List' });
    const b = row('Second', { title: ' list ' });
    const title = sortColumn([a, b], by('title')).groups!;
    const list = sortColumn([a, b], by('list')).groups!;
    expect(title.map(group => group.nodes)).toEqual([[a, b]]);
    expect(title[0]?.key).not.toBe(list[0]?.key);
  });

  it.each(['completed', 'updated'] as const)('uses local calendar days for %s only while grouping', field => {
    const stamp = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).toISOString();
    const a = row('A', { [field]: stamp(14, 23) });
    const b = row('B', { [field]: stamp(14, 0) });
    const c = row('C', { [field]: stamp(15, 0) });
    const invalid = row('Invalid', { [field]: 'invalid' });
    const missing = row('Missing');
    const source = [invalid, a, c, b, missing];
    const prefs = by(field);
    const grouped = sortColumn(source, prefs);
    expect(grouped.groups?.map(group => group.nodes)).toEqual([[a, b], [c], [invalid, missing]]);
    expect(grouped.groups?.map(group => group.values[0]?.value)).toEqual(['2026-12-14', '2026-12-15', null]);
    expect(sortColumn(source, { ...prefs, groupBySort: false }).nodes).toEqual([b, a, c, invalid, missing]);
  });

  it('lets a lower priority field order tasks on the same local day', () => {
    const last = row('Z', { updated: new Date(2026, 0, 1, 0).toISOString() });
    const first = row('A', { updated: new Date(2026, 0, 1, 23).toISOString() });
    const { groups } = sortColumn([last, first], by('updated', 'title'));
    expect(groups?.map(group => group.nodes)).toEqual([[first], [last]]);
  });
});
