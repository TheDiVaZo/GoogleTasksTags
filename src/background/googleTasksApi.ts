import { isCalendarDay } from '../shared/dateUtils';
import type { AllTasksPayload, TaskDeleteTarget, TaskInsert, TaskPatch } from '../shared/messages';
import { deletionFingerprint } from '../shared/taskDeletion';
import type { GoogleTaskList, GoogleTaskRaw } from '../shared/types';
import type { AccountAuth } from './auth';

const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';

export class GoogleTasksApiError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`Google Tasks API error (${detail})`);
  }
}

function validVersion(value?: string): value is string {
  return !!value?.trim() && value.trim() !== '*';
}

/** Only the REST boundary uses Google's nested date. PATCH omits unchanged
 * fields and explicitly clears a mutable object with null. */
function taskBody(task: TaskInsert | TaskPatch): string {
  if (task.deadline == null) return JSON.stringify(task);
  if (!isCalendarDay(task.deadline)) throw new GoogleTasksApiError(400, 'Invalid deadline');
  const [year, month, day] = task.deadline.split('-').map(Number);
  return JSON.stringify({ ...task, deadline: { date: { year, month, day } } });
}

interface TaskListsResponse {
  items?: GoogleTaskList[];
  nextPageToken?: string;
}

interface TasksResponse {
  items?: GoogleTaskRaw[];
  nextPageToken?: string;
}

export class GoogleTasksApiClient {
  constructor(private readonly auth: Pick<AccountAuth, 'getAuthToken' | 'invalidateAuthToken'>) {}

  private async request<T>(
    path: string,
    init: RequestInit = {},
    interactive = false,
  ): Promise<T> {
    let token = await this.auth.getAuthToken(interactive);

    const execute = (accessToken: string) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      };
      return fetch(`${TASKS_API_BASE}${path}`, {
        ...init,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          ...headers,
          ...(init.headers ?? {}),
        },
      });
    };

    let response = await execute(token);

    if (response.status === 401) {
      await this.auth.invalidateAuthToken(token);
      token = await this.auth.getAuthToken(false);
      response = await execute(token);
    }

    if (!response.ok) {
      let detail = `${response.status} ${response.statusText}`;
      try {
        const body = (await response.json()) as { error?: { message?: string } };
        if (body.error?.message) {
          detail = `${response.status}: ${body.error.message}`;
        }
      } catch {
        // Ignore non-JSON error payloads
      }
      throw new GoogleTasksApiError(response.status, detail);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    if (!text) {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }

  async listTaskLists(): Promise<GoogleTaskList[]> {
    const lists: GoogleTaskList[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({ maxResults: '100' });
      if (pageToken) {
        params.set('pageToken', pageToken);
      }
      const data = await this.request<TaskListsResponse>(`/users/@me/lists?${params.toString()}`);
      if (data.items) {
        lists.push(...data.items);
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    return lists;
  }

  async getTaskList(listId: string): Promise<GoogleTaskList> {
    return this.request<GoogleTaskList>(`/users/@me/lists/${encodeURIComponent(listId)}`, { cache: 'no-store' });
  }

  async renameTaskList(listId: string, title: string, etag?: string): Promise<GoogleTaskList> {
    return this.request<GoogleTaskList>(`/users/@me/lists/${encodeURIComponent(listId)}`, {
      method: 'PATCH', headers: etag ? { 'If-Match': etag } : undefined,
      body: JSON.stringify({ title }),
    });
  }

  async deleteTaskList(listId: string, etag?: string): Promise<void> {
    await this.request<void>(`/users/@me/lists/${encodeURIComponent(listId)}`, {
      method: 'DELETE', headers: etag ? { 'If-Match': etag } : undefined,
    });
  }

  /** Count all affected tasks, including subtasks, without downloading notes or titles. */
  async listTaskIds(listId: string): Promise<string[]> {
    const ids: string[] = [];
    const params = new URLSearchParams({
      maxResults: '100', showCompleted: 'true', showHidden: 'true', showAssigned: 'true',
      showDeleted: 'false', fields: 'nextPageToken,items(id)',
    });
    let pageToken: string | undefined;
    do {
      if (pageToken) params.set('pageToken', pageToken);
      const data: { items?: { id: string }[]; nextPageToken?: string } = await this.request(
        `/lists/${encodeURIComponent(listId)}/tasks?${params}`, { cache: 'no-store' },
      );
      for (const item of data.items ?? []) ids.push(item.id);
      pageToken = data.nextPageToken;
    } while (pageToken);
    return ids;
  }

  async listTasks(listId: string, includeArchived = false): Promise<GoogleTaskRaw[]> {
    const tasks: GoogleTaskRaw[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({
        maxResults: '100',
        showCompleted: 'true',
        // Google requires both flags for completions made in its web and mobile
        // clients. Filter actually archived items by item.hidden below.
        showHidden: 'true',
        showDeleted: 'false',
      });
      if (includeArchived) {
        params.set('showAssigned', 'true');
        params.set('fields', 'nextPageToken,items(id,parent,notes,etag,deleted,hidden,status)');
      }
      if (pageToken) {
        params.set('pageToken', pageToken);
      }
      const data = await this.request<TasksResponse>(
        `/lists/${encodeURIComponent(listId)}/tasks?${params.toString()}`,
      );
      if (data.items) {
        for (const item of data.items) {
          if (!item.deleted && (includeArchived || !item.hidden)) {
            tasks.push(item);
          }
        }
      }
      pageToken = data.nextPageToken;
    } while (pageToken);

    return tasks;
  }

  async fetchAllTasks(includeArchived = false): Promise<AllTasksPayload> {
    const lists = await this.listTaskLists();
    const entries = await Promise.all(
      lists.map(async (list) => [list.id, await this.listTasks(list.id, includeArchived)] as const),
    );
    const tasksByList: Record<string, GoogleTaskRaw[]> = {};
    for (const [listId, items] of entries) {
      tasksByList[listId] = items;
    }
    return { lists, tasksByList };
  }

  async getTask(listId: string, taskId: string): Promise<GoogleTaskRaw> {
    return this.request<GoogleTaskRaw>(
      `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`,
      { cache: 'no-store' },
    );
  }

  async patchTask(
    listId: string,
    taskId: string,
    patch: TaskPatch,
    etag?: string,
  ): Promise<GoogleTaskRaw> {
    return this.request<GoogleTaskRaw>(
      `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        headers: etag ? { 'If-Match': etag } : undefined,
        body: taskBody(patch),
      },
    );
  }

  async createTask(
    listId: string,
    task: TaskInsert,
    parentTaskId?: string,
    previousTaskId?: string,
  ): Promise<GoogleTaskRaw> {
    const params = new URLSearchParams();
    if (parentTaskId) params.set('parent', parentTaskId);
    if (previousTaskId) params.set('previous', previousTaskId);
    const query = params.size ? '?' + params : '';
    return this.request<GoogleTaskRaw>(
      `/lists/${encodeURIComponent(listId)}/tasks${query}`,
      {
        method: 'POST',
        body: taskBody(task),
      },
    );
  }

  async deleteTask({ listId, taskId, etag, fingerprint, subtask }: TaskDeleteTarget): Promise<void> {
    const url = `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`;
    if (!validVersion(etag)) throw new GoogleTasksApiError(412, 'Missing task version');
    const remove = (version: string) => this.request<void>(url, {
      method: 'DELETE', headers: { 'If-Match': version },
    });
    try {
      await remove(etag);
    } catch (error) {
      if (!fingerprint || !(error instanceof GoogleTasksApiError) || ![409, 412].includes(error.status)) throw error;
      // A single task GET can't show newly added/edited children. Only a parent
      // conflict needs a fresh list; a subtask needs just its own resource.
      const rows = subtask ? [await this.getTask(listId, taskId)] : await this.listTasks(listId);
      const current = rows.find(row => row.id === taskId);
      if (!current || current.hidden || current.deleted || !!current.parent !== subtask ||
          !validVersion(current.etag) || current.etag === etag ||
          await deletionFingerprint(listId, current, rows) !== fingerprint) {
        throw error;
      }
      await remove(current.etag);
    }
  }

  async moveTask(
    sourceListId: string,
    taskId: string,
    destinationListId: string,
    etag?: string,
  ): Promise<GoogleTaskRaw> {
    const params = new URLSearchParams({ destinationTasklist: destinationListId });
    return this.postMove(sourceListId, taskId, params, etag);
  }

  async moveSubtask(
    listId: string,
    taskId: string,
    parentTaskId: string,
    previousTaskId?: string,
    etag?: string,
  ): Promise<GoogleTaskRaw> {
    // Omitting parent would promote the subtask to a top-level task.
    const params = new URLSearchParams({ parent: parentTaskId });
    if (previousTaskId) params.set('previous', previousTaskId);
    return this.postMove(listId, taskId, params, etag);
  }

  private postMove(
    sourceListId: string, taskId: string, params: URLSearchParams, etag?: string,
  ): Promise<GoogleTaskRaw> {
    return this.request<GoogleTaskRaw>(
      `/lists/${encodeURIComponent(sourceListId)}/tasks/${encodeURIComponent(taskId)}/move?${params.toString()}`,
      { method: 'POST', headers: etag ? { 'If-Match': etag } : undefined },
    );
  }

  async createTaskList(title: string): Promise<GoogleTaskList> {
    return this.request<GoogleTaskList>('/users/@me/lists', {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
  }
}
