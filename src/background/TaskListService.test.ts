import { assert, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/i18n';
import type { ListDeletionResult } from '../shared/messages';
import type { GoogleTasksApiClient } from './googleTasksApi';
import { TaskListService } from './TaskListService';

const system = { id: 'primary', title: 'Default' };
const work = { id: 'work', title: 'Work', etag: '"v1"' };

function fixture() {
  const api = {
    getTaskList: vi.fn<GoogleTasksApiClient['getTaskList']>(async id =>
      id === '@default' || id === system.id ? system : { ...work, id }),
    listTaskIds: vi.fn<GoogleTasksApiClient['listTaskIds']>(async () => ['a', 'b']),
    deleteTaskList: vi.fn<GoogleTasksApiClient['deleteTaskList']>().mockResolvedValue(undefined),
    renameTaskList: vi.fn<GoogleTasksApiClient['renameTaskList']>(async (id, title) => ({ id, title })),
  };
  return { service: new TaskListService(api), api };
}

function confirmation(result: ListDeletionResult): string {
  assert(result.kind === 'confirm', 'Missing deletion confirmation');
  expect(result.confirmation).toBeTruthy();
  return result.confirmation;
}

describe('TaskListService', () => {
  it('shares an early system list request with the final snapshot', async () => {
    const { service, api } = fixture();
    let finish!: (list: typeof system) => void;
    api.getTaskList.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    service.preloadDefault();
    service.preloadDefault();
    expect(api.getTaskList).toHaveBeenCalledExactlyOnceWith('@default');
    const identified = service.identifyDefault([work, system]);
    finish(system);
    expect(await identified).toEqual([{ ...work, isDefault: false }, { ...system, isDefault: true }]);
    expect(api.getTaskList).toHaveBeenCalledTimes(1);
  });

  it('handles a failed preload before task pages finish and retries on the next snapshot', async () => {
    const { service, api } = fixture();
    api.getTaskList.mockRejectedValueOnce(new Error('offline'));
    service.preloadDefault();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await service.identifyDefault([work, system])).toEqual([work, system]);
    expect((await service.identifyDefault([work, system]))[0]!.isDefault).toBe(false);
    expect(api.getTaskList).toHaveBeenCalledTimes(2);
  });

  it('only marks lists as deletable after matching the system list, retrying failed lookups', async () => {
    const { service, api } = fixture();
    const lists = [work, system];
    api.getTaskList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'missing', title: '' });
    expect(await service.identifyDefault(lists)).toEqual(lists);
    expect(await service.identifyDefault(lists)).toEqual(lists);
    expect(await service.identifyDefault(lists)).toEqual([
      { ...work, isDefault: false }, { ...system, isDefault: true },
    ]);
    await service.identifyDefault(lists);
    expect(api.getTaskList).toHaveBeenCalledTimes(3);
    expect(api.getTaskList).toHaveBeenCalledWith('@default');
  });

  it.each(['', '@default', '~default', system.id])('protects the system list and invalid IDs (%j)', async id => {
    const { service, api } = fixture();
    await expect(service.delete(id, 'untrusted')).rejects.toThrow(t('column.protectedList'));
    expect(api.listTaskIds).not.toHaveBeenCalled();
    expect(api.deleteTaskList).not.toHaveBeenCalled();
  });

  it('refuses to delete when the default or target identity cannot be verified', async () => {
    const { service, api } = fixture();
    api.getTaskList.mockRejectedValueOnce(new Error('offline'));
    await expect(service.delete(work.id)).rejects.toThrow('offline');
    api.getTaskList.mockResolvedValueOnce({ ...system, id: '' });
    await expect(service.delete(work.id)).rejects.toThrow(t('column.protectedList'));
    api.getTaskList.mockResolvedValueOnce(system).mockResolvedValueOnce({ ...work, id: 'other' });
    await expect(service.delete(work.id)).rejects.toThrow(t('column.listChanged'));
    expect(api.listTaskIds).not.toHaveBeenCalled();
    expect(api.deleteTaskList).not.toHaveBeenCalled();
  });

  it('asks again if task IDs change at the same count and accepts a reordered identical set', async () => {
    const { service, api } = fixture();
    const first = await service.delete(work.id);
    expect(first).toMatchObject({ kind: 'confirm', title: 'Work', count: 2 });
    api.listTaskIds.mockResolvedValueOnce(['a', 'c']).mockResolvedValueOnce(['c', 'a']);
    const next = await service.delete(work.id, confirmation(first));
    expect(next).toMatchObject({ kind: 'confirm', count: 2 });
    expect(confirmation(next)).not.toBe(confirmation(first));
    expect(api.deleteTaskList).not.toHaveBeenCalled();
    api.getTaskList.mockResolvedValueOnce(system).mockResolvedValueOnce({ ...work, etag: '"v2"' });
    expect(await service.delete(work.id, confirmation(next))).toEqual({ kind: 'done' });
    expect(api.deleteTaskList).toHaveBeenCalledExactlyOnceWith(work.id, '"v2"');
  });

  it('binds confirmation to the list ID and title even for empty lists', async () => {
    const { service, api } = fixture();
    api.listTaskIds.mockResolvedValue([]);
    const first = await service.delete(work.id);
    expect(first).toMatchObject({ kind: 'confirm', count: 0 });
    const token = confirmation(first);
    expect(confirmation(await service.delete('other', token))).not.toBe(token);
    api.getTaskList.mockResolvedValueOnce(system).mockResolvedValueOnce({ ...work, title: 'Renamed' });
    const renamed = await service.delete(work.id, token);
    expect(renamed).toMatchObject({ kind: 'confirm', title: 'Renamed' });
    expect(api.deleteTaskList).not.toHaveBeenCalled();
  });

  it('rechecks protection after confirmation even when default identification is cached', async () => {
    const { service, api } = fixture();
    await service.identifyDefault([work, system]);
    const token = confirmation(await service.delete(work.id));
    api.getTaskList.mockResolvedValueOnce(work);
    await expect(service.delete(work.id, token)).rejects.toThrow(t('column.protectedList'));
    expect(api.deleteTaskList).not.toHaveBeenCalled();
  });

  it('aborts on a failed task scan and propagates a rejected delete', async () => {
    const { service, api } = fixture();
    const token = confirmation(await service.delete(work.id));
    api.listTaskIds.mockRejectedValueOnce(new Error('incomplete'));
    await expect(service.delete(work.id, token)).rejects.toThrow('incomplete');
    expect(api.deleteTaskList).not.toHaveBeenCalled();
    api.deleteTaskList.mockRejectedValueOnce(new Error('conflict'));
    await expect(service.delete(work.id, token)).rejects.toThrow('conflict');
    expect(api.deleteTaskList).toHaveBeenCalledTimes(1);
  });

  it('renames the verified list with its current ETag and trims the new title', async () => {
    const { service, api } = fixture();
    expect(await service.rename(work.id, ' Work ', ' Home ')).toEqual({ id: work.id, title: 'Home' });
    expect(api.renameTaskList).toHaveBeenCalledExactlyOnceWith(work.id, 'Home', work.etag);
  });

  it('rejects invalid names and stale or mismatched targets before patching', async () => {
    const { service, api } = fixture();
    await expect(service.rename(work.id, work.title, '  ')).rejects.toThrow(t('column.invalidListName'));
    await expect(service.rename(work.id, work.title, 'x'.repeat(1025))).rejects.toThrow(t('column.invalidListName'));
    expect(api.getTaskList).not.toHaveBeenCalled();
    await expect(service.rename(work.id, 'old', 'New')).rejects.toThrow(t('column.listChanged'));
    api.getTaskList.mockResolvedValueOnce({ ...work, id: 'other' });
    await expect(service.rename(work.id, work.title, 'New')).rejects.toThrow(t('column.listChanged'));
    expect(api.renameTaskList).not.toHaveBeenCalled();
  });
});
