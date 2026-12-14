export const TAB_IDS = ['all', 'starred', 'search', 'lists', 'tags'] as const;
export type TabId = (typeof TAB_IDS)[number];
export type NativeTabId = 'all' | 'starred';
export type StartupTab = TabId | 'last' | 'google';

export interface TabPreference {
  readonly id: TabId;
  readonly visible: boolean;
}

export const DEFAULT_TABS: readonly TabPreference[] = Object.freeze(
  TAB_IDS.map(id => Object.freeze({ id, visible: true })),
);

export function isTabId(value: unknown): value is TabId {
  return TAB_IDS.some(id => id === value);
}

export function isNativeTab(value: unknown): value is NativeTabId {
  return value === 'all' || value === 'starred';
}

/** Keep the saved order and append tabs introduced since the preferences were saved. */
export function sanitizeTabs(raw: unknown): TabPreference[] {
  const tabs: TabPreference[] = [];
  const seen = new Set<TabId>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || !isTabId(entry.id) || seen.has(entry.id)) continue;
      tabs.push({ id: entry.id, visible: entry.visible !== false });
      seen.add(entry.id);
    }
  }
  for (const id of TAB_IDS) {
    if (!seen.has(id)) tabs.push({ id, visible: true });
  }
  if (!tabs.some(tab => tab.visible)) tabs[0] = { ...tabs[0]!, visible: true };
  return tabs;
}

export function reorderTabs(tabs: readonly TabPreference[], from: TabId, to: TabId): TabPreference[] {
  const order = [...tabs];
  const source = order.findIndex(tab => tab.id === from);
  const target = order.findIndex(tab => tab.id === to);
  if (source !== target && source >= 0 && target >= 0) {
    const [moved] = order.splice(source, 1);
    order.splice(target, 0, moved!);
  }
  return order;
}

function visibleTab(tabs: readonly TabPreference[], target: TabId | null): TabId {
  return target && tabs.some(tab => tab.id === target && tab.visible)
    ? target
    : tabs.find(tab => tab.visible)?.id ?? 'all';
}

export function sanitizeStartupTab(raw: unknown, tabs: readonly TabPreference[]): StartupTab {
  if (isTabId(raw)) return visibleTab(tabs, raw);
  return raw === 'last' ? raw : 'google';
}

export function resolveStartupTab(
  tabs: readonly TabPreference[],
  startup: StartupTab,
  native: NativeTabId,
  last: TabId | null,
): TabId {
  return visibleTab(tabs, startup === 'google' ? native : startup === 'last' ? last : startup);
}
