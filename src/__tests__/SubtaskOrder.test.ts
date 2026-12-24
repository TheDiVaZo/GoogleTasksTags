import { describe, expect, it } from 'vitest';
import { subtaskPlacements } from '../domain/SubtaskOrder';
import { editorChanged, moveSubtask, newSubtask, taskDraft, type TaskDraft } from '../domain/TaskEditorDraft';

function row(id: string, completed = false): TaskDraft {
  return taskDraft({
    id, title: 'Same title', parent: 'p', listId: 'l', listTitle: 'Home', position: id,
    status: completed ? 'completed' : 'needsAction', starred: false, notes: '', displayNotes: '', tags: [],
  });
}

describe('subtask order in the editor draft', () => {
  it('only moves live siblings of the same status, keeping slots for undo', () => {
    const a = row('a'), b = row('b', true), c = row('c'), d = row('d');
    c.deleted = true;
    const rows = [a, b, c, d];
    expect(moveSubtask(rows, a, b)).toBe(false);
    expect(moveSubtask(rows, a, c)).toBe(false);
    expect(moveSubtask(rows, c, d)).toBe(false);
    expect(moveSubtask(rows, d, d)).toBe(false);
    expect(moveSubtask(rows, row('a'), d)).toBe(false);
    expect(moveSubtask(rows, d, a)).toBe(true);
    expect(rows).toEqual([d, b, c, a]);
    c.deleted = false;
    expect(rows[2]).toBe(c);
    const draft = { task: taskDraft({ ...a.original!, id: 'p', parent: undefined }), subtasks: rows };
    expect(editorChanged(draft)).toBe(true);
    expect(moveSubtask(rows, a, d)).toBe(true);
    expect(moveSubtask(rows, d, c)).toBe(true);
    expect(rows).toEqual([a, b, c, d]);
    expect(editorChanged(draft)).toBe(false);
  });

  it('uses the last active row as the first completed row’s predecessor on creation', () => {
    const a = newSubtask('l'), b = newSubtask('l'), c = newSubtask('l');
    b.status = 'completed';
    const rows = [a, b, c];
    moveSubtask(rows, c, a);
    const plan = subtaskPlacements(rows);
    expect([...plan.keys()]).toEqual([c, a, b]);
    expect(plan.get(c)).toBeUndefined();
    expect(plan.get(a)).toBe(c);
    expect(plan.get(b)).toBe(a);
  });

  it('preserves interleaved groups and leaves deleted or discarded rows out of the plan', () => {
    const a = row('a'), b = row('b', true), c = row('c'), d = row('d', true), e = row('e');
    c.deleted = true;
    const discarded = { ...newSubtask('l'), deleted: true };
    const rows = [a, d, c, b, e, discarded];
    expect([...subtaskPlacements(rows)]).toEqual([[d, a]]);
    expect([...subtaskPlacements([d, b, e])]).toEqual([[d, undefined]]);
  });

  it('plans the fewest moves for every ordering of five persisted siblings', () => {
    const original = Array.from('abcde', id => row(id));
    function check(prefix: TaskDraft[], rest: TaskDraft[]): void {
      if (rest.length) {
        for (const next of rest) check([...prefix, next], rest.filter(row => row !== next));
        return;
      }
      const plan = subtaskPlacements(prefix);
      const actual = [...original];
      for (const [item, after] of plan) {
        actual.splice(actual.indexOf(item), 1);
        actual.splice(after ? actual.indexOf(after) + 1 : 0, 0, item);
      }
      expect(actual).toEqual(prefix);
      // Independent, exhaustive check of how many original rows can stay put.
      let kept = 0;
      for (let mask = 1; mask < 1 << original.length; mask++) {
        const indices = prefix.filter((_, i) => mask & (1 << i)).map(item => original.indexOf(item));
        if (indices.every((n, i) => !i || n > indices[i - 1]!)) kept = Math.max(kept, indices.length);
      }
      expect(plan.size).toBe(original.length - kept);
    }
    check([], original);
  });
});
