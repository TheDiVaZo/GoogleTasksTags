import type { GoogleTaskList } from '../shared/types';
import { BOARDS, type BoardId } from './BoardDefinitions';
import { newTask, type TaskCreationDefaults, type TaskDraft } from './TaskEditorDraft';

export interface TaskCreationContext {
  boardId: BoardId;
  listId?: string;
  tag?: string;
}

/** Only explicit defaults seed a draft. Search and filter expressions stay display-only. */
export function createTaskDraft(
  context: TaskCreationContext,
  lists: readonly GoogleTaskList[],
  visibleLists: readonly GoogleTaskList[],
  defaultListId: string,
): TaskDraft | null {
  const board = BOARDS[context.boardId].creationDefaults;
  const column: TaskCreationDefaults = {};
  if (context.listId) column.listId = context.listId;
  if (context.tag) column.tags = [context.tag];
  const defaults = { listId: defaultListId, ...board, ...column };
  const destination = lists.find(list => list.id === defaults.listId) ?? visibleLists[0] ?? lists[0];
  if (!destination) return null;
  return {
    ...newTask(destination.id), ...defaults, listId: destination.id, tags: [...(defaults.tags ?? [])],
  };
}
