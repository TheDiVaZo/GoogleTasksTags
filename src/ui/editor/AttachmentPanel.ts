import { AttachmentService } from '../../data/AttachmentService';
import { driveFileId, normalizeAttachmentUrl, type Attachment } from '../../domain/AttachmentNotes';
import type { PendingAttachment, TaskDraft } from '../../domain/TaskEditorDraft';
import { i18n, t } from '../../i18n/i18n';
import type { DriveAttachment } from '../../shared/attachments';
import { Icons } from '../icons';
import { button, element, type ModalManager } from './ModalManager';

const paths = {
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h6',
  image: 'M3 3h18v18H3zM3 17l5-5 4 4 3-3 6 6M16 8a1 1 0 1 0 0 .1',
  more: 'M12 5v.1M12 12v.1M12 19v.1',
  open: 'M13 3h8v8M10 14 21 3M9 5H4v15h15v-5',
  download: 'M12 3v13m-5-5 5 5 5-5M4 20h16',
  detach: 'M5 12h14',
};

function icon(name: keyof typeof paths): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', paths[name]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', name === 'more' ? '3.5' : '1.8');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function sizeLabel(size: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'];
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return new Intl.NumberFormat(i18n.getIntlLocale(), {
    style: 'unit', unit: units[unit], maximumFractionDigits: 1,
  }).format(size);
}

type Choice = [label: string, icon: SVGElement, run: () => void, danger?: boolean];

/** Mount inside the dialog so the popover inherits the theme and stays in its focus scope. */
function addMenu(host: HTMLElement, trigger: HTMLButtonElement, choices: () => Choice[]): void {
  const menu = element('div', 'gtt-attachment-menu');
  menu.popover = 'auto';
  trigger.type = 'button';
  trigger.popoverTargetElement = menu;
  host.append(trigger, menu);
  menu.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    const items = choices();
    menu.replaceChildren(...items.map(([label, image, run, danger]) => {
      const option = button(danger ? 'gtt-attachment-danger' : '', label, () => {
        menu.hidePopover();
        trigger.focus({ preventScroll: true });
        run();
      });
      option.prepend(image);
      return option;
    }));
    // Keep menus inside the viewport on browsers without CSS anchor positioning.
    if (!CSS.supports('position-area', 'bottom span-left')) {
      const rect = trigger.getBoundingClientRect();
      const height = items.length * 38 + 12;
      menu.style.right = Math.max(8, innerWidth - rect.right) + 'px';
      menu.style.top = Math.max(8, rect.bottom + height < innerHeight ? rect.bottom + 4 : rect.top - height) + 'px';
    }
  });
  menu.addEventListener('toggle', () => {
    if (menu.matches(':popover-open')) menu.querySelector('button')?.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const options = Array.from(menu.querySelectorAll('button'));
    const next = options.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1);
    options[(next + options.length) % options.length]?.focus();
  });
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message ? cause.message : t('attachment.failed');
}

function openUrl(value: string): void {
  const url = normalizeAttachmentUrl(value);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

function inputName(input: HTMLInputElement): string {
  const name = input.value.trim();
  // Keep the label round-trippable through the URL-encoded notes directive.
  if ((input.required && !name) || /[\p{Cc}\p{Cs}]/u.test(name)) {
    input.focus();
    throw new Error(t('attachment.invalidName'));
  }
  return name;
}

export class AttachmentPanel {
  readonly element = element('section', 'gtt-attachments');
  private readonly rows = element('div', 'gtt-attachment-rows');
  private readonly count = element('span', 'gtt-editor-count');
  private readonly hint = element('div', 'gtt-attachment-hint', t('attachment.hint'));
  private readonly note = element('div', 'gtt-attachment-note', t('attachment.visible'));
  private readonly error = element('div', 'gtt-editor-error');
  private readonly uploads = new Map<string, HTMLProgressElement>();
  private readonly links = new WeakMap<Attachment, HTMLElement>();

  constructor(
    private readonly draft: TaskDraft,
    private readonly modals: ModalManager,
    private readonly changed: () => void,
    private readonly attachments = new AttachmentService(),
  ) {
    const heading = element('h3', 'gtt-editor-heading', t('attachment.title'));
    heading.append(this.count);
    const picker = element('input', '');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    picker.addEventListener('change', () => {
      this.addFiles(Array.from(picker.files ?? []));
      picker.value = '';
    });
    const attach = element('button', 'gtt-attachment-add', t('attachment.attach'));
    attach.prepend(Icons.plus(17));
    addMenu(heading, attach, () => [
      [t('attachment.upload'), icon('upload'), () => picker.click()],
      [t('attachment.byLink'), icon('link'), () => this.linkDialog()],
    ]);

    this.error.setAttribute('role', 'alert');
    this.error.hidden = true;
    this.element.tabIndex = 0;
    this.element.setAttribute('aria-label', t('attachment.title'));
    this.element.append(heading, picker, this.hint, this.rows, this.note, this.error);
    this.element.addEventListener('keydown', event => {
      if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.ctrlKey || event.metaKey))) return;
      const open = this.element.querySelector<HTMLElement>('.gtt-attachment-menu:popover-open');
      if (open) {
        event.preventDefault();
        open.hidePopover();
      }
    });
    this.element.addEventListener('dragover', event => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      this.element.classList.add('is-dropping');
    });
    this.element.addEventListener('dragleave', event => {
      if (event.relatedTarget instanceof Node && this.element.contains(event.relatedTarget)) return;
      this.element.classList.remove('is-dropping');
    });
    this.element.addEventListener('drop', event => {
      this.element.classList.remove('is-dropping');
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      this.addFiles(Array.from(event.dataTransfer.files));
    });
    this.element.addEventListener('paste', event => {
      const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
      if (!images.length) return;
      event.preventDefault();
      event.stopPropagation();
      this.addFiles(images);
    });
    this.refresh();
  }

  focus(): void {
    this.element.focus({ preventScroll: true });
    this.element.scrollIntoView({ block: 'nearest' });
  }

  addFiles(files: File[]): void {
    if (!files.length) return;
    for (const file of files) this.draft.pendingFiles.push({ id: crypto.randomUUID(), file });
    this.commit();
  }

  refresh(): void {
    const { attachments, pendingFiles } = this.draft;
    const count = attachments.length + pendingFiles.length;
    this.count.textContent = String(count);
    this.count.hidden = this.note.hidden = count === 0;
    this.hint.hidden = count > 0;
    this.error.hidden = true;
    this.uploads.clear();
    this.rows.replaceChildren(
      ...attachments.map(item => this.linkRow(item)), ...pendingFiles.map(item => this.fileRow(item)),
    );
  }

  progress(id: string, loaded: number, total: number): void {
    const bar = this.uploads.get(id);
    if (!bar) return;
    bar.hidden = false;
    bar.max = total || 1;
    bar.value = total ? loaded : 1;
  }

  private commit(): void {
    this.changed();
    this.refresh();
  }

  private fileRow({ id, file }: PendingAttachment): HTMLElement {
    const row = element('div', 'gtt-attachment-row');
    const name = element('span', 'gtt-attachment-name', file.name);
    name.title = file.name;
    name.dir = 'auto';
    const status = element('span', 'gtt-attachment-status', t('attachment.pending'));
    const bar = element('progress', 'gtt-attachment-progress');
    bar.setAttribute('aria-label', t('attachment.progress', { name: file.name }));
    bar.hidden = true;
    this.uploads.set(id, bar);
    const remove = button('gtt-editor-icon', t('attachment.removePending', { name: file.name }), () => {
      this.draft.pendingFiles = this.draft.pendingFiles.filter(item => item.id !== id);
      this.commit();
    }, Icons.close(17));
    row.append(icon(file.type.startsWith('image/') ? 'image' : 'file'), name, bar, status,
      element('span', 'gtt-attachment-detail', sizeLabel(file.size)), remove);
    return row;
  }

  private linkRow(item: Attachment): HTMLElement {
    // Adding another file must not refetch all existing Drive attachments.
    const existing = this.links.get(item);
    if (existing) return existing;
    const row = element('div', 'gtt-attachment-row');
    this.links.set(item, row);
    const open = button('gtt-attachment-open', '', () => openUrl(item.url));
    const name = element('span', 'gtt-attachment-name');
    name.dir = 'auto';
    const detail = element('span', 'gtt-attachment-detail');
    const more = element('button', 'gtt-editor-icon');
    more.append(icon('more'));
    const id = driveFileId(item.url);
    const host = new URL(item.url).host;
    let managed: DriveAttachment | undefined;
    let revision = 0;
    const render = (file?: DriveAttachment) => {
      managed = file?.fileId === id ? file : undefined;
      name.textContent = managed?.name || item.name || item.url;
      open.title = item.url;
      more.title = t('attachment.actions', { name: name.textContent });
      more.setAttribute('aria-label', more.title);
      const image = managed ? icon(managed.mimeType.startsWith('image/') ? 'image' : 'file') : icon('link');
      open.replaceChildren(image, name);
      detail.textContent = managed ? sizeLabel(managed.size) : item.name ? host : '';
      detail.hidden = !detail.textContent;
    };
    const read = async () => {
      if (!id) return;
      const request = ++revision;
      await this.attachments.metadata(id, file => {
        if (request === revision) render(file);
      });
    };
    const detach = () => {
      this.draft.attachments = this.draft.attachments.filter(link => link !== item);
      this.commit();
    };
    render();
    row.append(open, detail);
    addMenu(row, more, () => {
      const file = managed;
      const options: Choice[] = [[t('attachment.open'), icon('open'), () => openUrl(item.url)]];
      const download = file?.downloadUrl;
      if (download) options.push([t('attachment.download'), icon('download'), () => openUrl(download)]);
      if (id && !file) options.push([t('attachment.connect'), Icons.refresh(), async () => {
        this.error.hidden = true;
        try {
          await this.attachments.authorize();
          await read();
          if (!managed) throw new Error(t('attachment.unavailable'));
        } catch (cause) {
          this.error.hidden = false;
          this.error.textContent = errorText(cause);
        }
      }]);
      options.push(
        [t('attachment.rename'), Icons.edit(), () => this.rename(item, file, updated => {
          revision++;
          render(updated);
        })],
        [t('attachment.detach'), icon('detach'), detach],
      );
      if (file) options.push([t('attachment.trash'), Icons.trash(), () => this.trash(file, detach), true]);
      return options;
    });
    if (id) void read().catch(() => { /* Keep the original link usable when offline. */ });
    return row;
  }

  private linkDialog(): void {
    const url = element('input', '');
    url.type = 'url';
    url.required = true;
    url.placeholder = 'https://';
    const name = element('input', '');
    this.dialog(t('attachment.byLink'), t('attachment.attach'), [
      this.field(t('attachment.url'), url), this.field(t('attachment.optionalName'), name),
      element('p', '', t('attachment.visible')),
    ], () => {
      const value = normalizeAttachmentUrl(url.value);
      if (!value) throw new Error(t('attachment.invalidLink'));
      if (this.draft.attachments.some(item => item.url === value)) throw new Error(t('attachment.duplicate'));
      const label = inputName(name);
      this.draft.attachments.push(label ? { url: value, name: label } : { url: value });
      this.commit();
    });
  }

  private rename(item: Attachment, file: DriveAttachment | undefined, render: (file: DriveAttachment) => void): void {
    const name = element('input', '');
    name.value = file?.name ?? item.name ?? '';
    name.required = !!file;
    const fields: HTMLElement[] = [this.field(t(file ? 'attachment.name' : 'attachment.optionalName'), name)];
    if (file) fields.push(element('p', '', t('attachment.renameWarning')));
    this.dialog(t(file ? 'attachment.renameFile' : 'attachment.renameLink'), t('attachment.rename'), fields, async () => {
      const value = inputName(name);
      if (file) {
        if (value !== file.name) render(await this.attachments.rename(file.fileId, value));
        return;
      }
      this.draft.attachments = this.draft.attachments.map(link =>
        link === item ? { url: item.url, name: value || undefined } : link);
      this.commit();
    });
    name.select();
  }

  private trash(file: DriveAttachment, detach: () => void): void {
    this.dialog(t('attachment.trashTitle', { name: file.name }), t('attachment.trashConfirm'),
      [element('p', '', t('attachment.trashWarning'))], async () => {
        await this.attachments.trash(file.fileId);
        detach();
      }, true);
  }

  private field(label: string, input: HTMLInputElement): HTMLElement {
    const wrap = element('label', 'gtt-attachment-field', label);
    input.autocomplete = 'off';
    input.dir = 'auto';
    wrap.append(input);
    return wrap;
  }

  private dialog(
    title: string, action: string, fields: HTMLElement[], apply: () => void | Promise<void>, danger = false,
  ): void {
    const dialog = element('dialog', 'gtt-editor gtt-editor-confirm gtt-attachment-dialog');
    dialog.setAttribute('aria-label', title);
    const error = element('div', 'gtt-editor-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    let busy = false;
    const cancel = () => { if (!busy) this.modals.dismiss(dialog); };
    const form = element('form', 'gtt-attachment-form');
    const actions = element('footer', 'gtt-editor-actions');
    const submit = element('button', danger ? 'gtt-editor-danger' : 'gtt-editor-primary', action);
    submit.type = 'submit';
    actions.append(button('gtt-editor-secondary', t('task.subtask.cancel'), cancel), submit);
    form.append(...fields, error, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      busy = true;
      error.hidden = true;
      submit.disabled = true;
      dialog.setAttribute('aria-busy', 'true');
      try {
        await apply();
        this.modals.dismiss(dialog);
      } catch (cause) {
        error.hidden = false;
        error.textContent = errorText(cause);
      } finally {
        busy = false;
        submit.disabled = false;
        dialog.removeAttribute('aria-busy');
      }
    });
    dialog.append(element('h2', '', title), form);
    this.modals.show(dialog, cancel, danger ? undefined : () => form.requestSubmit());
  }
}
