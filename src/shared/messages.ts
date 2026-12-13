import type { GoogleTaskList, GoogleTaskRaw, TaskStatus } from './types';

export type BackgroundRequest =
  | { type: 'AUTH_CHECK' }
  | { type: 'AUTH_SIGN_IN' }
  | { type: 'FETCH_ALL_TASKS' }
  | {
      type: 'PATCH_TASK';
      listId: string;
      taskId: string;
      patch: {
        status?: TaskStatus;
        due?: string | null;
        completed?: string | null;
        title?: string;
        notes?: string;
      };
    }
  | {
      type: 'CREATE_SUBTASK';
      listId: string;
      parentTaskId: string;
      title: string;
      notes?: string;
      due?: string;
    }
  | {
      type: 'DELETE_TASK';
      listId: string;
      taskId: string;
    }
  | {
      type: 'MOVE_TASK';
      sourceListId: string;
      taskId: string;
      destinationListId: string;
    }
  | {
      type: 'CREATE_TASK_LIST';
      title: string;
    };

export interface AllTasksPayload {
  lists: GoogleTaskList[];
  tasksByList: Record<string, GoogleTaskRaw[]>;
}

export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: 'AUTH_REQUIRED' | 'API_ERROR' | 'CONFIG_ERROR' };
