import { EditorConflictError, TaskEditorService, type PreparedEdit } from '../../data/TaskEditorService';
import { AttachmentService, type UploadProgress } from '../../data/AttachmentService';
import type { TaskMutationService } from '../../data/TaskMutationService';
import type { TaskRepository } from '../../data/TaskRepository';
import type { TaskStore } from '../../data/TaskStore';
import {
  copyDraft, editorChanged, importAttachmentDirectives, importTagDirectives, sameDraft, taskNotes, validateDraft,
  type TaskDraft, type TaskEditorDraft,
} from '../../domain/TaskEditorDraft';
import { t } from '../../i18n/i18n';
import type { DomBridge } from '../../integration/DomBridge';
import type { ThemeAdapter } from '../../integration/ThemeAdapter';
import { logger } from '../../shared/Logger';
import type { TaskItem } from '../../shared/types';
import { Icons } from '../icons';
import { closeAllFloatingPopups } from '../popupManager';
import { button, element, ModalManager } from './ModalManager';
import { AttachmentPanel } from './AttachmentPanel';
import { fitEditorLayout } from './editorLayout';
import { SubtaskListEditor } from './SubtaskListEditor';
import { TaskDescriptionEditor } from './TaskDescriptionEditor';
import { TaskProperties } from './TaskProperties';

interface EditOptions {
  refresh?: () => Promise<TaskItem | undefined>;
  focusAttachments?: boolean;
}

type EditorMode =
  | ({ kind: 'edit'; source: PreparedEdit } & EditOptions)
  | { kind: 'create'; onSaved: (task: TaskItem) => void }
  | { kind: 'child'; focusAttachments?: boolean; apply: (task: TaskDraft) => void };

export class TaskEditor {
  private readonly attachments = new AttachmentService();
  private readonly modals: ModalManager;
  private readonly service: TaskEditorService;
  private cancelWait?: () => void;

  constructor(
    private readonly store: TaskStore,
    private readonly repository: TaskRepository,
    dom: DomBridge,
    theme: ThemeAdapter,
    private readonly availableTags: () => string[],
    mutations: TaskMutationService,
    onCreated: (task: TaskItem, starred: boolean) => void,
  ) {
    this.modals = new ModalManager(theme);
    this.service = new TaskEditorService(repository, store, dom, mutations, onCreated, this.attachments);
  }

  create(task: TaskDraft, trigger: HTMLButtonElement, onSaved: (created: TaskItem) => void): void {
    if (this.modals.active) return;
    closeAllFloatingPopups();
    this.show({ task, subtasks: [] }, trigger, { kind: 'create', onSaved });
  }

  open(task: TaskItem, trigger: HTMLButtonElement, options: EditOptions = {}): void {
    if (this.modals.active) return;
    closeAllFloatingPopups();
    const source = this.service.prepareEdit(task, trigger);
    const focusAttachments = options.focusAttachments ?? trigger.hasAttribute('data-gtt-attachments');
    this.show(source.draft, trigger, { kind: 'edit', source, refresh: options.refresh, focusAttachments });
  }

  /** Slow native lookups can be cancelled without interrupting other readers
   * of the same list. Never build an editable draft from an incomplete family. */
  async waitForTask(read: Promise<boolean>): Promise<boolean> {
    if (this.modals.active || this.cancelWait) return false;
    let dialog: HTMLDialogElement | undefined;
    const cancelled = new Promise<false>(resolve => { this.cancelWait = () => resolve(false); });
    const timer = setTimeout(() => {
      if (this.modals.active || !this.cancelWait) return;
      closeAllFloatingPopups();
      dialog = element('dialog', 'gtt-editor gtt-editor-confirm');
      dialog.setAttribute('aria-label', t('editor.loading'));
      const actions = element('footer', 'gtt-editor-actions');
      actions.append(button('gtt-editor-secondary', t('task.subtask.cancel'), this.cancelWait));
      dialog.append(element('p', '', t('editor.loading')), actions);
      this.modals.show(dialog, this.cancelWait);
    }, 180);
    try {
      return await Promise.race([read, cancelled]);
    } finally {
      clearTimeout(timer);
      this.cancelWait = undefined;
      if (dialog) this.modals.dismiss(dialog);
    }
  }

  cancelLoading(): void {
    this.cancelWait?.();
  }

  dispose(): void {
    this.cancelLoading();
    this.modals.dispose();
  }

  private show(draft: TaskEditorDraft, trigger: HTMLButtonElement, mode: EditorMode): void {
    const { task, subtasks } = draft;
    const operation = mode.kind === 'create' ? 'editor.create' : 'editor.save';
    const fields = () => ({ source: 'editor' as const, subtask: task.isSubtask, subtasks: subtasks.length });
    const initial = copyDraft(task);
    const dialog = element('dialog', 'gtt-editor');
    const label = t(mode.kind === 'create' ? 'editor.createTask' : task.isSubtask ? 'editor.editSubtask' : 'editor.editTask');
    dialog.setAttribute('aria-label', label);
    dialog.classList.toggle('gtt-editor-child', task.isSubtask);
    const header = element('header', 'gtt-editor-top');
    const body = element('div', 'gtt-editor-body');
    const footer = element('footer', 'gtt-editor-actions');
    const error = element('div', 'gtt-editor-error');
    error.setAttribute('role', 'alert');
    const message = element('span', '');
    error.hidden = true;
    let busy = false;
    const dismiss = () => {
      this.modals.dismiss(dialog);
      if (mode.kind !== 'child' && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    let edited = false;
    const changed = () => {
      edited = true;
      if (!submit.disabled) error.hidden = true;
    };
    const title = element('textarea', 'gtt-editor-title');
    title.placeholder = t('task.untitled');
    title.setAttribute('aria-label', t('board.field.title'));
    title.rows = 1;
    title.dir = 'auto';
    title.value = task.title;
    title.autofocus = true;
    const fitTitle = () => {
      if (CSS.supports('field-sizing', 'content')) return;
      title.style.height = 'auto';
      title.style.height = title.scrollHeight + 'px';
    };
    title.addEventListener('input', () => {
      task.title = title.value;
      fitTitle();
      changed();
    });
    title.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) event.preventDefault();
    });

    const properties = new TaskProperties(task, this.store.getSnapshot().lists, this.availableTags, changed);
    const attachments = new AttachmentPanel(task, this.modals, changed, this.attachments);
    const importDirectives = () => {
      const linksAdded = importAttachmentDirectives(task);
      const tagsAdded = importTagDirectives(task);
      if (linksAdded) attachments.refresh();
      if (tagsAdded) properties.refreshTags();
      if (linksAdded || tagsAdded) description.refresh();
    };
    const description = new TaskDescriptionEditor(task, changed, importDirectives);
    // Intercept files only. Text drops and subtask reordering keep their normal behavior.
    dialog.addEventListener('dragover', event => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    });
    dialog.addEventListener('drop', event => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      if (!busy) attachments.addFiles(Array.from(event.dataTransfer.files));
    });
    const children: SubtaskListEditor | null = task.isSubtask ? null : new SubtaskListEditor(
      subtasks, task, (child, focusAttachments) => {
        this.show({ task: copyDraft(child), subtasks: [] }, trigger, {
          kind: 'child', focusAttachments,
          apply: updated => {
            Object.assign(child, updated);
            children?.refresh();
            changed();
          },
        });
      }, changed,
    );

    const hasChanges = () => mode.kind === 'child'
      ? !sameDraft(initial, task)
      : editorChanged(draft, initial) || properties.hasPendingTag || !!children?.hasPendingTitle;
    const cancel = () => {
      if (busy) return;
      const discard = () => {
        logger.info(operation, 'cancelled', fields());
        dismiss();
      };
      if (hasChanges()) this.modals.confirmDiscard(discard);
      else discard();
    };
    const saveText = () => t(mode.kind === 'child' ? 'editor.done' : !task.original ? 'editor.create' : 'editor.save');
    const submit = button('gtt-editor-primary', saveText(), () => void save());
    const cancelBtn = button('gtt-editor-secondary', t('task.subtask.cancel'), cancel);
    const setBusy = (value: boolean, label = t('editor.saving')) => {
      busy = value;
      header.inert = body.inert = footer.inert = value;
      dialog.setAttribute('aria-busy', String(value));
      submit.textContent = value ? label : saveText();
    };

    const showError = (text: string, conflict = false) => {
      message.textContent = text;
      error.hidden = false;
      reload.hidden = !conflict || !task.original;
    };
    const reload = button('gtt-editor-undo', t('editor.reload'), () => {
      if (busy) return;
      this.modals.confirmDiscard(async () => {
        setBusy(true);
        try {
          await this.repository.refreshAll(true);
          if (!dialog.isConnected) return;
          const original = task.original!;
          const latest = this.store.getTaskById(original.listId, original.id);
          if (!latest) {
            showError(t('editor.unavailable'));
            return;
          }
          dismiss();
          this.open(latest, trigger, { focusAttachments: mode.kind === 'edit' && mode.focusAttachments });
        } catch {
          showError(t('editor.reloadFailed'), true);
        } finally {
          setBusy(false);
        }
      }, true);
    });
    error.append(message, reload);

    let checkLatest: (() => Promise<boolean>) | undefined;
    let pendingCheck: Promise<boolean> | undefined;
    const openParent = async () => {
      if (!task.original || !dialog.isConnected) return;
      const child = task.original;
      setBusy(true, t('editor.openingParent'));
      try {
        // A native editor can still be checking a cached task when the user navigates.
        if (pendingCheck) await pendingCheck;
        if (!dialog.isConnected) return;
        const parent = await this.service.resolveParent(child);
        if (!dialog.isConnected) return;
        dismiss();
        this.open(parent, trigger, { focusAttachments: false });
      } catch (cause) {
        showError(cause instanceof Error ? cause.message : t('editor.parentUnavailable'), submit.disabled);
      } finally {
        setBusy(false);
      }
    };
    const save = async (afterSave: () => void | Promise<void> = dismiss) => {
      if (busy || submit.disabled) return;
      if (!properties.flush()) {
        logger.debug(operation, 'invalid', fields());
        return;
      }
      children?.flush();
      importDirectives();
      for (const row of [task, ...subtasks]) {
        const minimumLink = '\n:attachment:https://drive.google.com/file/d/x/view';
        const problem = validateDraft(row) ?? (!row.deleted && row.pendingFiles.length &&
          taskNotes(row).length + row.pendingFiles.length * minimumLink.length > 8192
          ? 'attachment.error.limit' : null);
        if (!problem) continue;
        logger.debug(operation, 'invalid', fields());
        const reason = t(problem);
        showError(row === task ? reason : t('editor.invalidChild', {
          title: row.title || t('task.untitled'), reason,
        }));
        if (row === task) {
          if (problem === 'editor.notesLimit') description.textarea.focus();
          else title.focus();
        }
        return;
      }
      if (mode.kind === 'child') {
        dismiss();
        mode.apply(task);
        logger.debug(operation, 'applied', fields());
        return;
      }
      const trace = logger.startOperation(operation, fields());
      setBusy(true);
      error.hidden = true;
      let saved = false;
      try {
        const pending = [task, ...subtasks].filter(row => !row.deleted).flatMap(row => row.pendingFiles);
        if (pending.length) {
          // Start the optional host request within the Save button's user gesture.
          trace.step('upload', { count: pending.length });
          await this.attachments.authorize();
          if (!dialog.isConnected) return trace.cancel();
        }
        if (checkLatest) {
          trace.step('preflight');
          const valid = await checkLatest();
          if (!dialog.isConnected) return trace.cancel();
          if (!valid) return trace.fail();
        }
        const progress: UploadProgress = (id, loaded, total) => {
          attachments.progress(id, loaded, total);
          const index = pending.findIndex(item => item.id === id);
          const percent = Math.floor(100 * (index + (total ? loaded / total : 1)) / pending.length);
          submit.textContent = t('attachment.uploading', { percent });
        };
        trace.step('requested');
        const created = mode.kind === 'create' ? await this.service.create(draft, progress)
          : await this.service.save(draft, progress);
        // Opening the parent or notifying a board is outside the save latency.
        saved = true;
        trace.finish();
        if (!dialog.isConnected) return;
        if (mode.kind === 'create' && created) {
          dismiss();
          mode.onSaved(created);
        } else await afterSave();
      } catch (cause) {
        if (!saved) {
          if (cause instanceof EditorConflictError) trace.step('conflict');
          trace.fail();
        }
        attachments.refresh();
        children?.refresh();
        showError(cause instanceof Error ? cause.message : t('editor.saveFailed'), cause instanceof EditorConflictError);
      } finally {
        setBusy(false);
      }
    };

    const breadcrumb = element('div', 'gtt-editor-label',
      mode.kind === 'create' ? label : t(task.isSubtask ? 'editor.subtask' : 'editor.task'));
    breadcrumb.prepend(task.isSubtask ? Icons.addSubtask(18) : Icons.tasks(18));
    header.append(breadcrumb);
    if (task.isSubtask) {
      const goToParent = () => {
        if (busy) return;
        if (mode.kind === 'child') {
          // The parent draft is still mounted underneath this dialog.
          if (hasChanges()) void save();
          else dismiss();
        } else if (hasChanges()) {
          this.modals.confirmOpenParent(() => void save(openParent), openParent, !submit.disabled);
        } else {
          void openParent();
        }
      };
      breadcrumb.append(button('gtt-editor-icon gtt-editor-parent', t('editor.openParent'), goToParent, Icons.openParent()));
    } else {
      const available = mode.kind === 'create' || (mode.kind === 'edit' && mode.source.starAvailable);
      header.append(this.starButton(task, available, changed));
    }
    header.append(button('gtt-editor-icon', t('editor.close'), cancel, Icons.close(19)));
    body.append(title, properties.element, description.element, attachments.element);
    if (children) body.append(children.element);
    footer.append(error, cancelBtn, submit);
    dialog.append(header, body, footer);
    this.modals.show(dialog, () => {
      if (!properties.closePopup()) cancel();
    }, () => void save());
    fitEditorLayout(dialog, body, () => {
      fitTitle();
      description.resize();
    });
    title.setSelectionRange(title.value.length, title.value.length);
    if (mode.kind !== 'create' && mode.focusAttachments) attachments.focus();

    if (mode.kind === 'edit' && mode.refresh) {
      const original = task.original!;
      const refresh = mode.refresh;
      // Share the background check with an early Save. After a network failure
      // the next Save retries the check without discarding the local draft.
      checkLatest = () => pendingCheck ??= refresh().then(latest => {
        if (!dialog.isConnected) return false;
        if (!latest || latest.id !== original.id || latest.listId !== original.listId) {
          logger.warn(operation, 'unavailable', fields());
          submit.disabled = true;
          showError(t('editor.unavailable'));
          return false;
        }
        if (mode.source.matches(latest)) return true;

        // Keep typing, uncommitted inputs and any nested dialog intact. Never rebase
        // a draft onto a newer ETag without the user's explicit reload.
        if (edited || busy || (document.activeElement !== title && document.activeElement !== attachments.element)) {
          logger.warn(operation, 'conflict', fields());
          submit.disabled = true;
          showError(t('editor.conflict'), true);
          return false;
        }
        dismiss();
        this.open(latest, trigger, { focusAttachments: mode.focusAttachments });
        return false;
      }, () => {
        pendingCheck = undefined;
        if (dialog.isConnected) showError(t('editor.reloadFailed'), true);
        return false;
      });
      void checkLatest();
    }
  }

  private starButton(task: TaskDraft, available: boolean, onChange: () => void): HTMLElement {
    const star = button('gtt-editor-icon gtt-editor-star', '', () => {
      task.starred = !task.starred;
      update();
      onChange();
    });
    star.disabled = !available;
    const update = () => {
      star.title = t(!available ? 'editor.starUnavailable' : task.starred ? 'task.star.remove' : 'task.star.add');
      star.setAttribute('aria-label', star.title);
      star.setAttribute('aria-pressed', String(task.starred));
      star.replaceChildren(task.starred ? Icons.starFilled(20) : Icons.starOutline(20));
    };
    update();
    return star;
  }
}
