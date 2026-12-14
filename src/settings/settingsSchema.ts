import { isLanguageSetting, type LanguageSetting } from '../i18n/detectLanguage';

export type TagsSortOrder = 'asc' | 'desc' | 'count_desc';
export type { LanguageSetting };

export interface ExtensionSettings {
  // General
  language: LanguageSetting;

  // Native "Все задачи" & sidebar integrations
  showNativeTags: boolean;
  showNativeColumnCounts: boolean;
  showNativeListsToolbar: boolean;
  showSidebarTagsSection: boolean;

  // Custom tabs
  showSearchTab: boolean;
  showListsTab: boolean;
  showTagsTab: boolean;
  tagsSortOrder: TagsSortOrder;
  showListBadge: boolean;
  showListBadgeIcon: boolean;
  persistHiddenTags: boolean;
}

export const SETTINGS_STORAGE_KEY = 'gtt_settings_v1';
export const HIDDEN_TAGS_STORAGE_KEY = 'gtt_hidden_tags_v1';

export const DEFAULT_SETTINGS: Readonly<ExtensionSettings> = Object.freeze({
  language: 'auto',
  showNativeTags: true,
  showNativeColumnCounts: true,
  showNativeListsToolbar: true,
  showSidebarTagsSection: true,
  showSearchTab: true,
  showListsTab: true,
  showTagsTab: true,
  tagsSortOrder: 'asc',
  showListBadge: true,
  showListBadgeIcon: true,
  persistHiddenTags: false,
});

const VALID_SORT_ORDERS = new Set<TagsSortOrder>(['asc', 'desc', 'count_desc']);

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
  const rawSort = obj.tagsSortOrder;
  const tagsSortOrder: TagsSortOrder =
    typeof rawSort === 'string' && VALID_SORT_ORDERS.has(rawSort as TagsSortOrder)
      ? (rawSort as TagsSortOrder)
      : DEFAULT_SETTINGS.tagsSortOrder;

  return {
    language,
    showNativeTags: readBool(obj, 'showNativeTags'),
    showNativeColumnCounts: readBool(obj, 'showNativeColumnCounts'),
    showNativeListsToolbar: readBool(obj, 'showNativeListsToolbar'),
    showSidebarTagsSection: readBool(obj, 'showSidebarTagsSection'),
    showSearchTab: readBool(obj, 'showSearchTab'),
    showListsTab: readBool(obj, 'showListsTab'),
    showTagsTab: readBool(obj, 'showTagsTab'),
    tagsSortOrder,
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
    a.showNativeTags === b.showNativeTags &&
    a.showNativeColumnCounts === b.showNativeColumnCounts &&
    a.showNativeListsToolbar === b.showNativeListsToolbar &&
    a.showSidebarTagsSection === b.showSidebarTagsSection &&
    a.showSearchTab === b.showSearchTab &&
    a.showListsTab === b.showListsTab &&
    a.showTagsTab === b.showTagsTab &&
    a.tagsSortOrder === b.tagsSortOrder &&
    a.showListBadge === b.showListBadge &&
    a.showListBadgeIcon === b.showListBadgeIcon &&
    a.persistHiddenTags === b.persistHiddenTags
  );
}
