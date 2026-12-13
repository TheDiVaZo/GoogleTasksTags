import { describe, expect, it, vi } from 'vitest';
import {
  detectLanguage,
  I18nManager,
  interpolate,
  LOCALE_CATALOGS,
  matchSupportedLocale,
  parseProperties,
  resolveLanguage,
  SUPPORTED_LOCALES,
} from '../i18n/i18n';

describe('propertiesParser', () => {
  it('parses key=value, key: value, comments, escapes, and line continuations', () => {
    const raw = [
      '\uFEFF# comment line',
      '! another comment',
      '',
      'column.list.count_title=Списки: {number}',
      'greeting : Hello\\nWorld\\t\\u0021',
      'multiline = First \\',
      '    Second',
      'escaped\\=key = val\\=ue',
    ].join('\r\n');

    const parsed = parseProperties(raw);
    expect(parsed['column.list.count_title']).toBe('Списки: {number}');
    expect(parsed['greeting']).toBe('Hello\nWorld\t!');
    expect(parsed['multiline']).toBe('First Second');
    expect(parsed['escaped=key']).toBe('val=ue');
  });

  it('interpolates named placeholders and preserves missing placeholders', () => {
    expect(interpolate('Lists: {number}', { number: 4 })).toBe('Lists: 4');
    expect(interpolate('{tag}: {count}', { tag: 'work', count: 0 })).toBe('work: 0');
    expect(interpolate('Keep {missing}', {})).toBe('Keep {missing}');
  });
});

describe('detectLanguage', () => {
  it('matches exact locales and BCP-47 / underscore subtags', () => {
    expect(matchSupportedLocale('en')).toBe('en');
    expect(matchSupportedLocale('en-US')).toBe('en');
    expect(matchSupportedLocale('en_GB')).toBe('en');
    expect(matchSupportedLocale('ru')).toBe('ru');
    expect(matchSupportedLocale('ru-RU')).toBe('ru');
    expect(matchSupportedLocale('ru_BY')).toBe('ru');
    expect(matchSupportedLocale('de-DE')).toBeNull();
    expect(matchSupportedLocale('')).toBeNull();
  });

  it('follows Google-style priority: ?hl= > page lang > chrome UI > navigator.languages > navigator.language > en', () => {
    expect(
      detectLanguage({
        includePageLocale: true,
        urlSearch: '?hl=ru',
        pageLang: 'en-US',
        uiLanguage: 'en',
        navigatorLanguages: ['en-US'],
        navigatorLanguage: 'en',
      }),
    ).toBe('ru');

    expect(
      detectLanguage({
        includePageLocale: true,
        urlSearch: '',
        pageLang: 'ru',
        uiLanguage: 'en-US',
        navigatorLanguages: ['en-US'],
        navigatorLanguage: 'en-US',
      }),
    ).toBe('ru');

    expect(
      detectLanguage({
        includePageLocale: false,
        urlSearch: '?hl=ru',
        pageLang: 'ru',
        uiLanguage: 'de-DE',
        navigatorLanguages: ['fr-FR', 'ru-RU', 'en-US'],
        navigatorLanguage: 'en-US',
      }),
    ).toBe('ru');

    expect(
      detectLanguage({
        includePageLocale: false,
        uiLanguage: 'ja-JP',
        navigatorLanguages: ['de-DE', 'fr-FR'],
        navigatorLanguage: 'es-ES',
      }),
    ).toBe('en');
  });

  it('resolves explicit language settings directly and delegates auto to detectLanguage', () => {
    expect(resolveLanguage('ru', { uiLanguage: 'en-US', includePageLocale: false })).toBe('ru');
    expect(resolveLanguage('en', { uiLanguage: 'ru-RU', includePageLocale: false })).toBe('en');
    expect(resolveLanguage('auto', { uiLanguage: 'ru-RU', includePageLocale: false })).toBe('ru');
    expect(resolveLanguage('auto', { uiLanguage: 'fr-FR', navigatorLanguages: [], navigatorLanguage: 'fr', includePageLocale: false })).toBe('en');
  });
});

describe('I18nManager & locale catalogs', () => {
  it('has identical key sets and matching placeholders across all supported .properties catalogs', () => {
    const enKeys = Object.keys(LOCALE_CATALOGS.en).sort();
    expect(enKeys.length).toBeGreaterThan(50);

    const extractPlaceholders = (text: string): string[] =>
      Array.from(text.matchAll(/\{([a-zA-Z0-9_.-]+)\}/g), (m) => m[1] ?? '').sort();

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = LOCALE_CATALOGS[locale];
      const localeKeys = Object.keys(catalog).sort();
      expect(localeKeys).toEqual(enKeys);

      for (const key of enKeys) {
        expect(extractPlaceholders(catalog[key] ?? '')).toEqual(
          extractPlaceholders(LOCALE_CATALOGS.en[key] ?? ''),
        );
      }
    }
  });

  it('translates, interpolates, falls back to English, and notifies subscribers on locale switch', () => {
    const manager = new I18nManager(LOCALE_CATALOGS, 'en');
    const listener = vi.fn();
    manager.subscribe(listener);

    expect(manager.t('column.list.count_title', { number: 3 })).toBe('Lists: 3');
    expect(manager.getIntlLocale()).toBe('en-US');

    const changed = manager.setLanguageSetting('ru');
    expect(changed).toBe(true);
    expect(listener).toHaveBeenCalledWith('ru');
    expect(manager.t('column.list.count_title', { number: 3 })).toBe('Списки: 3');
    expect(manager.getIntlLocale()).toBe('ru-RU');

    // Setting same resolved locale does not re-notify
    expect(manager.setLanguageSetting('ru')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    // Missing key returns the key itself
    expect(manager.t('nonexistent.key')).toBe('nonexistent.key');
  });
});
