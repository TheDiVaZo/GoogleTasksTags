import type { TaskMutationService } from '../data/TaskMutationService';
import type { TaskRepository } from '../data/TaskRepository';
import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { ThemeAdapter } from '../integration/ThemeAdapter';
import type { GoogleTaskList } from '../shared/types';
import { button, element, ModalManager } from './editor/ModalManager';
import { showTagDialog, type TagAction } from './TagDialog';

export type ColumnTarget = { kind: 'tag'; title: string } | ({ kind: 'list' } & GoogleTaskList);

/** A column represents the whole tag or list, independent of the current board filter. */
export class ColumnManager {
  private readonly modals: ModalManager;
  private busy = false;
  private generation = 0;
  private cancel?: () => void;

  constructor(
    private readonly repository: TaskRepository,
    private readonly mutations: TaskMutationService,
    theme: ThemeAdapter,
    private readonly notify: (message: string, tone?: 'info' | 'error') => void,
  ) {
    this.modals = new ModalManager(theme);
  }

  dispose(): void {
    this.generation++;
    this.cancel?.();
    this.modals.dispose();
    this.busy = false;
  }

  tagAction(action: TagAction, hasTag: (name: string) => boolean): void {
    if (this.busy || this.modals.active) return this.notify(t('column.busy'));
    if (action.kind === 'delete') {
      void this.change({ kind: 'tag', title: action.tag }, null);
      return;
    }
    showTagDialog(this.modals, action, async (name, color) => {
      if (action.kind === 'create') {
        if (hasTag(name)) throw new Error(t('tags.error.exists'));
        await this.repository.createTag(name, color);
      } else {
        if (!hasTag(action.tag)) throw new Error(t('tags.error.missing'));
        if (action.kind === 'color') await this.repository.setTagColor(action.tag, color);
        else void this.change({ kind: 'tag', title: action.tag }, name);
      }
    });
  }

  async change(target: ColumnTarget, next: string | null): Promise<void> {
    if (this.busy) return this.notify(t('column.busy'));
    if (next === target.title) return;
    const generation = this.generation;
    this.busy = true;
    try {
      if (target.kind === 'list') {
        if (next !== null) {
          if (!next.trim() || next.length > 1024) throw new Error(t('column.invalidListName'));
          await this.repository.renameList(target, next);
          if (generation === this.generation) this.notify(t('column.listRenamed'));
          return;
        }
        if (target.isDefault !== false) throw new Error(t('column.protectedList'));
      } else if (next !== null && !TagParser.isValidTag(next)) {
        throw new Error(t('service.error.tag_invalid'));
      }

      let confirmation: string | undefined;
      while (generation === this.generation) {
        await this.mutations.settle();
        if (generation !== this.generation) return;
        const prefix = confirmation ? t('tags.changed') + ' ' : '';
        if (target.kind === 'tag') {
          const result = await this.repository.changeTag(target.title, next, confirmation);
          if (generation !== this.generation) return;
          if (result.kind === 'done') {
            this.notify(t(result.failed ? 'tags.partial' : 'tags.done', {
              count: result.count, failed: result.failed,
            }), result.failed ? 'error' : 'info');
            return;
          }
          const params = { from: target.title, to: next ?? '', count: result.count };
          const title = t(next ? 'tags.merge_title' : 'tags.delete_title', params);
          const body = t(next ? 'tags.merge_text' : 'tags.delete_text', params);
          if (!await this.confirm(title, prefix + body, next === null)) return;
          confirmation = result.confirmation;
        } else {
          const result = await this.repository.deleteList(target.id, confirmation);
          if (generation !== this.generation) return;
          if (result.kind === 'done') return this.notify(t('column.listDeleted'));
          const title = t('column.deleteListTitle', { title: result.title });
          const body = t('column.deleteListText', { count: result.count });
          if (!await this.confirm(title, prefix + body, true)) return;
          confirmation = result.confirmation;
        }
      }
    } catch (error) {
      if (generation === this.generation) {
        this.notify(error instanceof Error ? error.message : t('service.error.sync_tasks'), 'error');
      }
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }

  private confirm(title: string, body: string, deleting: boolean): Promise<boolean> {
    return new Promise(resolve => {
      const dialog = element('dialog', 'gtt-editor gtt-editor-confirm gtt-column-confirm');
      dialog.setAttribute('aria-label', title);
      const finish = (confirmed: boolean) => {
        this.cancel = undefined;
        this.modals.dismiss(dialog);
        resolve(confirmed);
      };
      const cancel = this.cancel = () => finish(false);
      const actions = element('footer', 'gtt-editor-actions');
      actions.append(
        button('gtt-editor-secondary', t('task.subtask.cancel'), cancel),
        button(deleting ? 'gtt-editor-danger' : 'gtt-editor-primary',
          t(deleting ? 'tags.delete_action' : 'tags.merge_action'), () => finish(true)),
      );
      dialog.append(element('h2', '', title), element('p', '', body), actions);
      this.modals.show(dialog, cancel);
    });
  }
}
