import { loadMetadata, TAG_METADATA_KEY, TagProperty, type TagMetadata } from '../settings/TagMetadata';

let colors = new Map<string, TagMetadata>();

export function tagForeground(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(start => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
  return luminance > 0.179 ? '#000000' : '#ffffff';
}

export function bindTagColor(element: HTMLElement, name: string): void {
  element.dataset.gttColorTag = name;
  const color = colors.get(name)?.getProperty(TagProperty.COLOR);
  element.classList.toggle('gtt-colored-tag', Boolean(color));
  if (color) {
    element.style.setProperty('--gtt-tag-bg', color);
    element.style.setProperty('--gtt-tag-text', tagForeground(color));
  } else {
    element.style.removeProperty('--gtt-tag-bg');
    element.style.removeProperty('--gtt-tag-text');
  }
}

// Repaint existing nodes in place so a color edit never interrupts a native editor or picker.
export function watchTagColors(): () => void {
  let revision = 0;
  async function reload(): Promise<void> {
    const current = ++revision;
    const next = await loadMetadata().catch(() => null);
    if (!next || current !== revision) return;
    colors = next;
    document.querySelectorAll<HTMLElement>('[data-gtt-color-tag]').forEach(element => {
      bindTagColor(element, element.dataset.gttColorTag!);
    });
  }
  const listener = (changes: Record<string, chrome.storage.StorageChange>): void => {
    if (changes[TAG_METADATA_KEY]) void reload();
  };
  chrome.storage.onChanged.addListener(listener);
  void reload();
  return () => {
    revision++;
    chrome.storage.onChanged.removeListener(listener);
  };
}
