import {
  DEFAULT_LOCALE,
  detectLanguage,
  type DetectLanguageOptions,
  type LanguageSetting,
  resolveLanguage,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './detectLanguage';
import enRaw from './locales/en.properties';
import ruRaw from './locales/ru.properties';
import { interpolate, parseProperties, type TranslationParams } from './propertiesParser';

export {
  DEFAULT_LOCALE,
  detectLanguage,
  type DetectLanguageOptions,
  isLanguageSetting,
  isSupportedLocale,
  type LanguageSetting,
  matchSupportedLocale,
  resolveLanguage,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './detectLanguage';
export { interpolate, parseProperties, type TranslationParams } from './propertiesParser';

const RAW_CATALOGS: Record<SupportedLocale, string> = {
  en: enRaw,
  ru: ruRaw,
};

const INTL_LOCALES: Record<SupportedLocale, string> = {
  en: 'en-US',
  ru: 'ru-RU',
};

export const LOCALE_CATALOGS: Readonly<Record<SupportedLocale, Readonly<Record<string, string>>>> = {
  en: Object.freeze(parseProperties(RAW_CATALOGS.en)),
  ru: Object.freeze(parseProperties(RAW_CATALOGS.ru)),
};

type LocaleChangeListener = (locale: SupportedLocale) => void;

/**
 * Unified i18n manager shared across content script, popup, and background service worker.
 * Loads `.properties` locale catalogs with English (`en`) as fallback and supports reactive
 * language switching without reloading the page.
 */
export class I18nManager {
  private languageSetting: LanguageSetting = 'auto';
  private activeLocale: SupportedLocale;
  private readonly listeners = new Set<LocaleChangeListener>();

  constructor(
    private readonly catalogs: Readonly<Record<SupportedLocale, Readonly<Record<string, string>>>> = LOCALE_CATALOGS,
    initialSetting: LanguageSetting = 'auto',
    detectOptions?: DetectLanguageOptions,
  ) {
    this.languageSetting = initialSetting;
    this.activeLocale = resolveLanguage(initialSetting, detectOptions);
  }

  getLanguageSetting(): LanguageSetting {
    return this.languageSetting;
  }

  getLocale(): SupportedLocale {
    return this.activeLocale;
  }

  getIntlLocale(): string {
    return INTL_LOCALES[this.activeLocale] ?? INTL_LOCALES[DEFAULT_LOCALE];
  }

  /**
   * Updates the active language setting (`'auto'` or explicit locale) and notifies subscribers
   * if the resolved locale changed. Returns `true` when the resolved locale changed.
   */
  setLanguageSetting(setting: LanguageSetting, detectOptions?: DetectLanguageOptions): boolean {
    const nextLocale = resolveLanguage(setting, detectOptions);
    this.languageSetting = setting;
    if (nextLocale === this.activeLocale) {
      return false;
    }
    this.activeLocale = nextLocale;
    for (const listener of this.listeners) {
      listener(this.activeLocale);
    }
    return true;
  }

  subscribe(listener: LocaleChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Translates a message key using the active locale, falling back to English (`en`)
   * and finally to the raw key if missing.
   */
  t(key: string, params?: TranslationParams): string {
    const activeCatalog = this.catalogs[this.activeLocale];
    const fallbackCatalog = this.catalogs[DEFAULT_LOCALE];
    const template = activeCatalog?.[key] ?? fallbackCatalog?.[key] ?? key;
    return interpolate(template, params);
  }

  /**
   * Declaratively applies translations to DOM elements annotated with:
   * - `data-i18n` (textContent)
   * - `data-i18n-title` (title attribute)
   * - `data-i18n-aria-label` (aria-label attribute)
   * - `data-i18n-placeholder` (placeholder attribute)
   */
  applyToDocument(root: ParentNode = document): void {
    root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (key) {
        el.textContent = this.t(key);
      }
    });
    root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
      const key = el.dataset.i18nTitle;
      if (key) {
        el.title = this.t(key);
      }
    });
    root.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach((el) => {
      const key = el.dataset.i18nAriaLabel;
      if (key) {
        el.setAttribute('aria-label', this.t(key));
      }
    });
    root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (key) {
        el.placeholder = this.t(key);
      }
    });
  }
}

export const i18n = new I18nManager();

export function t(key: string, params?: TranslationParams): string {
  return i18n.t(key, params);
}

export function getAutoDetectedLocaleLabel(detectOptions?: DetectLanguageOptions): string {
  const detected = detectLanguage(detectOptions);
  return i18n.t(`popup.language.name.${detected}`);
}

export function getSupportedLocales(): readonly SupportedLocale[] {
  return SUPPORTED_LOCALES;
}
