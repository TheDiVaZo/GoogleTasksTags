import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountAuth } from './auth';
import { GoogleTasksApiClient } from './googleTasksApi';

afterEach(() => vi.unstubAllGlobals());

function fixture(...responses: Response[]) {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    const response = responses.shift();
    if (!response) throw new Error('Unexpected Google Tasks request');
    return response;
  });
  const auth = { getAuthToken: async () => 'test-token', invalidateAuthToken: vi.fn() };
  return { api: new GoogleTasksApiClient(auth), requests };
}

describe('Google Tasks list requests', () => {
  it('requests web completions on every page without adding archived or deleted rows to boards', async () => {
    const child = { id: 'child', parent: 'parent', status: 'completed' };
    const { api, requests } = fixture(
      Response.json({ items: [{ ...child, id: 'archived', hidden: true }], nextPageToken: 'more' }),
      Response.json({ items: [child, { ...child, id: 'removed', deleted: true }] }),
    );
    expect(await api.listTasks('list')).toEqual([child]);
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      const { searchParams } = new URL(request.url);
      expect(searchParams.get('showCompleted')).toBe('true');
      expect(searchParams.get('showHidden')).toBe('true');
      expect(searchParams.has('fields')).toBe(false);
    }
  });

  it('never sends a second write when the replacement token after a 401 belongs to another account', async () => {
    const id = '111111111111111111111';
    const getAuthToken = vi.fn().mockResolvedValueOnce({ token: 'old' }).mockResolvedValueOnce({ token: 'other' });
    const removeCachedAuthToken = vi.fn();
    vi.stubGlobal('chrome', {
      identity: { getAuthToken, removeCachedAuthToken },
      runtime: { getManifest: () => ({ oauth2: { client_id: 'configured' } }) },
    });
    const claims = { sub: id, email: 'a@example.test', email_verified: true };
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(claims))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ ...claims, sub: '222222222222222222222' }));
    vi.stubGlobal('fetch', fetch);
    const api = new GoogleTasksApiClient(new AccountAuth(id));
    await expect(api.deleteTaskList('list', 'etag')).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(removeCachedAuthToken).toHaveBeenCalledExactlyOnceWith({ token: 'old' });
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).hostname, init.method ?? 'GET'])).toEqual([
      ['openidconnect.googleapis.com', 'GET'], ['tasks.googleapis.com', 'DELETE'], ['openidconnect.googleapis.com', 'GET'],
    ]);
    expect(getAuthToken.mock.calls.map(([params]) => params.account)).toEqual([{ id }, { id }]);
  });

  it('resolves @default with an uncached GET', async () => {
    const list = { id: 'system', title: 'My tasks' };
    const { api, requests } = fixture(Response.json(list));
    expect(await api.getTaskList('@default')).toEqual(list);
    const request = requests[0]!;
    expect(request.method).toBe('GET');
    expect(request.cache).toBe('no-store');
    expect(decodeURIComponent(new URL(request.url).pathname)).toBe('/tasks/v1/users/@me/lists/@default');
  });

  it('paginates only task IDs, including archived and completed items, even across an empty page', async () => {
    const { api, requests } = fixture(
      Response.json({ items: [{ id: 'parent' }, { id: 'child' }], nextPageToken: 'p+2/=' }),
      Response.json({ nextPageToken: 'p3' }),
      Response.json({ items: [{ id: 'archived' }] }),
    );
    expect(await api.listTaskIds('list/a')).toEqual(['parent', 'child', 'archived']);
    expect(requests).toHaveLength(3);
    requests.forEach((request, index) => {
      const url = new URL(request.url);
      expect(request.method).toBe('GET');
      expect(request.cache).toBe('no-store');
      expect(url.pathname).toBe('/tasks/v1/lists/list%2Fa/tasks');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        maxResults: '100', showCompleted: 'true', showHidden: 'true', showAssigned: 'true',
        showDeleted: 'false', fields: 'nextPageToken,items(id)',
        ...(index ? { pageToken: index === 1 ? 'p+2/=' : 'p3' } : {}),
      });
    });
  });

  it('rejects incomplete results when a subsequent page fails', async () => {
    const { api } = fixture(
      Response.json({ items: [{ id: 'a' }], nextPageToken: 'more' }),
      new Response(null, { status: 403 }),
    );
    await expect(api.listTaskIds('list')).rejects.toMatchObject({ status: 403 });
  });

  it('sends only the new title in PATCH and uses If-Match for both PATCH and DELETE', async () => {
    const list = { id: 'a/b', title: 'Work', etag: '"v2"' };
    const { api, requests } = fixture(Response.json(list), new Response(null, { status: 204 }));
    expect(await api.renameTaskList(list.id, list.title, '"v1"')).toEqual(list);
    await expect(api.deleteTaskList(list.id, list.etag)).resolves.toBeUndefined();
    const patch = requests[0]!;
    const remove = requests[1]!;
    expect(new URL(patch.url).pathname).toBe('/tasks/v1/users/@me/lists/a%2Fb');
    expect(patch.method).toBe('PATCH');
    expect(patch.headers.get('If-Match')).toBe('"v1"');
    expect(patch.headers.get('Content-Type')).toBe('application/json');
    expect(await patch.json()).toEqual({ title: list.title });
    expect(remove.url).toBe(patch.url);
    expect(remove.method).toBe('DELETE');
    expect(remove.headers.get('If-Match')).toBe('"v2"');
    expect(remove.body).toBeNull();
  });

  it('surfaces a failed precondition without retrying unconditionally', async () => {
    const { api, requests } = fixture(new Response(null, { status: 412 }));
    await expect(api.deleteTaskList('list', '"old"')).rejects.toMatchObject({ status: 412 });
    expect(requests).toHaveLength(1);
  });
});
