import { isLanguageSetting, type LanguageSetting } from '../i18n/detectLanguage';
import type { BoardGrouping } from '../domain/BoardDefinitions';
import {
  DEFAULT_TABS, sanitizeStartupTab, sanitizeTabs, TAB_IDS, type StartupTab, type TabId, type TabPreference,
} from './tabs';

export type { LanguageSetting };

export type StarredGrouping = BoardGrouping;

export function isStarredGrouping(value: unknown): value is StarredGrouping {
  return value === 'single' || value === 'lists' || value === 'tags';
}

export interface TabActions {
  readonly showQuickDelete: boolean;
  readonly showColumnActions: boolean;
}

// Keep actions keyed by tab ID so moving, hiding or restoring a tab cannot reset them.
function sanitizeTabActions(raw: unknown): Readonly<Record<TabId, TabActions>> {
  const saved = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const actions = {} as Record<TabId, TabActions>;
  for (const id of TAB_IDS) {
    const entry = saved[id];
    const options = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    actions[id] = Object.freeze({
      showQuickDelete: options.showQuickDelete !== false,
      showColumnActions: options.showColumnActions !== false,
    });
  }
  return Object.freeze(actions);
}

export interface ExtensionSettings {
  // General
  language: LanguageSetting;
  defaultListId: string;
  showListBadge: boolean;
  showListBadgeIcon: boolean;
  persistHiddenTags: boolean;
  showSidebarTagsSection: boolean;

  // Navigation and native boards
  tabs: readonly TabPreference[];
  tabActions: Readonly<Record<TabId, TabActions>>;
  startupTab: StartupTab;
  showNativeTags: boolean;
  showNativeTaskEditor: boolean;
  replaceStarredBoard: boolean;
  starredGrouping: StarredGrouping;
  showStarredTags: boolean;
  showNativeColumnCounts: boolean;
  showNativeListsToolbar: boolean;
}

export const SETTINGS_STORAGE_KEY = 'gtt_settings_v1';
export const HIDDEN_TAGS_STORAGE_KEY = 'gtt_hidden_tags_v1';
export const LAST_TAB_STORAGE_KEY = 'gtt_last_tab_v1';

export const DEFAULT_SETTINGS: Readonly<ExtensionSettings> = Object.freeze({
  language: 'auto',
  defaultListId: '',
  tabs: DEFAULT_TABS,
  tabActions: sanitizeTabActions(undefined),
  startupTab: 'google',
  showNativeTags: true,
  showNativeTaskEditor: true,
  replaceStarredBoard: true,
  starredGrouping: 'single',
  showStarredTags: true,
  showNativeColumnCounts: true,
  showNativeListsToolbar: true,
  showSidebarTagsSection: true,
  showListBadge: true,
  showListBadgeIcon: true,
  persistHiddenTags: false,
});

function readBool(source: Record<string, unknown>, key: keyof ExtensionSettings): boolean {
  const val = source[key];
  return typeof val === 'boolean' ? val : (DEFAULT_SETTINGS[key] as boolean);
}

export function sanitizeSettings(raw: unknown): ExtensionSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const language: LanguageSetting = isLanguageSetting(obj.language)
    ? obj.language
    : DEFAULT_SETTINGS.language;
  const tabs = sanitizeTabs(obj.tabs);

  return {
    language,
    defaultListId: typeof obj.defaultListId === 'string' ? obj.defaultListId.trim() : DEFAULT_SETTINGS.defaultListId,
    tabs,
    tabActions: sanitizeTabActions(obj.tabActions),
    startupTab: sanitizeStartupTab(obj.startupTab, tabs),
    showNativeTags: readBool(obj, 'showNativeTags'),
    showNativeTaskEditor: readBool(obj, 'showNativeTaskEditor'),
    replaceStarredBoard: readBool(obj, 'replaceStarredBoard'),
    starredGrouping: isStarredGrouping(obj.starredGrouping) ? obj.starredGrouping : DEFAULT_SETTINGS.starredGrouping,
    showStarredTags: readBool(obj, 'showStarredTags'),
    showNativeColumnCounts: readBool(obj, 'showNativeColumnCounts'),
    showNativeListsToolbar: readBool(obj, 'showNativeListsToolbar'),
    showSidebarTagsSection: readBool(obj, 'showSidebarTagsSection'),
    showListBadge: readBool(obj, 'showListBadge'),
    showListBadgeIcon: readBool(obj, 'showListBadgeIcon'),
    persistHiddenTags: readBool(obj, 'persistHiddenTags'),
  };
}

export function sanitizeHiddenTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function areSettingsEqual(a: ExtensionSettings, b: ExtensionSettings): boolean {
  return (
    a.language === b.language &&
    a.defaultListId === b.defaultListId &&
    a.startupTab === b.startupTab &&
    a.tabs.length === b.tabs.length &&
    a.tabs.every(({ id, visible }, i) => b.tabs[i]?.id === id && b.tabs[i]?.visible === visible) &&
    TAB_IDS.every(id =>
      a.tabActions[id].showQuickDelete === b.tabActions[id].showQuickDelete &&
      a.tabActions[id].showColumnActions === b.tabActions[id].showColumnActions) &&
    a.showNativeTags === b.showNativeTags &&
    a.showNativeTaskEditor === b.showNativeTaskEditor &&
    a.replaceStarredBoard === b.replaceStarredBoard &&
    a.starredGrouping === b.starredGrouping &&
    a.showStarredTags === b.showStarredTags &&
    a.showNativeColumnCounts === b.showNativeColumnCounts &&
    a.showNativeListsToolbar === b.showNativeListsToolbar &&
    a.showSidebarTagsSection === b.showSidebarTagsSection &&
    a.showListBadge === b.showListBadge &&
    a.showListBadgeIcon === b.showListBadgeIcon &&
    a.persistHiddenTags === b.persistHiddenTags
  );
}
