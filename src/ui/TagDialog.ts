import { TagParser } from '../domain/TagParser';
import { t } from '../i18n/i18n';
import { button, element, type ModalManager } from './editor/ModalManager';
import { createTagColorPicker } from './TagColorPicker';
import { tagColor } from './tagColors';

type TagEdit = { kind: 'create' } | { kind: 'rename' | 'color'; tag: string };
export type TagAction = TagEdit | { kind: 'delete'; tag: string };

export function showTagDialog(
  modals: ModalManager, action: TagEdit, save: (tag: string, color: string | null) => Promise<void>,
): void {
  const original = action.kind === 'create' ? '' : action.tag;
  const title = action.kind === 'create' ? t('tags.create')
    : t(action.kind === 'rename' ? 'tags.rename' : 'tags.pick', { tag: original });
  const dialog = element('dialog', 'gtt-editor gtt-editor-confirm gtt-tag-dialog');
  dialog.setAttribute('aria-label', title);
  dialog.append(element('h2', '', title));
  const name = element('input', 'gtt-tag-name');
  name.value = original;
  name.autocomplete = 'off';
  name.spellcheck = false;
  if (action.kind !== 'color') {
    const label = element('label', 'gtt-tag-field', t('tag_picker.input_aria'));
    label.append(name);
    dialog.append(label);
    name.oninput = update;
  }

  const currentColor = action.kind === 'color' ? tagColor(action.tag) : undefined;
  const colors = action.kind === 'rename' ? undefined : createTagColorPicker(currentColor ?? null, update);
  const reset = button('gtt-tag-default', t('tags.default_color'), () => colors?.reset());
  if (colors) {
    colors.hex.placeholder = '#RRGGBB';
    colors.custom.append(reset);
    if (action.kind === 'create') dialog.append(element('div', 'gtt-tag-field', t('tags.color')));
    dialog.append(colors.body);
  }

  let saving = false;
  const error = element('div', 'gtt-tag-error');
  error.setAttribute('role', 'alert');
  const close = () => { if (!saving) modals.dismiss(dialog); };
  const apply = button('gtt-editor-primary',
    t(action.kind === 'create' ? 'tags.create' : action.kind === 'color' ? 'tags.apply' : 'editor.save'), submit);
  const actions = element('footer', 'gtt-editor-actions');
  actions.append(button('gtt-editor-secondary', t('tag_picker.cancel'), close), apply);
  dialog.append(error, actions);

  function update(): void {
    const tag = name.value.trim();
    const invalid = !!tag && !TagParser.isValidTag(tag);
    name.setAttribute('aria-invalid', String(invalid));
    if (colors) reset.setAttribute('aria-pressed', String(colors.valid && !colors.color));
    error.textContent = invalid ? t('tag_picker.hint.invalid')
      : colors && !colors.valid ? t('tags.error.color') : '';
    apply.disabled = saving || !tag || !!error.textContent || (action.kind === 'rename' && tag === original);
  }

  async function submit(): Promise<void> {
    if (saving || apply.disabled) return;
    saving = true;
    dialog.setAttribute('aria-busy', 'true');
    apply.disabled = true;
    try {
      await save(name.value.trim(), colors?.color ?? null);
      modals.dismiss(dialog);
    } catch (reason) {
      saving = false;
      dialog.removeAttribute('aria-busy');
      update();
      error.textContent = reason instanceof Error ? reason.message : t('tags.error.storage');
    }
  }

  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && (event.target === name || event.target === colors?.hex)) {
      event.preventDefault();
      if (!event.repeat) void submit();
    }
  });
  update();
  modals.show(dialog, close, submit);
  if (action.kind !== 'color') name.select();
}
