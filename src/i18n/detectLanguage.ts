export const SUPPORTED_LOCALES = ['en', 'ru'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LanguageSetting = 'auto' | SupportedLocale;

export const DEFAULT_LOCALE: SupportedLocale = 'en';

const SUPPORTED_LOCALE_SET = new Set<string>(SUPPORTED_LOCALES);

export interface DetectLanguageOptions {
  /**
   * Whether to inspect the host web page's `?hl=` query parameter and `<html lang="...">`.
   * Should be `true` on Google Tasks pages and `false` inside the extension popup / service worker.
   */
  includePageLocale?: boolean;
  urlSearch?: string | null;
  pageLang?: string | null;
  uiLanguage?: string | null;
  navigatorLanguages?: readonly string[] | null;
  navigatorLanguage?: string | null;
}

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && SUPPORTED_LOCALE_SET.has(value);
}

export function isLanguageSetting(value: unknown): value is LanguageSetting {
  return value === 'auto' || isSupportedLocale(value);
}

/**
 * Normalizes a BCP-47 / Google locale tag (e.g. `ru-RU`, `ru_RU`, `en-GB`) and maps it
 * to a supported extension locale, or `null` if no match exists.
 */
export function matchSupportedLocale(rawTag: string | null | undefined): SupportedLocale | null {
  if (!rawTag) {
    return null;
  }
  const normalized = rawTag.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) {
    return null;
  }
  if (SUPPORTED_LOCALE_SET.has(normalized)) {
    return normalized as SupportedLocale;
  }
  const primary = normalized.split('-')[0];
  if (primary && SUPPORTED_LOCALE_SET.has(primary)) {
    return primary as SupportedLocale;
  }
  return null;
}

function readHlParam(search: string | null | undefined): string | null {
  if (!search) {
    return null;
  }
  try {
    const params = new URLSearchParams(search);
    return params.get('hl');
  } catch {
    return null;
  }
}

function defaultIncludePageLocale(): boolean {
  if (typeof window === 'undefined' || !window.location) {
    return false;
  }
  return window.location.protocol === 'https:' || window.location.protocol === 'http:';
}

/**
 * Automatically selects the best supported language using a Google-style locale negotiation order:
 * 1. URL `?hl=` override (on Google web pages)
 * 2. Host page `<html lang="...">` (Google Account language on tasks.google.com)
 * 3. Browser extension UI language (`chrome.i18n.getUILanguage()`)
 * 4. Ordered browser preferred languages (`navigator.languages` / Accept-Language)
 * 5. Primary browser language (`navigator.language`)
 * 6. Default fallback: English (`en`)
 */
export function detectLanguage(options: DetectLanguageOptions = {}): SupportedLocale {
  const includePageLocale = options.includePageLocale ?? defaultIncludePageLocale();
  const candidates: Array<string | null | undefined> = [];

  if (includePageLocale) {
    const search =
      options.urlSearch !== undefined
        ? options.urlSearch
        : typeof window !== 'undefined'
          ? window.location?.search
          : null;
    candidates.push(readHlParam(search));

    const pageLang =
      options.pageLang !== undefined
        ? options.pageLang
        : typeof document !== 'undefined'
          ? document.documentElement?.lang
          : null;
    candidates.push(pageLang);
  }

  const uiLanguage =
    options.uiLanguage !== undefined
      ? options.uiLanguage
      : typeof chrome !== 'undefined' && typeof chrome.i18n?.getUILanguage === 'function'
        ? chrome.i18n.getUILanguage()
        : null;
  candidates.push(uiLanguage);

  const navLanguages =
    options.navigatorLanguages !== undefined
      ? options.navigatorLanguages
      : typeof navigator !== 'undefined'
        ? navigator.languages
        : null;
  if (navLanguages) {
    for (const lang of navLanguages) {
      candidates.push(lang);
    }
  }

  const navLanguage =
    options.navigatorLanguage !== undefined
      ? options.navigatorLanguage
      : typeof navigator !== 'undefined'
        ? navigator.language
        : null;
  candidates.push(navLanguage);

  for (const candidate of candidates) {
    const matched = matchSupportedLocale(candidate);
    if (matched) {
      return matched;
    }
  }

  return DEFAULT_LOCALE;
}

export function resolveLanguage(
  setting: LanguageSetting,
  options?: DetectLanguageOptions,
): SupportedLocale {
  if (setting !== 'auto') {
    return setting;
  }
  return detectLanguage(options);
}
