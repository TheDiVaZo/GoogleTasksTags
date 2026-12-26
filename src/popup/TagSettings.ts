import { TagParser } from '../domain/TagParser';
import { i18n, t } from '../i18n/i18n';
import { cachedTagNames, isTagColor, TAG_NAMES_KEY, TagProperty, TagMetadata } from '../settings/TagMetadata';
import { TagOrderStore } from '../settings/TagOrderStore';
import { accountSender, currentAccountId, scopedKey } from '../shared/account';
import type { BackgroundRequest, TagChangeResult } from '../shared/messages';
import { Icons } from '../ui/icons';
import { bindTagReorder, createTagGrip } from '../ui/tabReorder';
import { changedTagColors, tagForeground, watchTagMetadata } from '../ui/tagColors';

const PALETTE = [
  '#D50000', '#E67C73', '#F4511E', '#F6BF26', '#33B679', '#0B8043',
  '#039BE5', '#4285F4', '#3F51B5', '#7986CB', '#8E24AA', '#616161',
  '#F28B82', '#FDD663', '#81C995', '#8AB4F8', '#C58AF9', '#FBA9D6',
];

function button(title: string, action: () => void, icon?: SVGSVGElement): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = icon ? 'tag-icon' : 'tag-action';
  if (icon) {
    element.title = title;
    element.setAttribute('aria-label', title);
    element.append(icon);
  } else {
    element.textContent = title;
  }
  element.addEventListener('click', action);
  return element;
}

export class TagSettings {
  private readonly send = accountSender();
  private readonly catalogKey = scopedKey(TAG_NAMES_KEY, currentAccountId());
  private readonly rows = document.getElementById('tagRows')!;
  private readonly count = document.getElementById('tagCount')!;
  private readonly notice = document.getElementById('tagNotice')!;
  private readonly restore = document.getElementById('restoreTagOrder') as HTMLButtonElement;
  private readonly orderHint = document.getElementById('tagOrderHint')!;
  private readonly orderError = document.getElementById('tagOrderError')!;
  private readonly order = new TagOrderStore(() => {
    this.updateNames();
    this.updateResetButtons();
  });
  private orderLoading = true;
  private orderRevision = 0;
  private readonly refresh = document.getElementById('refreshTags') as HTMLButtonElement;
  private readonly signIn = document.getElementById('tagSignIn') as HTMLButtonElement;
  private readonly dialog = document.getElementById('tagDialog') as HTMLDialogElement;
  private readonly swatches = new Map<string, HTMLButtonElement>();
  private readonly pendingColors = new Map<string, { color: string | null }>();
  private catalog = new Set<string>();
  private names: string[] = [];
  private metadata = new Map<string, TagMetadata>();
  private stopMetadata?: () => void;
  private readonly changing = new Set<string>();
  private colorError?: string;
  private loading = false;
  private editing = false;
  private locale = '';
  private revision = 0;

  constructor(private readonly onResetStateChange: () => void) {}

  start(): void {
    bindTagReorder(this.rows, (from, to) => {
      if (!this.orderBusy) void this.saveOrder(this.order.move(from, to, this.names));
    });
    this.restore.addEventListener('click', () => void this.resetOrder());
    void this.order.start().catch(() => this.message(t('tags.error.order_load'), true)).finally(() => {
      this.orderLoading = false;
      this.updateLocks();
    });
    this.refresh.append(Icons.refresh(17));
    this.refresh.onclick = () => void this.load(true);
    this.signIn.onclick = () => void this.load(true, true);
    this.dialog.onclick = event => {
      if (event.target !== this.dialog) return;
      const box = this.dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) this.dialog.close();
    };
    chrome.storage.onChanged.addListener(this.onStorageChange);
    this.stopMetadata = watchTagMetadata(metadata => {
      const changed = changedTagColors(this.metadata, metadata);
      this.metadata = metadata;
      if (changed.some(tag => !this.catalog.has(tag))) this.updateNames();
      for (const tag of changed) {
        if (!this.pendingColors.has(tag)) this.updateSwatch(tag);
      }
    }, () => this.message(t('tags.error.storage'), true));
    void this.load(false);
  }

  stop(): void {
    this.order.stop();
    chrome.storage.onChanged.removeListener(this.onStorageChange);
    this.stopMetadata?.();
  }

  get customOrder(): boolean {
    return this.order.custom;
  }

  get orderBusy(): boolean {
    return this.orderLoading || this.editing || this.changing.size > 0;
  }

  async resetOrder(): Promise<boolean> {
    if (this.orderBusy) return false;
    return !this.order.custom || this.saveOrder(this.order.reset());
  }

  private async saveOrder(operation: Promise<void>): Promise<boolean> {
    const revision = ++this.orderRevision;
    this.orderError.hidden = true;
    try {
      await operation;
      return true;
    } catch {
      if (revision === this.orderRevision) this.orderError.hidden = false;
      return false;
    }
  }

  refreshLocale(): void {
    if (this.locale === i18n.getLocale()) return;
    this.locale = i18n.getLocale();
    this.render();
  }

  private readonly onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === 'local' && changes[this.catalogKey]) {
      void this.readCatalog().catch(() => this.message(t('tags.error.storage'), true));
    }
  };

  private async readCatalog(): Promise<void> {
    const revision = ++this.revision;
    const names = await cachedTagNames();
    if (revision !== this.revision) return;
    this.catalog = new Set(names);
    this.updateNames();
  }

  private updateNames(): void {
    if (this.editing) return;
    // Synced metadata can introduce a tag before it appears in the local catalog.
    const names = this.order.sorted([...this.catalog, ...this.metadata.keys()]);
    if (names.length === this.names.length && names.every((name, i) => this.names[i] === name)) return;
    this.names = names;
    this.render();
  }

  private async request<T>(message: BackgroundRequest): Promise<T> {
    const response = await this.send<T>(message);
    if (!response.ok) {
      if (message.type !== 'SET_TAG_COLOR') this.signIn.hidden = response.code !== 'AUTH_REQUIRED';
      throw new Error(response.error);
    }
    if (message.type !== 'SET_TAG_COLOR') this.signIn.hidden = true;
    return response.data;
  }

  private async load(refresh: boolean, signIn = false): Promise<void> {
    if (this.changing.size || this.loading) return;
    this.loading = true;
    this.refresh.disabled = true;
    this.message(t('tags.loading'));
    try {
      if (signIn) await this.request({ type: 'AUTH_SIGN_IN' });
      await this.readCatalog();
      await this.request({ type: 'GET_TAGS', refresh });
      await this.readCatalog();
      if (!this.changing.size && !this.notice.classList.contains('is-error')) {
        this.message('');
        if (!this.names.length) this.render();
      }
    } catch (error) {
      this.error(error);
    } finally {
      this.loading = false;
      this.refresh.disabled = this.changing.size > 0;
    }
  }

  private message(text: string, error = false): void {
    this.colorError = undefined;
    this.notice.textContent = text;
    this.notice.hidden = !text;
    this.notice.classList.toggle('is-error', error);
  }

  private error(error: unknown): void {
    this.message(error instanceof Error ? error.message : t('service.error.bg_connection'), true);
  }

  private render(): void {
    if (this.editing) return;
    this.count.textContent = String(this.names.length);
    this.orderHint.hidden = this.names.length < 2;
    const active = document.activeElement;
    const focusedTag = active?.matches('[data-gtt-tag-grip]') && this.rows.contains(active)
      ? active.closest<HTMLElement>('[data-gtt-tag]')?.dataset.gttTag : undefined;
    const scroll = this.rows.scrollTop;
    this.swatches.clear();
    const rows = this.names.map(name => this.row(name));
    if (!rows.length && this.notice.hidden) {
      const empty = document.createElement('div');
      empty.className = 'tag-notice';
      empty.textContent = t('nav.tags_section.empty');
      rows.push(empty);
    }
    this.rows.replaceChildren(...rows);
    this.rows.scrollTop = scroll;
    if (this.changing.size) this.updateLocks();
    if (focusedTag) {
      rows[this.names.indexOf(focusedTag)]?.querySelector<HTMLElement>('[data-gtt-tag-grip]')?.focus();
    }
  }

  private row(tag: string): HTMLElement {
    const row = document.createElement('section');
    row.className = 'tag-row';
    row.dataset.gttTag = tag;
    const header = document.createElement('div');
    header.className = 'tag-row-header';
    const name = document.createElement('h3');
    name.textContent = name.title = tag;
    const edit = button(t('tags.rename', { tag }), () => this.editName(tag, name), Icons.edit(16));
    const trash = button(t('tags.delete', { tag }), () => void this.change(tag, null), Icons.trash(17));
    trash.classList.add('tag-trash');
    const grip = createTagGrip(tag);
    grip.disabled = this.orderBusy || this.names.length < 2;
    header.append(grip, name, edit, trash);

    const line = document.createElement('div');
    line.className = 'tag-color-row';
    const label = document.createElement('span');
    label.textContent = t('tags.color');
    const swatch = button('', () => this.chooseColor(tag, this.colorFor(tag)));
    swatch.className = 'tag-swatch';
    this.swatches.set(tag, swatch);
    this.updateSwatch(tag);
    line.append(label, swatch);
    row.append(header, line);
    return row;
  }

  private colorFor(tag: string): string | undefined {
    const pending = this.pendingColors.get(tag);
    return pending ? pending.color ?? undefined : this.metadata.get(tag)?.getProperty(TagProperty.COLOR);
  }

  private updateSwatch(tag: string): void {
    const swatch = this.swatches.get(tag);
    if (!swatch) return;
    const color = this.colorFor(tag);
    swatch.title = color ?? t('tags.default_color');
    swatch.setAttribute('aria-label', t('tags.pick', { tag }) + ' · ' + swatch.title);
    swatch.style.backgroundColor = color ?? '';
  }

  private async saveColor(tag: string, color: string | null): Promise<void> {
    const selection = { color: color?.toUpperCase() ?? null };
    if (selection.color === (this.colorFor(tag) ?? null)) return;
    if (this.colorError === tag) this.message('');
    this.pendingColors.set(tag, selection);
    this.updateSwatch(tag);
    // Dispatch immediately so closing the popup cannot drop a queued edit.
    try {
      await this.request({ type: 'SET_TAG_COLOR', tag, color: selection.color });
      if (this.pendingColors.get(tag) !== selection) return;
      this.pendingColors.delete(tag);
      // The reply may precede the storage event. Keep the picker on the saved value.
      const metadata = this.metadata.get(tag) ?? new TagMetadata();
      if (selection.color) metadata.setProperty(TagProperty.COLOR, selection.color);
      else metadata.removeProperty(TagProperty.COLOR);
      if (Object.keys(metadata.toJSON()).length) this.metadata.set(tag, metadata);
      else this.metadata.delete(tag);
    } catch (error) {
      if (this.pendingColors.get(tag) !== selection) return;
      this.pendingColors.delete(tag);
      this.updateSwatch(tag);
      this.error(error);
      this.colorError = tag;
    }
  }

  private editName(tag: string, name: HTMLElement): void {
    if (this.changing.size || this.editing) return;
    this.editing = true;
    this.updateLocks();
    const input = document.createElement('input');
    input.name = 'tagName';
    input.className = 'tag-input tag-edit';
    input.value = tag;
    input.setAttribute('aria-label', t('tags.rename', { tag }));
    input.spellcheck = false;
    input.autocomplete = 'off';
    name.replaceWith(input);
    let cancelled = false;
    input.onkeydown = event => {
      if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      cancelled = event.key === 'Escape';
      input.blur();
    };
    input.onblur = () => {
      this.editing = false;
      const next = input.value.trim();
      input.replaceWith(name);
      this.updateNames();
      this.updateLocks();
      if (cancelled || next === tag) return;
      if (!TagParser.isValidTag(next)) {
        this.message(t('tag_picker.hint.invalid'), true);
        return;
      }
      void this.change(tag, next);
    };
    input.focus();
    input.select();
  }

  private updateResetButtons(): void {
    this.restore.disabled = this.orderBusy || !this.order.custom;
    this.onResetStateChange();
  }

  private updateLocks(): void {
    this.updateResetButtons();
    this.refresh.disabled = this.loading || this.changing.size > 0;
    for (const grip of this.rows.querySelectorAll<HTMLButtonElement>('[data-gtt-tag-grip]')) {
      grip.disabled = this.orderBusy || this.names.length < 2;
    }
    for (const button of this.rows.querySelectorAll<HTMLButtonElement>('.tag-icon')) {
      button.disabled = this.changing.size > 0;
    }
    for (const [tag, swatch] of this.swatches) swatch.disabled = this.changing.has(tag);
  }

  private async change(from: string, to: string | null, confirmation?: string): Promise<void> {
    if (this.changing.size) return;
    this.changing.add(from);
    if (to) this.changing.add(to);
    this.updateLocks();
    this.message(t('tags.updating'));
    try {
      const result = await this.request<TagChangeResult>({ type: 'CHANGE_TAG', from, to, confirmation });
      if (result.kind === 'confirm') {
        // Don't replace a color picker opened for another tag during the scan.
        if (this.dialog.open) {
          await new Promise<void>(resolve => this.dialog.addEventListener('close', () => resolve(), { once: true }));
        }
        this.message('');
        const params = { from, to: to ?? '', count: result.count };
        const title = t(to ? 'tags.merge_title' : 'tags.delete_title', params);
        const body = document.createElement('p');
        body.textContent = (confirmation ? t('tags.changed') + ' ' : '') +
          t(to ? 'tags.merge_text' : 'tags.delete_text', params);
        const confirm = button(t(to ? 'tags.merge_action' : 'tags.delete_action'), () => {
          this.dialog.close();
          void this.change(from, to, result.confirmation);
        });
        if (!to) confirm.classList.add('is-destructive');
        this.showDialog(title, body, confirm);
      } else {
        this.message(t(result.failed ? 'tags.partial' : 'tags.done', {
          count: result.count, failed: result.failed,
        }), result.failed > 0);
        await this.readCatalog();
      }
    } catch (error) {
      this.error(error);
    } finally {
      this.changing.clear();
      this.updateLocks();
    }
  }

  private showDialog(title: string, body: HTMLElement, confirm: HTMLButtonElement, reset?: HTMLButtonElement): void {
    const heading = document.createElement('h2');
    heading.id = 'tagDialogTitle';
    heading.textContent = title;
    const actions = document.createElement('div');
    actions.className = 'tag-actions';
    const cancel = button(t('tag_picker.cancel'), () => this.dialog.close());
    confirm.classList.add('is-primary');
    if (reset) actions.append(reset);
    actions.append(cancel, confirm);
    this.dialog.replaceChildren(heading, body, actions);
    this.dialog.showModal();
    cancel.focus();
  }

  private chooseColor(tag: string, current?: string): void {
    if (this.changing.has(tag)) return;
    const body = document.createElement('div');
    const palette = document.createElement('div');
    palette.className = 'tag-palette';
    const custom = document.createElement('div');
    custom.className = 'tag-custom';
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.name = 'tagColor';
    picker.setAttribute('aria-label', t('tags.custom'));
    const hex = document.createElement('input');
    hex.className = 'tag-input';
    hex.name = 'tagHex';
    hex.setAttribute('aria-label', t('tags.hex'));
    hex.placeholder = '#4285F4';
    hex.spellcheck = false;
    const save = (color: string | null): void => {
      this.dialog.close();
      void this.saveColor(tag, color);
    };
    const apply = button(t('tags.apply'), () => save(picker.value));
    const select = (value: string): void => {
      hex.value = value.toUpperCase();
      picker.value = value;
      apply.disabled = false;
      hex.removeAttribute('aria-invalid');
      for (const swatch of palette.querySelectorAll('button')) {
        swatch.setAttribute('aria-pressed', String(swatch.title === hex.value));
      }
    };
    for (const value of PALETTE) {
      const swatch = button(value, () => select(value));
      swatch.className = 'tag-swatch';
      swatch.setAttribute('aria-label', value);
      swatch.title = value;
      swatch.textContent = '';
      swatch.style.backgroundColor = value;
      swatch.style.color = tagForeground(value);
      palette.append(swatch);
    }
    picker.oninput = () => select(picker.value);
    hex.oninput = () => {
      const color = '#' + hex.value.trim().replace(/^#/, '');
      if (isTagColor(color)) select(color);
      else {
        hex.setAttribute('aria-invalid', 'true');
        apply.disabled = true;
      }
    };
    hex.title = t('tags.error.color');
    hex.onkeydown = event => {
      if (event.key === 'Enter' && !apply.disabled) apply.click();
    };
    select(current ?? '#4285F4');
    custom.append(picker, hex);
    body.append(palette, custom);
    this.showDialog(t('tags.pick', { tag }), body, apply, button(t('tags.default'), () => save(null)));
  }
}
