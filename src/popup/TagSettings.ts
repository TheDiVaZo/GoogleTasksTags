import { TagParser } from '../domain/TagParser';
import { i18n, t } from '../i18n/i18n';
import {
  cachedTagNames, isTagColor, loadMetadata, TAG_METADATA_KEY, TAG_NAMES_KEY,
  TagProperty, type TagMetadata,
} from '../settings/TagMetadata';
import type { BackgroundRequest, BackgroundResponse, TagChangeResult } from '../shared/messages';
import { Icons } from '../ui/icons';
import { tagForeground } from '../ui/tagColors';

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
  private readonly rows = document.getElementById('tagRows')!;
  private readonly count = document.getElementById('tagCount')!;
  private readonly notice = document.getElementById('tagNotice')!;
  private readonly refresh = document.getElementById('refreshTags') as HTMLButtonElement;
  private readonly signIn = document.getElementById('tagSignIn') as HTMLButtonElement;
  private readonly dialog = document.getElementById('tagDialog') as HTMLDialogElement;
  private names: string[] = [];
  private metadata = new Map<string, TagMetadata>();
  private busy = false;
  private editing = false;
  private locale = '';
  private revision = 0;

  start(): void {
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
    void this.load(false);
  }

  stop(): void {
    chrome.storage.onChanged.removeListener(this.onStorageChange);
  }

  refreshLocale(): void {
    if (this.locale === i18n.getLocale()) return;
    this.locale = i18n.getLocale();
    this.render();
  }

  private readonly onStorageChange = (changes: Record<string, chrome.storage.StorageChange>): void => {
    if (changes[TAG_NAMES_KEY] || changes[TAG_METADATA_KEY]) {
      void this.readCatalog().catch(() => this.message(t('tags.error.storage'), true));
    }
  };

  private async readCatalog(): Promise<void> {
    const revision = ++this.revision;
    const [names, metadata] = await Promise.all([cachedTagNames(), loadMetadata()]);
    if (revision !== this.revision) return;
    this.names = [...new Set([...names, ...metadata.keys()])].sort((a, b) => a.localeCompare(b));
    this.metadata = metadata;
    this.render();
  }

  private async request<T>(message: BackgroundRequest): Promise<T> {
    const response: BackgroundResponse<T> = await chrome.runtime.sendMessage(message);
    if (!response.ok) {
      this.signIn.hidden = response.code !== 'AUTH_REQUIRED';
      throw new Error(response.error);
    }
    this.signIn.hidden = true;
    return response.data;
  }

  private async load(refresh: boolean, signIn = false): Promise<void> {
    if (this.busy) return;
    this.refresh.disabled = true;
    this.message(t('tags.loading'));
    try {
      await this.readCatalog();
      if (signIn) await this.request({ type: 'AUTH_SIGN_IN' });
      await this.request({ type: 'GET_TAGS', refresh });
      await this.readCatalog();
      if (!this.busy) {
        this.message('');
        if (!this.names.length) this.render();
      }
    } catch (error) {
      this.error(error);
    } finally {
      this.refresh.disabled = this.busy;
    }
  }

  private message(text: string, error = false): void {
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
    const scroll = this.rows.scrollTop;
    const rows = this.names.map(name => this.row(name));
    if (!rows.length && this.notice.hidden) {
      const empty = document.createElement('div');
      empty.className = 'tag-notice';
      empty.textContent = t('nav.tags_section.empty');
      rows.push(empty);
    }
    this.rows.replaceChildren(...rows);
    this.rows.scrollTop = scroll;
  }

  private row(tag: string): HTMLElement {
    const row = document.createElement('section');
    row.className = 'tag-row';
    const header = document.createElement('div');
    header.className = 'tag-row-header';
    const name = document.createElement('h3');
    name.textContent = name.title = tag;
    const edit = button(t('tags.rename', { tag }), () => this.editName(tag, name), Icons.edit(16));
    const trash = button(t('tags.delete', { tag }), () => void this.change(tag, null), Icons.trash(17));
    trash.classList.add('tag-trash');
    header.append(name, edit, trash);

    const color = this.metadata.get(tag)?.getProperty(TagProperty.COLOR);
    const line = document.createElement('div');
    line.className = 'tag-color-row';
    const label = document.createElement('span');
    label.textContent = t('tags.color');
    const swatch = button('', () => this.chooseColor(tag, color));
    swatch.className = 'tag-swatch';
    swatch.title = color ?? t('tags.default_color');
    swatch.setAttribute('aria-label', t('tags.pick', { tag }) + ' · ' + swatch.title);
    if (color) swatch.style.backgroundColor = color;
    line.append(label, swatch);
    row.append(header, line);
    return row;
  }

  private editName(tag: string, name: HTMLElement): void {
    if (this.busy || this.editing) return;
    this.editing = true;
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

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = this.rows.inert = this.refresh.disabled = true;
    this.message(t('tags.updating'));
    try {
      await action();
      await this.readCatalog();
    } catch (error) {
      this.error(error);
    } finally {
      this.busy = this.rows.inert = this.refresh.disabled = false;
    }
  }

  private change(from: string, to: string | null, confirmation?: string): Promise<void> {
    return this.run(async () => {
      const result = await this.request<TagChangeResult>({ type: 'CHANGE_TAG', from, to, confirmation });
      if (result.kind === 'confirm') {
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
      }
    });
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
    if (this.busy) return;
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
      void this.run(async () => {
        await this.request({ type: 'SET_TAG_COLOR', tag, color });
        this.message('');
      });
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
