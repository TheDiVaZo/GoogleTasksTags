import { t } from '../i18n/i18n';
import { isTagColor } from '../settings/TagMetadata';
import { button, element } from './editor/ModalManager';
import { tagForeground } from './tagColors';

const PALETTE = [
  '#D50000', '#E67C73', '#F4511E', '#F6BF26', '#33B679', '#0B8043',
  '#039BE5', '#4285F4', '#3F51B5', '#7986CB', '#8E24AA', '#616161',
  '#F28B82', '#FDD663', '#81C995', '#8AB4F8', '#C58AF9', '#FBA9D6',
];

/** Shared by the settings popup and the sidebar dialogs. A null value means no custom color. */
export function createTagColorPicker(current: string | null, onChange: () => void) {
  const body = element('div', 'gtt-tag-colors');
  const palette = element('div', 'tag-palette');
  const custom = element('div', 'tag-custom');
  const picker = element('input', '');
  picker.type = 'color';
  picker.name = 'tagColor';
  picker.setAttribute('aria-label', t('tags.custom'));
  picker.title = t('tags.custom');
  const hex = element('input', 'tag-input');
  hex.name = 'tagHex';
  hex.setAttribute('aria-label', t('tags.hex'));
  hex.placeholder = '#4285F4';
  hex.spellcheck = false;
  hex.title = t('tags.error.color');
  let valid = true;
  const select = (value: string | null) => {
    hex.value = value?.toUpperCase() ?? '';
    picker.value = value ?? '#4285F4';
    valid = true;
    hex.removeAttribute('aria-invalid');
    for (const swatch of palette.querySelectorAll('button')) {
      swatch.setAttribute('aria-pressed', String(swatch.title === hex.value));
    }
  };
  for (const value of PALETTE) {
    const swatch = button('tag-swatch', '', () => {
      select(value);
      onChange();
    });
    swatch.setAttribute('aria-label', value);
    swatch.title = value;
    swatch.style.backgroundColor = value;
    swatch.style.color = tagForeground(value);
    palette.append(swatch);
  }
  picker.addEventListener('input', () => {
    select(picker.value);
    onChange();
  });
  hex.addEventListener('input', () => {
    const color = '#' + hex.value.trim().replace(/^#/, '');
    if (isTagColor(color)) select(color);
    else {
      valid = false;
      hex.setAttribute('aria-invalid', 'true');
    }
    onChange();
  });
  select(current);
  custom.append(picker, hex);
  body.append(palette, custom);
  return {
    body, custom, hex,
    get valid() { return valid; },
    get color() { return hex.value ? picker.value.toUpperCase() : null; },
    reset() { select(null); onChange(); },
  };
}
