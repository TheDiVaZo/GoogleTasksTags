import type { BackgroundRequest } from '../shared/messages';
import type { LogOperation } from '../shared/LogTypes';

// Keep control messages, tokens, dynamic keys and raw request payloads out of logs.
const actions: Partial<Record<BackgroundRequest['type'], LogOperation>> = {
  AUTH_CHECK: 'auth.check', AUTH_SIGN_IN: 'auth.sign_in', SETTINGS_WRITE: 'settings.write',
  FETCH_TASK_LISTS: 'list.metadata', FETCH_ALL_TASKS: 'board.load',
  GET_TASK: 'task.read', PATCH_TASK: 'task.update', CREATE_TASK: 'task.create',
  MOVE_TASK: 'task.move', CREATE_SUBTASK: 'subtask.create', MOVE_SUBTASK: 'subtask.move',
  CREATE_TASK_LIST: 'column.create', RENAME_TASK_LIST: 'column.rename',
  GET_TAGS: 'tag.load', CREATE_TAG: 'tag.create', SET_TAG_COLOR: 'tag.color',
  RESET_TAG_ORDER: 'tag.reset', MOVE_TAG: 'tag.move',
};

export function requestOperation(request: BackgroundRequest): LogOperation | undefined {
  if (request.type === 'ATTACHMENT') {
    if (request.action === 'authorize') return 'attachment.authorize';
    if (request.action === 'trash') return 'attachment.delete';
    // The client times the full transfer, including resumed chunks and retries.
    if (request.action === 'start' || request.action === 'chunk') return;
    return 'attachment.request';
  }
  if (request.type === 'DELETE_TASK_LIST') return request.confirmation ? 'column.delete' : 'column.confirm';
  if (request.type === 'CHANGE_TAG') return request.to === null ? 'tag.delete' : 'tag.change';
  return actions[request.type];
}
