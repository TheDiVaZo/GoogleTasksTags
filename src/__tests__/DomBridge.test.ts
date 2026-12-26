import { describe, expect, it } from 'vitest';
import {
  collectCandidateDomIds,
  isDateTimeDialogButtonLabel,
  matchesTaskInDomIdSet,
} from '../integration/DomBridge';

describe('collectCandidateDomIds', () => {
  it('decodes unpadded Base64 Google Tasks API IDs to raw 16-char DOM IDs', () => {
    const rawDomId = '9HyvYbg2ERT11BB5';
    const apiBase64Id = btoa(rawDomId).replace(/=+$/g, '');

    const candidates = collectCandidateDomIds(apiBase64Id);

    expect(candidates).toContain(apiBase64Id);
    expect(candidates).toContain(rawDomId);
  });

  it('extracts raw DOM task ID from webViewLink even when API ID is opaque', () => {
    const candidates = collectCandidateDomIds(
      'opaque-api-id',
      'https://tasks.google.com/task/DsrmsTP3CcbT7v8H?hl=ru',
    );

    expect(candidates).toContain('opaque-api-id');
    expect(candidates).toContain('DsrmsTP3CcbT7v8H');
  });

  it('matches starred DOM IDs via both Base64-encoded API ID and webViewLink', () => {
    const rawDomId1 = '9HyvYbg2ERT11BB5';
    const apiBase64Id1 = btoa(rawDomId1).replace(/=+$/g, '');
    const starredDomIds = new Set([rawDomId1, 'DsrmsTP3CcbT7v8H']);

    expect(matchesTaskInDomIdSet(apiBase64Id1, undefined, starredDomIds)).toBe(true);
    expect(
      matchesTaskInDomIdSet(
        'opaque-api-id',
        'https://tasks.google.com/task/DsrmsTP3CcbT7v8H',
        starredDomIds,
      ),
    ).toBe(true);
    expect(matchesTaskInDomIdSet('other-id', undefined, starredDomIds)).toBe(false);
  });
});

describe('isDateTimeDialogButtonLabel', () => {
  it('matches Russian and English scheduled date chips and Date & Time buttons', () => {
    expect(
      isDateTimeDialogButtonLabel('Запланировано на пятница, 25 декабря 2026 г.', 'пт, 25 дек.'),
    ).toBe(true);
    expect(isDateTimeDialogButtonLabel('Запланировано на 6 дней назад', '6 дн. назад')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Дата и время', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Задать дату и время', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Date and time', '')).toBe(true);
    expect(isDateTimeDialogButtonLabel('Scheduled for Today', 'Today')).toBe(true);
  });

  it('rejects quick preset buttons, clear-date buttons, and non-date task actions', () => {
    expect(isDateTimeDialogButtonLabel('', 'Сегодня')).toBe(false);
    expect(isDateTimeDialogButtonLabel('', 'Завтра')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Today', 'Today')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Удалить дату и время', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Clear date', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Добавить в помеченные', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Параметры задачи', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Добавить срок', '')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Срок выполнения', 'Сегодня')).toBe(false);
    expect(isDateTimeDialogButtonLabel('Change deadline date', 'Tomorrow')).toBe(false);
  });
});
