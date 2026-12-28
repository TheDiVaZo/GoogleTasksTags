import { describe, expect, it, vi } from 'vitest';
import { TaskStore } from '../data/TaskStore';
import { BOARDS } from '../domain/BoardDefinitions';
import { defaultBoardSettings, filterBoardView } from '../domain/BoardView';
import { TaskGroupingService } from '../domain/TaskGroupingService';
import type { TaskItem } from '../shared/types';

function makeTask(overrides: Partial<TaskItem> & { id: string; title: string }): TaskItem {
  return {
    listId: 'list-1',
    listTitle: 'Default',
    notes: '',
    displayNotes: '',
    tags: [],
    status: 'needsAction',
    position: '0001',
    starred: false,
    ...overrides,
  };
}

describe('TaskStore', () => {
  it('keeps manually created names through refresh without double counting or adding tasks', () => {
    const store = new TaskStore();
    const changed = vi.fn();
    store.subscribe(changed);
    store.setManualTags(new Set(['empty', 'used']));
    store.setManualTags(new Set(['used', 'empty']));
    expect(changed).toHaveBeenCalledOnce();
    const task = makeTask({ id: '1', title: 'One', tags: ['used', 'other'] });
    store.replaceAll([], [task]);
    expect(Object.fromEntries(store.getAllTagCounts())).toEqual({ empty: 0, used: 1, other: 1 });
    expect(store.getSnapshot().tasks).toEqual([task]);
    store.replaceAll([], []);
    expect(Object.fromEntries(store.getAllTagCounts())).toEqual({ empty: 0, used: 0 });
    store.setManualTags(new Set());
    expect(store.getAllTagCounts().size).toBe(0);
  });

  it('identifies list columns by ID, retaining the system list even with identical names', () => {
    const store = new TaskStore();
    const other = { id: btoa('another-id'), title: 'Default', isDefault: false };
    const primary = { id: 'list-1', title: 'Default', isDefault: true };
    const task = makeTask({ id: 'row', title: 'Parent' });
    store.replaceAll([other, primary], [task, { ...task, id: 'child', parent: task.id },
      { ...task, listId: other.id, id: 'other-task' }]);
    store.setSidebarListVisibility([{ domListId: '~default', title: 'Default', visible: false }]);
    expect(store.getVisibleLists()).toEqual([other]);
    expect(store.findListByDomId('Default')).toBeUndefined();
    expect(store.findListByDomId('~default')).toEqual(primary);
    expect(store.findListByDomId('another-id')).toEqual(other);
    expect(store.findNativeTaskById({ domTaskId: 'other-task', domListId: '~default' })).toBeUndefined();
    store.updateList({ id: primary.id, title: 'New name' });
    expect(store.findListByDomId('~default')).toEqual({ ...primary, title: 'New name' });
    expect(store.getSnapshot().tasks.map(t => t.listTitle)).toEqual(['New name', 'New name', 'Default']);
    store.removeList(other.id);
    expect(store.getVisibleLists()).toEqual([]);
    expect(store.getSnapshot().tasks.map(t => t.id)).toEqual(['row', 'child']);
  });

  it('applies a batch of live stars once and preserves tasks missing from that update', () => {
    const store = new TaskStore();
    store.replaceAll([], [
      makeTask({ id: '1', title: 'A' }),
      makeTask({ id: '2', title: 'B', starred: true }),
      makeTask({ id: '3', title: 'C', starred: true }),
    ]);
    const listener = vi.fn();
    store.subscribe(listener);
    const changes = new Map([['1', true], ['2', false]]);
    const resolve = (task: TaskItem) => changes.get(task.id);
    store.applyStarredStates(resolve);
    const updated = store.getSnapshot().tasks;
    expect(updated.map(task => task.starred)).toEqual([true, false, true]);
    store.applyStarredStates(resolve);
    expect(store.getSnapshot().tasks).toBe(updated);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('reconciles only successful bulk updates and moves the in-memory filter on completion', () => {
    const store = new TaskStore();
    const task = makeTask({ id: '1', title: 'Task', notes: 'text\n:tags:a,b', tags: ['a', 'b'] });
    store.replaceAll([], [task, { ...task, listId: 'other' }]);
    store.setHiddenTags(new Set(['a']));
    const event = {
      type: 'TAGS_CHANGED' as const, from: 'a', to: 'z', merged: false,
      changed: [{ listId: task.listId, taskId: task.id }],
    };
    store.applyRemoteChanges({ ...event, complete: false });
    expect(store.getSnapshot().tasks.map(t => t.notes)).toEqual(['text\n:tags:z,b', task.notes]);
    expect([...store.getHiddenTags()]).toEqual(['a']);
    store.applyRemoteChanges({ ...event, changed: [{ listId: 'other', taskId: '1' }], complete: true });
    expect([...store.getHiddenTags()]).toEqual(['z']);
    expect(store.getTaskTree()).toHaveLength(0);
  });

  it('synchronizes task deletion across all tag columns and removes its subtasks', () => {
    const store = new TaskStore();
    const grouping = new TaskGroupingService();
    const listener = vi.fn();
    store.subscribe(listener);

    store.replaceAll(
      [{ id: 'list-1', title: 'Default' }],
      [
        makeTask({ id: 't1', title: 'Shared Task', tags: ['work', 'priority-one'] }),
        makeTask({ id: 's1', title: 'Child Subtask', parent: 't1', position: '0001' }),
        makeTask({ id: 't2', title: 'Other Work Task', tags: ['work'] }),
      ],
    );

    expect(grouping.groupByTags(store.getTaskTree())).toHaveLength(2);

    store.removeTask('list-1', 't1');

    const remainingGroups = grouping.groupByTags(store.getTaskTree());
    expect(remainingGroups.map((g) => g.tag)).toEqual(['work']);
    expect(remainingGroups[0]?.nodes.map((n) => n.task.id)).toEqual(['t2']);
    expect(store.getSnapshot().tasks.map((t) => t.id)).toEqual(['t2']);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('builds task tree with sorted subtasks and never promotes subtasks to top-level', () => {
    const store = new TaskStore();
    store.replaceAll(
      [{ id: 'list-1', title: 'Default' }],
      [
        makeTask({ id: 'p1', title: 'Parent', position: '0001' }),
        makeTask({ id: 's2', title: 'Second', parent: 'p1', position: '0002' }),
        makeTask({ id: 's1', title: 'First', parent: 'p1', position: '0001' }),
        makeTask({ id: 'orphan', title: 'Orphan Subtask', parent: 'missing', position: '0001' }),
      ],
    );

    const tree = store.getTaskTree();
    expect(tree).toHaveLength(1);
    expect(tree[0]?.task.id).toBe('p1');
    expect(tree[0]?.subtasks.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('searches hidden lists, tags and subtasks without changing sidebar choices or revealing pending deletes', () => {
    const store = new TaskStore();
    const lists = [{ id: 'list-1', title: 'Visible' }, { id: 'list-2', title: 'Hidden' }];
    store.replaceAll(lists, [
      makeTask({ id: 'a', title: 'Visible' }),
      makeTask({ id: 'b', title: 'Tagged', tags: ['private', 'work'] }),
      makeTask({ id: 'c', title: 'In list', listId: 'list-2' }),
      makeTask({ id: 'd', title: 'Both', listId: 'list-2', tags: ['private'], starred: true }),
      makeTask({ id: 'sub', title: 'Deadline', parent: 'd', listId: 'list-2' }),
    ]);
    store.setHiddenTags(new Set(['private']));
    store.setSidebarListVisibility(lists.map(({ id, title }) => ({ domListId: id, title, visible: id === 'list-1' })));
    const settings = defaultBoardSettings('search');
    const matches = (query: string) => filterBoardView(
      store.getTaskTree(settings.showHiddenTasks), settings, BOARDS.search.systemFilters(query),
    );
    expect(matches('').map(m => m.node.task.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(matches('').filter(m => m.node.hiddenBySidebar).map(m => m.node.task.id)).toEqual(['b', 'c', 'd']);
    expect(matches('deadline')).toMatchObject([{
      matchedInSubtask: true, node: { task: { id: 'd' }, hiddenBySidebar: true, subtasks: [{ id: 'sub' }] },
    }]);
    expect(filterBoardView(store.getTaskTree(true), settings, BOARDS.starred.systemFilters(''))
      .map(m => m.node.task.id)).toEqual(['d']);
    settings.filters.children.push({ field: 'tags', operator: 'any', value: ['private'] });
    expect(matches('').map(m => m.node.task.id)).toEqual(['b', 'd']);
    expect(matches('in list')).toEqual([]);
    store.setPendingDelete('list-2', 'd', true);
    expect(matches('deadline')).toEqual([]);
    store.setPendingDelete('list-2', 'd', false);
    expect(matches('deadline')).toHaveLength(1);
    expect(store.getHiddenTags()).toEqual(new Set(['private']));
    expect(store.isListHiddenBySidebar('list-2')).toBe(true);
    expect(store.getTaskTree().map(node => node.task.id)).toEqual(['a']);
    store.setHiddenTags(new Set());
    store.setSidebarListVisibility(null);
    expect(store.getTaskTree(true).some(node => node.hiddenBySidebar)).toBe(false);
    expect(store.getSnapshot().tasks.some(task => 'hiddenBySidebar' in task)).toBe(false);
  });

  it('mirrors sidebar order and visibility without conflating identical names or reordering the picker', () => {
    const store = new TaskStore();
    const first = { id: 'first', title: 'Work' };
    const second = { id: btoa('real-id'), title: 'Work' };
    const third = { id: 'third', title: 'Work' };
    const firstEntry = { domListId: '~default', title: 'Work', visible: true };
    const secondEntry = { domListId: 'real-id', title: 'Work', visible: true };
    const thirdEntry = { domListId: 'third', title: 'Work', visible: false };
    store.setSidebarListVisibility([secondEntry, firstEntry, thirdEntry]);
    store.replaceAll([third, first, second], [
      makeTask({ id: 'a', title: 'Visible', listId: first.id }),
      makeTask({ id: 'b', title: 'Hidden tag', listId: second.id, tags: ['private'] }),
      makeTask({ id: 'c', title: 'Hidden list', listId: third.id }),
    ]);
    store.setHiddenTags(new Set(['private']));
    expect(store.getVisibleLists()).toEqual([second, first]);
    expect(store.getTaskTree().map(node => node.task.id)).toEqual(['a']);
    expect(store.isListHiddenBySidebar(third.id)).toBe(true);
    const listener = vi.fn();
    store.subscribe(listener);
    store.setSidebarListVisibility([firstEntry, thirdEntry, secondEntry]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getVisibleLists()).toEqual([first, second]);
    const created = { id: 'new', title: 'New list' };
    store.addList(created);
    expect(store.getVisibleLists()).toEqual([first, second, created]);
    expect(store.getVisibleLists(true)).toEqual([first, third, second, created]);
    expect(store.getSnapshot().lists).toEqual([third, first, second, created]);
    store.setSidebarListVisibility(null);
    expect(store.getVisibleLists()).toEqual([third, first, second, created]);
    expect(store.isListHiddenBySidebar(third.id)).toBe(false);
  });

  it('filters tasks by sidebar list visibility including ~default title mapping and toggles live', () => {
    const store = new TaskStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.replaceAll(
      [
        { id: 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA6MDow', title: 'Остальное' },
        { id: 'GA9FzB9UahYRgZdx', title: 'Универ' },
        { id: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок' },
      ],
      [
        makeTask({
          id: 't-default',
          listId: 'MTIzNDU2Nzg5MDEyMzQ1Njc4OTA6MDow',
          listTitle: 'Остальное',
          title: 'Default task',
          tags: ['home'],
        }),
        makeTask({
          id: 't-uni',
          listId: 'GA9FzB9UahYRgZdx',
          listTitle: 'Универ',
          title: 'University task',
          tags: ['study'],
        }),
        makeTask({
          id: 't-hidden',
          listId: 'Tjv4JINZWeUAYZOh',
          listTitle: 'Привести себя в порядок',
          title: 'Hidden list task',
          tags: ['health'],
        }),
      ],
    );

    // Hide "Привести себя в порядок" and default list ("~default" -> "Остальное")
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);

    expect(store.getTaskTree().map((n) => n.task.id)).toEqual(['t-uni']);
    expect(listener).toHaveBeenCalledTimes(2);

    // Re-applying identical visibility must not trigger redundant re-renders
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(listener).toHaveBeenCalledTimes(2);

    // Re-enable "~default" list -> its tasks immediately reappear
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: true },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: true },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual(['t-default', 't-uni']);
    expect(listener).toHaveBeenCalledTimes(3);

    // Unchecking all lists hides all tasks
    store.setSidebarListVisibility([
      { domListId: '~default', title: 'Остальное', visible: false },
      { domListId: 'GA9FzB9UahYRgZdx', title: 'Универ', visible: false },
      { domListId: 'Tjv4JINZWeUAYZOh', title: 'Привести себя в порядок', visible: false },
    ]);
    expect(store.getTaskTree()).toEqual([]);
  });

  it('hides multi-tag tasks and their subtasks when any of their tags is disabled, combined with list visibility', () => {
    const store = new TaskStore();
    store.replaceAll(
      [
        { id: 'list-1', title: 'Work' },
        { id: 'list-2', title: 'Personal' },
      ],
      [
        makeTask({
          id: 't-multi',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Multi-tag task',
          tags: ['alpha', 'beta'],
        }),
        makeTask({
          id: 's-multi',
          listId: 'list-1',
          listTitle: 'Work',
          parent: 't-multi',
          title: 'Subtask of multi',
        }),
        makeTask({
          id: 't-alpha-only',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Alpha only',
          tags: ['alpha'],
        }),
        makeTask({
          id: 't-untagged',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Untagged task',
          tags: [],
        }),
        makeTask({
          id: 't-personal-alpha',
          listId: 'list-2',
          listTitle: 'Personal',
          title: 'Personal alpha',
          tags: ['alpha'],
        }),
        makeTask({
          id: 't-completed-gamma',
          listId: 'list-1',
          listTitle: 'Work',
          title: 'Done gamma',
          tags: ['gamma'],
          status: 'completed',
        }),
      ],
    );

    // Check active tag counts (completed-only tag 'gamma' appears with 0)
    const counts = store.getAllTagCounts();
    expect(counts.get('alpha')).toBe(3);
    expect(counts.get('beta')).toBe(1);
    expect(counts.get('gamma')).toBe(0);

    // Disable 'beta' -> t-multi (which has alpha + beta) and its subtask must be hidden
    expect(store.toggleTagVisibility('beta')).toBe(false);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual([
      't-alpha-only',
      't-untagged',
      't-personal-alpha',
      't-completed-gamma',
    ]);

    // Also hide list-2 -> t-personal-alpha is hidden by list even though 'alpha' is enabled
    store.setSidebarListVisibility([
      { domListId: 'list-1', title: 'Work', visible: true },
      { domListId: 'list-2', title: 'Personal', visible: false },
    ]);
    expect(store.getTaskTree().map((n) => n.task.id)).toEqual([
      't-alpha-only',
      't-untagged',
      't-completed-gamma',
    ]);

    // Re-enable 'beta' -> t-multi reappears with its subtask, while list-2 remains hidden
    expect(store.toggleTagVisibility('beta')).toBe(true);
    const tree = store.getTaskTree();
    expect(tree.map((n) => n.task.id)).toEqual([
      't-multi',
      't-alpha-only',
      't-untagged',
      't-completed-gamma',
    ]);
    expect(tree[0]?.subtasks.map((s) => s.id)).toEqual(['s-multi']);
  });

  it('matches a native task and its completed subtask by encoded IDs or web links only', () => {
    const store = new TaskStore();
    const task = makeTask({ id: btoa('native-task').replace(/=+$/, ''), title: 'Same' });
    const child = makeTask({
      id: 'opaque', parent: task.id, title: task.title, status: 'completed',
      webViewLink: 'https://tasks.google.com/task/native-child/?example=1#section',
    });
    store.replaceAll([], [task, child]);

    expect(store.findNativeTaskById({ domTaskId: 'native-task', domListId: '~default' })).toBe(task);
    expect(store.findNativeTaskById({ domTaskId: 'native-child' })).toBe(child);
    expect(store.findNativeTaskById({ domTaskId: 'opaque', domListId: child.listId })).toBe(child);
    const stale = { domTaskId: 'missing', domListId: task.listId, title: task.title, rawNotes: task.notes };
    expect(store.findNativeTaskById(stale)).toBeUndefined();
    expect(store.findNativeTaskById({ ...stale, domTaskId: '' })).toBeUndefined();
    expect(store.findNativeTaskById({ domTaskId: task.id, domListId: 'other' })).toBeUndefined();
  });

  it('rejects ambiguous native IDs unless the list ID distinguishes exactly one task', () => {
    const store = new TaskStore();
    const task = makeTask({ id: 'shared', title: 'Task' });
    const second = { ...task, listId: btoa('other-list') };
    store.replaceAll([], [task, second]);
    const lookup = { domTaskId: task.id };
    expect(store.findNativeTaskById(lookup)).toBeUndefined();
    expect(store.findNativeTaskById({ ...lookup, domListId: '~default' })).toBeUndefined();
    expect(store.findNativeTaskById({ ...lookup, domListId: 'other-list' })).toBe(second);
    store.upsertTask({ ...second, id: 'other', webViewLink: 'https://tasks.google.com/task/shared' });
    expect(store.findNativeTaskById({ ...lookup, domListId: 'other-list' })).toBeUndefined();
  });

  it('counts matching aliases once per row and keeps the first parent for tag display', () => {
    const store = new TaskStore();
    const id = 'native-row';
    const encoded = btoa(id);
    const child = makeTask({ id, title: 'Child', parent: 'parent' });
    const parent = makeTask({
      id: encoded, title: 'First', tags: ['first'], listId: 'second-list',
      webViewLink: `https://tasks.google.com/task/${id}/?v=1#anchor`,
    });
    const other = makeTask({ id, title: 'Second', tags: ['second'], listId: 'third-list' });
    store.replaceAll([], [child, parent, other]);
    for (const domTaskId of [id, encoded]) {
      expect(store.findNativeTaskById({ domTaskId })).toBeUndefined();
      expect(store.findNativeTaskById({ domTaskId, domListId: '~default' })).toBeUndefined();
      expect(store.findNativeTaskById({ domTaskId, domListId: parent.listId })).toBe(parent);
      expect(store.getTaskTagsById(domTaskId)).toBe(parent.tags);
    }
    store.replaceAll([], [child, other, parent]);
    expect(store.getTaskTagsById(encoded)).toBe(other.tags);
    store.replaceAll([], [child]);
    expect(store.findNativeTaskById({ domTaskId: encoded })).toBe(child);
    expect(store.getTaskTagsById(encoded)).toBeNull();
  });

  it('accepts URL-safe Base64 in either direction but decodes only one side of a match', () => {
    const store = new TaskStore();
    const raw = '???~~~!';
    const task = makeTask({ id: btoa(raw), title: 'Task' });
    const urlSafe = task.id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    store.replaceAll([], [task]);
    expect(store.findNativeTaskById({ domTaskId: urlSafe })).toBeUndefined();
    expect(store.getTaskTagsById(urlSafe)).toBeNull();
    expect(store.findNativeTaskById({ domTaskId: ` ${raw} ` })).toBe(task);
    store.replaceAll([], [{ ...task, id: urlSafe }]);
    expect(store.findNativeTaskById({ domTaskId: raw })?.id).toBe(urlSafe);
    store.replaceAll([], [{ ...task, id: raw }]);
    expect(store.findNativeTaskById({ domTaskId: urlSafe })?.id).toBe(raw);
  });

  it('resolves current native rows after patches, list moves and full replacements', () => {
    const store = new TaskStore();
    const task = makeTask({
      id: 'api', title: 'Task', tags: ['old'], webViewLink: 'https://tasks.google.com/task/old-id',
    });
    const lookup = (domTaskId: string, domListId?: string) => store.findNativeTaskById({ domTaskId, domListId });
    store.replaceAll([], [task]);
    expect(lookup('old-id')).toBe(task);
    store.patchTaskLocal(task.listId, task.id, { tags: ['patched'], etag: 'patched' });
    expect(lookup('old-id')).toBe(store.getSnapshot().tasks[0]);
    expect(store.getTaskTagsById('old-id')).toEqual(['patched']);
    store.applyRemoteChanges({
      type: 'TASKS_PATCHED',
      changed: [{ listId: task.listId, taskId: task.id, task: {
        id: task.id, status: 'needsAction', etag: 'new', notes: ':tags:new',
        webViewLink: 'https://tasks.google.com/task/new-id',
      } }],
    });
    expect(lookup('old-id')).toBeUndefined();
    expect(store.getTaskTagsById('new-id')).toEqual(['new']);
    store.moveTaskLocal(task.listId, task.id, { id: 'destination', title: 'Destination' });
    expect(lookup('new-id', task.listId)).toBeUndefined();
    expect(lookup('new-id', 'destination')).toBe(store.getSnapshot().tasks[0]);
    const refreshed = { ...task, tags: ['fresh'] };
    store.replaceAll([], [refreshed]);
    expect(lookup('old-id')).toBe(refreshed);
    expect(lookup('new-id')).toBeUndefined();
    store.removeTask(task.listId, task.id);
    expect(store.getTaskTagsById('old-id')).toBeNull();
    expect(lookup(task.id)).toBeUndefined();
  });

  it('resolves native DOM tasks via base64 API ID, webViewLink, and list+title+notes fallback', () => {
    const store = new TaskStore();
    const domId1 = '9HyvYbg2ERT11BB5';
    const base64ApiId1 = btoa(domId1).replace(/=+$/g, '');

    store.replaceAll(
      [
        { id: 'list-uni', title: 'Универ' },
        { id: 'list-other', title: 'Остальное' },
      ],
      [
        makeTask({
          id: base64ApiId1,
          listId: 'list-uni',
          listTitle: 'Универ',
          title: 'Конспекты по сумманену',
          notes: ':tags:универ',
          tags: ['универ'],
        }),
        makeTask({
          id: 'opaque-api-id-2',
          listId: 'list-uni',
          listTitle: 'Универ',
          title: 'Спросить по поводу магистратуры',
          notes: ':tags:универ,хобби',
          tags: ['универ', 'хобби'],
          webViewLink: 'https://tasks.google.com/task/DsrmsTP3CcbT7v8H',
        }),
        makeTask({
          id: 'opaque-api-id-3',
          listId: 'list-other',
          listTitle: 'Остальное',
          title: 'Купить подорожник',
          notes: '',
        }),
      ],
    );

    // 1. Base64-decoded API task ID matches 16-char DOM data-task-id
    expect(store.findNativeTask({ domTaskId: domId1 })?.id).toBe(base64ApiId1);
    expect(store.getTaskTagsById(domId1)).toEqual(['универ']);

    // 2. webViewLink suffix matches DOM data-task-id
    expect(store.findNativeTask({ domTaskId: 'DsrmsTP3CcbT7v8H' })?.id).toBe('opaque-api-id-2');

    // 3. Fallback by listTitle + title + rawNotes when IDs are opaque
    expect(
      store.findNativeTask({
        domTaskId: 'completely-different-dom-id',
        listTitle: 'Остальное',
        title: 'Купить подорожник',
        rawNotes: '',
      })?.id,
    ).toBe('opaque-api-id-3');
  });

  it('does not guess between namesakes or expand a failed lookup to other lists', () => {
    const store = new TaskStore();
    const list = { id: 'list-1', title: 'Default' };
    const task = makeTask({ id: 'a', title: 'Report' });
    const lookup = { domTaskId: 'missing', domListId: list.id, title: task.title, rawNotes: '' };
    store.replaceAll([list], [task, { ...task, id: 'b' }]);
    expect(store.findNativeTask(lookup)).toBeUndefined();
    store.replaceAll([list], [task]);
    expect(store.findNativeTask({ ...lookup, domListId: 'other' })).toBeUndefined();
    expect(store.findNativeTask({ ...lookup, domTaskId: 'a', domListId: 'other' })).toBeUndefined();
  });

  it('adds a new list and moves a parent task with subtasks between lists, updating server-assigned ID', () => {
    const store = new TaskStore();
    store.replaceAll(
      [
        { id: 'list-1', title: 'Работа' },
        { id: 'list-2', title: 'Дом' },
      ],
      [
        makeTask({ id: 'p1', listId: 'list-1', listTitle: 'Работа', title: 'Отчёт', tags: ['urgent'] }),
        makeTask({ id: 's1', listId: 'list-1', listTitle: 'Работа', parent: 'p1', title: 'Собрать данные' }),
        makeTask({ id: 'p2', listId: 'list-1', listTitle: 'Работа', title: 'Другая задача' }),
      ],
    );

    const createdList = { id: 'list-3', title: 'Проекты' };
    store.addList(createdList);
    expect(store.getSnapshot().lists.map((l) => l.id)).toEqual(['list-1', 'list-2', 'list-3']);

    // Optimistic local move relocates parent + subtask
    expect(store.moveTaskLocal('list-1', 'p1', createdList)).toBe(true);
    const afterLocal = store.getSnapshot().tasks;
    expect(afterLocal.find((t) => t.id === 'p1')?.listId).toBe('list-3');
    expect(afterLocal.find((t) => t.id === 'p1')?.listTitle).toBe('Проекты');
    expect(afterLocal.find((t) => t.id === 's1')?.listId).toBe('list-3');
    expect(afterLocal.find((t) => t.id === 'p2')?.listId).toBe('list-1');

    // Commit server response with a newly assigned task ID -> subtask parent pointer updates too
    store.commitMovedTask(
      'list-1',
      'p1',
      makeTask({
        id: 'p1-moved',
        listId: 'list-3',
        listTitle: 'Проекты',
        title: 'Отчёт',
        tags: ['urgent'],
      }),
      true,
    );

    const tree = store.getTaskTree();
    const movedNode = tree.find((n) => n.task.id === 'p1-moved');
    expect(movedNode?.task.listId).toBe('list-3');
    expect(movedNode?.task.listTitle).toBe('Проекты');
    expect(movedNode?.subtasks.map((s) => s.id)).toEqual(['s1']);
    expect(movedNode?.subtasks[0]?.parent).toBe('p1-moved');
    expect(movedNode?.subtasks[0]?.listId).toBe('list-3');
  });
});
