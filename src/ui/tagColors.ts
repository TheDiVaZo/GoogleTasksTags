import { SettingsRepository } from '../settings/SettingsRepository';
import { loadMetadata, parseMetadata, TAG_METADATA_KEY, TagProperty, type TagMetadata } from '../settings/TagMetadata';

let metadata = new Map<string, TagMetadata>();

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
  paintTagColor(element, name);
}

export function tagColor(name: string): string | undefined {
  return metadata.get(name)?.getProperty(TagProperty.COLOR);
}

function paintTagColor(element: HTMLElement, name: string): void {
  const color = tagColor(name);
  element.classList.toggle('gtt-colored-tag', Boolean(color));
  if (color) {
    element.style.setProperty('--gtt-tag-bg', color);
    element.style.setProperty('--gtt-tag-text', tagForeground(color));
  } else {
    element.style.removeProperty('--gtt-tag-bg');
    element.style.removeProperty('--gtt-tag-text');
  }
}

// Observe the local settings cache for the first read and subsequent storage events.
export function watchTagMetadata(
  update: (metadata: Map<string, TagMetadata>) => void,
  onError?: () => void,
): () => void {
  const storage = new SettingsRepository([TAG_METADATA_KEY]);
  let revision = 0;
  let initialized = false;
  async function initialize(): Promise<void> {
    const current = ++revision;
    const next = await loadMetadata(storage).catch(() => null);
    if (current !== revision) return;
    if (!next) return onError?.();
    initialized = true;
    update(next);
  }
  const unsubscribe = storage.onChange(changes => {
    const change = changes[TAG_METADATA_KEY];
    if (!change) return;
    if (!initialized) void initialize();
    else update(parseMetadata(change.newValue));
  });
  void initialize();
  return () => {
    revision++;
    unsubscribe();
  };
}

export function changedTagColors(previous: Map<string, TagMetadata>, next: Map<string, TagMetadata>): string[] {
  const names = new Set([...previous.keys(), ...next.keys()]);
  return [...names].filter(name =>
    previous.get(name)?.getProperty(TagProperty.COLOR) !== next.get(name)?.getProperty(TagProperty.COLOR));
}

// Repaint only matching chips. Avoid a large selector list on the initial load.
export function watchTagColors(onChange?: (manualTags: ReadonlySet<string>) => void): () => void {
  const stop = watchTagMetadata(next => {
    const changed = changedTagColors(metadata, next);
    metadata = next;
    const manualTags = new Set<string>();
    for (const [name, meta] of next) {
      if (meta.getProperty(TagProperty.KEEP_EMPTY)) manualTags.add(name);
    }
    onChange?.(manualTags);
    if (!changed.length) return;
    const selector = changed.length === 1
      ? `[data-gtt-color-tag="${CSS.escape(changed[0]!)}"]`
      : '[data-gtt-color-tag]';
    const names = new Set(changed);
    document.querySelectorAll<HTMLElement>(selector).forEach(element => {
      const tag = element.dataset.gttColorTag!;
      if (names.has(tag)) paintTagColor(element, tag);
    });
  });
  return () => {
    stop();
    metadata.clear();
  };
}
