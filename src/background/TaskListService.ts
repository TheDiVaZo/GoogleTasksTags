import { t } from '../i18n/i18n';
import type { ListDeletionResult } from '../shared/messages';
import type { GoogleTaskList } from '../shared/types';
import type { GoogleTasksApiClient } from './googleTasksApi';

type ListApi = Pick<GoogleTasksApiClient, 'getTaskList' | 'renameTaskList' | 'deleteTaskList' | 'listTaskIds'>;

export class TaskListService {
  private defaultList?: Promise<string | undefined>;

  constructor(private readonly api: ListApi) {}

  /** Resolve the system list while task pages are loading. Deletion always rechecks it. */
  preloadDefault(): void {
    this.defaultList ??= this.api.getTaskList('@default').then(list => list.id).catch(() => undefined);
  }

  /** Google's system list is independent of the user's preferred destination for new tasks. */
  async identifyDefault(lists: GoogleTaskList[]): Promise<GoogleTaskList[]> {
    if (!lists.length) return lists;
    this.preloadDefault();
    const pending = this.defaultList;
    const id = await pending;
    if (!id || !lists.some(list => list.id === id)) {
      if (this.defaultList === pending) this.defaultList = undefined;
      return lists;
    }
    return lists.map(list => ({ ...list, isDefault: list.id === id }));
  }

  async rename(id: string, currentTitle: string, nextTitle: string): Promise<GoogleTaskList> {
    const title = nextTitle.trim();
    if (!title || title.length > 1024) throw new Error(t('column.invalidListName'));
    const list = await this.api.getTaskList(id);
    if (list.id !== id || list.title.trim() !== currentTitle.trim()) throw new Error(t('column.listChanged'));
    return this.api.renameTaskList(id, title, list.etag);
  }

  async delete(id: string, confirmation?: string): Promise<ListDeletionResult> {
    if (!id || id === '@default' || id === '~default') throw new Error(t('column.protectedList'));
    const [system, list] = await Promise.all([this.api.getTaskList('@default'), this.api.getTaskList(id)]);
    if (!system.id || system.id === id) throw new Error(t('column.protectedList'));
    if (list.id !== id) throw new Error(t('column.listChanged'));
    // Confirm the identity of the whole set, not just a count of visible cards.
    const ids = await this.api.listTaskIds(id);
    const input = new TextEncoder().encode(JSON.stringify([id, list.title, ids.sort()]));
    const digest = await crypto.subtle.digest('SHA-256', input);
    const expected = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (confirmation !== expected) {
      return { kind: 'confirm', title: list.title, count: ids.length, confirmation: expected };
    }
    await this.api.deleteTaskList(id, list.etag);
    return { kind: 'done' };
  }
}
