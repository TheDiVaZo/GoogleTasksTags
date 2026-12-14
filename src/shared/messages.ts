import type { GoogleTaskList, GoogleTaskRaw, TaskStatus } from './types';

export interface TaskPatch {
  status?: TaskStatus;
  due?: string | null;
  completed?: string | null;
  title?: string;
  notes?: string;
}

export interface TaskInsert {
  title: string;
  notes?: string;
  due?: string;
  status?: TaskStatus;
  completed?: string;
}

export type BackgroundRequest =
  | { type: 'AUTH_CHECK' }
  | { type: 'AUTH_SIGN_IN' }
  | { type: 'FETCH_TASK_LISTS' }
  | { type: 'FETCH_ALL_TASKS' }
  | { type: 'GET_TASK'; listId: string; taskId: string }
  | { type: 'GET_TAGS'; refresh?: boolean }
  | { type: 'SET_TAG_COLOR'; tag: string; color: string | null }
  | { type: 'CHANGE_TAG'; from: string; to: string | null; confirmation?: string }
  | {
      type: 'PATCH_TASK';
      listId: string;
      taskId: string;
      patch: TaskPatch;
      etag?: string;
    }
  | { type: 'CREATE_TASK'; listId: string; task: TaskInsert }
  | {
      type: 'CREATE_SUBTASK';
      listId: string;
      parentTaskId: string;
      previousTaskId?: string;
      title: string;
      notes?: string;
      due?: string;
    }
  | {
      type: 'DELETE_TASK';
      listId: string;
      taskId: string;
      etag?: string;
    }
  | {
      type: 'MOVE_TASK';
      sourceListId: string;
      taskId: string;
      destinationListId: string;
      etag?: string;
    }
  | {
      type: 'CREATE_TASK_LIST';
      title: string;
    };

export interface AllTasksPayload {
  lists: GoogleTaskList[];
  tasksByList: Record<string, GoogleTaskRaw[]>;
}

export type TagChangeResult =
  | { kind: 'confirm'; count: number; confirmation: string }
  | { kind: 'done'; count: number; failed: number };

export interface TagChangeEvent {
  type: 'TAGS_CHANGED';
  from: string;
  to: string | null;
  complete: boolean;
  merged: boolean;
  changed: Array<{ listId: string; taskId: string }>;
}

export type BackgroundErrorCode = 'AUTH_REQUIRED' | 'API_ERROR' | 'CONFIG_ERROR' | 'CONFLICT';

export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: BackgroundErrorCode };
