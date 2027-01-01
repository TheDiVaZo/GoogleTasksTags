import type { SettingsWrite } from '../settings/SettingsRepository';
import type { AttachmentRequest } from './attachments';
import type { DeleteTraceRef } from './deleteDiagnostics';
import type { DiagnosticsRequest, LogEntry } from './LogTypes';
import type { GoogleTaskList, GoogleTaskRaw, TaskStatus } from './types';

export const TASK_DELETE_UNDO_MS = 5_000;

export interface TaskDeleteTarget {
  listId: string;
  taskId: string;
  etag: string;
  /** Without a captured snapshot we never retry with a different version. */
  fingerprint?: string;
  subtask?: boolean;
  trace?: DeleteTraceRef;
}

/** A missing parent promotes a child to the top level. Only previous may be omitted. */
export function validSubtaskMove(
  listId: string, taskId: string, parentTaskId: string | undefined, previousTaskId?: string,
): parentTaskId is string {
  return !!listId && !!taskId && !!parentTaskId && parentTaskId !== taskId &&
    (previousTaskId === undefined || (!!previousTaskId && previousTaskId !== taskId && previousTaskId !== parentTaskId));
}

export interface TaskPatch {
  status?: TaskStatus;
  due?: string | null;
  /** Calendar day, or null to remove only the deadline. */
  deadline?: string | null;
  completed?: string | null;
  title?: string;
  notes?: string;
}

export interface TaskInsert {
  title: string;
  notes?: string;
  due?: string;
  deadline?: string;
  status?: TaskStatus;
  completed?: string;
}

export type BackgroundRequest = { traceId?: string } & (
  | DiagnosticsRequest
  | { type: 'LOG_MODE' }
  | { type: 'LOG_EVENTS'; entries: LogEntry[] }
  | AttachmentRequest
  | { type: 'SETTINGS_INIT' }
  | ({ type: 'SETTINGS_WRITE' } & SettingsWrite)
  | { type: 'SYNC_SETTINGS'; force?: boolean }
  | { type: 'AUTH_CHECK' }
  | { type: 'AUTH_SIGN_IN' }
  | { type: 'FETCH_TASK_LISTS' }
  | { type: 'FETCH_ALL_TASKS'; force?: boolean; progressId?: string }
  | { type: 'FETCH_LIST_TASKS'; listId: string }
  | { type: 'GET_TASK'; listId: string; taskId: string }
  | { type: 'GET_TAGS'; refresh?: boolean }
  | { type: 'MOVE_TAG'; from: string; to: string; names: string[] }
  | { type: 'RESET_TAG_ORDER' }
  | { type: 'CREATE_TAG'; tag: string; color: string | null }
  | { type: 'SET_TAG_COLOR'; tag: string; color: string | null }
  | { type: 'CHANGE_TAG'; from: string; to: string | null; confirmation?: string }
  | { type: 'RENAME_TASK_LIST'; listId: string; title: string; nextTitle: string }
  | { type: 'DELETE_TASK_LIST'; listId: string; confirmation?: string }
  | ({ type: 'SCHEDULE_TASK_DELETE'; token: string } & TaskDeleteTarget)
  | { type: 'CANCEL_TASK_DELETE'; token: string }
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
      task: TaskInsert;
    }
  | ({ type: 'DELETE_TASK' } & TaskDeleteTarget)
  | {
      type: 'MOVE_SUBTASK';
      listId: string;
      taskId: string;
      parentTaskId: string;
      previousTaskId?: string;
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
    });

export interface AllTasksPayload {
  lists: GoogleTaskList[];
  tasksByList: Record<string, GoogleTaskRaw[]>;
}

/** During initial load each included list is complete, including all of its subtasks. */
export interface TaskLoadProgress extends AllTasksPayload {
  type: 'TASK_LISTS_READY';
  progressId: string;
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
  changed: TaskUpdate[];
}

export interface TaskUpdate {
  listId: string;
  taskId: string;
  /** Only a confirmed insertion can add a missing subtask to another tab. */
  created?: boolean;
  /** Omitted for archived tasks that are not part of the visible snapshot. */
  task?: GoogleTaskRaw;
}

export type TaskChangeEvent = TagChangeEvent | { type: 'TASKS_PATCHED'; changed: TaskUpdate[] };

export type ListDeletionResult =
  | { kind: 'confirm'; title: string; count: number; confirmation: string }
  | { kind: 'done' };

export type BoardChangeEvent = TaskChangeEvent
  | { type: 'TASK_DELETED'; listId: string; taskId: string }
  | { type: 'LIST_RENAMED'; list: GoogleTaskList }
  | { type: 'LIST_DELETED'; listId: string };

export type BackgroundErrorCode = 'ACCOUNT_MISMATCH' | 'ACCOUNT_CHANGED' | 'AUTH_REQUIRED' | 'API_ERROR' | 'CONFIG_ERROR' | 'CONFLICT' | 'DEADLINE_REJECTED';

export type BackgroundResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: BackgroundErrorCode };
