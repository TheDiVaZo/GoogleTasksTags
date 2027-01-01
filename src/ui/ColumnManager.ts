import type { TaskMutationService } from '../data/TaskMutationService';
import { RepositoryError, type TaskRepository } from '../data/TaskRepository';
import { findListByDomId } from '../data/TaskStore';
import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import type { ThemeAdapter } from '../integration/ThemeAdapter';
import { logger, type LogOperationTrace } from '../shared/Logger';
import type { LogFields } from '../shared/LogTypes';
import type { GoogleTaskList } from '../shared/types';
import { button, element, ModalManager } from './editor/ModalManager';
import { showTagDialog, type TagAction } from './TagDialog';

export type ColumnTarget = { kind: 'tag'; title: string } | ({ kind: 'list' } & GoogleTaskList);
type NativeList = { kind: 'native'; id: string; title: string; cached?: GoogleTaskList };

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
      void this.runChange({ kind: 'tag', title: action.tag }, null, 'content');
      return;
    }
    showTagDialog(this.modals, action, async (name, color) => {
      if (action.kind === 'rename') {
        if (!hasTag(action.tag)) throw new Error(t('tags.error.missing'));
        void this.runChange({ kind: 'tag', title: action.tag }, name, 'content');
        return;
      }
      const trace = logger.startOperation(action.kind === 'create' ? 'tag.create' : 'tag.color', { source: 'content' });
      try {
        if (action.kind === 'create') {
          if (hasTag(name)) throw new Error(t('tags.error.exists'));
          await this.repository.createTag(name, color, trace.id);
        } else {
          if (!hasTag(action.tag)) throw new Error(t('tags.error.missing'));
          await this.repository.setTagColor(action.tag, color, trace.id);
        }
        trace.finish();
      } catch (error) {
        trace.fail();
        throw error;
      }
    });
  }

  changeNativeList(
    id: string, title: string, next: string | null, cached: GoogleTaskList | undefined, active: () => boolean,
  ): Promise<void> {
    return this.runChange({ kind: 'native', id, title, cached }, next, 'native', active);
  }

  change(target: ColumnTarget, next: string | null): Promise<void> {
    return this.runChange(target, next);
  }

  /** Google verifies the selected list again at write time. Other task changes
   * on the board never require downloading every list's tasks for this action. */
  private async resolveNativeList(
    { id, title, cached }: NativeList, deleting: boolean, current: () => boolean, trace: LogOperationTrace,
  ): Promise<GoogleTaskList> {
    if (cached && findListByDomId([cached], id) && cached.title.trim() === title &&
        (!deleting || cached.isDefault !== undefined)) {
      trace.step('cache_hit');
      return cached;
    }

    trace.step('metadata');
    const lists = await this.repository.listTaskLists(trace.id).catch(async error => {
      if (!current() || !(error instanceof RepositoryError) || error.code !== 'AUTH_REQUIRED') throw error;
      trace.step('auth');
      await this.repository.signIn();
      if (!current()) throw error;
      trace.step('retry');
      return this.repository.listTaskLists(trace.id);
    });
    const list = findListByDomId(lists, id);
    if (!list || list.title.trim() !== title) {
      trace.step('conflict');
      throw new Error(t('column.listChanged'));
    }
    return list;
  }

  private async runChange(
    target: ColumnTarget | NativeList, next: string | null, source: LogFields['source'] = 'board',
    active: () => boolean = () => true,
  ): Promise<void> {
    if (!active()) return;
    const operation = target.kind === 'tag' ? (next === null ? 'tag.delete' : 'tag.change')
      : (next === null ? 'column.delete' : 'column.rename');
    if (this.busy) {
      logger.debug(operation, 'duplicate', { source });
      return this.notify(t('column.busy'));
    }
    if (next === target.title) return;
    const generation = this.generation;
    const current = () => generation === this.generation && active();
    const native = target.kind === 'native';
    this.busy = true;
    const log = logger.capture();
    let trace = logger.startOperation(operation === 'column.delete' ? 'column.confirm' : operation, { source });
    try {
      if (target.kind === 'native') {
        const list = await this.resolveNativeList(target, next === null, current, trace);
        if (!current()) return trace.cancel();
        target = { ...list, kind: 'list' };
      }
      if (target.kind === 'list') {
        if (next !== null) {
          if (!next.trim() || next.length > 1024) throw new Error(t('column.invalidListName'));
          trace.step('requested');
          await this.repository.renameList(target, next, trace.id);
          trace.finish();
          if (current()) this.notify(t('column.listRenamed'));
          return;
        }
        if (target.isDefault !== false) throw new Error(t('column.protectedList'));
      } else if (next !== null && !TagParser.isValidTag(next)) {
        throw new Error(t('service.error.tag_invalid'));
      }

      let confirmation: string | undefined;
      while (current()) {
        trace.step('preflight');
        await this.mutations.settle();
        if (!current()) return trace.cancel();
        const prefix = confirmation ? t('tags.changed') + ' ' : '';
        trace.step('requested');
        let title: string;
        let body: string;
        let count: number;
        if (target.kind === 'tag') {
          const result = await this.repository.changeTag(target.title, next, confirmation, trace.id);
          if (result.kind === 'done') {
            if (result.failed) trace.fail({ count: result.failed });
            else trace.finish({ count: result.count });
            if (current()) this.notify(t(result.failed ? 'tags.partial' : 'tags.done', {
              count: result.count, failed: result.failed,
            }), result.failed ? 'error' : 'info');
            return;
          }
          const params = { from: target.title, to: next ?? '', count: result.count };
          title = t(next ? 'tags.merge_title' : 'tags.delete_title', params);
          body = t(next ? 'tags.merge_text' : 'tags.delete_text', params);
          count = result.count;
          confirmation = result.confirmation;
        } else {
          const result = await this.repository.deleteList(target.id, confirmation, target, trace.id);
          if (result.kind === 'done') {
            trace.finish();
            if (current()) this.notify(t('column.listDeleted'));
            return;
          }
          if (native && !confirmation && result.title.trim() !== target.title.trim()) {
            trace.step('conflict');
            throw new Error(t('column.listChanged'));
          }
          title = t('column.deleteListTitle', { title: result.title });
          body = t('column.deleteListText', { count: result.count });
          count = result.count;
          confirmation = result.confirmation;
        }
        if (!current()) return trace.cancel();
        // Measure the time to display a preview and the subsequent request
        // separately. The user's decision can take arbitrarily long.
        const decision = this.confirm(title, prefix + body, next === null);
        trace.step('confirm');
        trace.finish({ count });
        if (!await decision || !current()) {
          log.emit('INFO', operation, 'cancelled', { source }, trace.id);
          return;
        }
        trace = logger.startOperation(operation, { source }, trace.id);
        trace.step('confirmed');
      }
    } catch (error) {
      trace.fail();
      if (current()) {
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
