import { describe, expect, it } from 'vitest';
import { TagParser } from '../domain/TagParser';

describe('TagParser', () => {
  it('parses tags with hyphens and underscores and strips directive line', () => {
    const notes = [
      'Необходимо реализовать систему авторизации пользователей',
      'и написать интеграционные тесты.',
      '',
      ':tags:priority-one,type-main_work',
    ].join('\n');

    const result = TagParser.parse(notes);
    expect(result.tags).toEqual(['priority-one', 'type-main_work']);
    expect(result.displayNotes).toBe(
      'Необходимо реализовать систему авторизации пользователей\nи написать интеграционные тесты.',
    );
  });

  it('ignores duplicate tags within the same task preserving order', () => {
    const result = TagParser.parse(':tags:work,priority-one,work,education,priority-one');
    expect(result.tags).toEqual(['work', 'priority-one', 'education']);
    expect(result.displayNotes).toBe('');
  });

  it('supports spaces around commas, empty segments, and Cyrillic tag names', () => {
    const result = TagParser.parse('Описание\n:tags: работа-1, срочно_2 , , дом,');
    expect(result.tags).toEqual(['работа-1', 'срочно_2', 'дом']);
    expect(result.displayNotes).toBe('Описание');
  });

  it('handles multiple :tags: lines in the same description', () => {
    const result = TagParser.parse(':tags:a,b\nТекст задачи\n:tags:b,c');
    expect(result.tags).toEqual(['a', 'b', 'c']);
    expect(result.displayNotes).toBe('Текст задачи');
  });

  it('returns empty tags and preserves notes when no marker is present', () => {
    const result = TagParser.parse('Обычное описание задачи');
    expect(result.tags).toEqual([]);
    expect(result.displayNotes).toBe('Обычное описание задачи');
  });

  it('handles undefined or empty notes safely', () => {
    expect(TagParser.parse(undefined)).toEqual({ tags: [], displayNotes: '' });
    expect(TagParser.parse('')).toEqual({ tags: [], displayNotes: '' });
  });
});
