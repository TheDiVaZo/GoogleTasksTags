import { describe, expect, it } from 'vitest';
import { TagParser } from '../domain/TagParser';

describe('TagParser', () => {
  it('changes exact case-sensitive tags across directives while preserving normal text and CRLF', () => {
    const notes = 'Универ\r\n\r\n:tags: Универ,универ,Универ_2026\r\nТекст :tags:Универ,дом';
    expect(TagParser.replaceTag(notes, 'Универ', 'Учёба')).toBe(
      'Универ\r\n\r\n:tags: Учёба,универ,Универ_2026\r\nТекст :tags:дом',
    );
    expect(TagParser.replaceTag(notes, 'уни', 'новый')).toBe(notes);
    expect(TagParser.replaceTag(notes, 'Универ', 'bad,tag')).toBe(notes);
    expect(TagParser.replaceTag(':tags:a,b\n\ntext\n:tags:a,b,c', 'a', 'b')).toBe(
      ':tags:b\n\ntext\n:tags:c',
    );
  });

  it('drops only emptied directives, keeping unrelated blank lines and malformed tokens', () => {
    const notes = 'a\n\n\n\nb\n:tags:one\ntext :tags:two,one,bad tag\n:tags:one';
    expect(TagParser.replaceTag(notes, 'one', null)).toBe('a\n\n\n\nb\ntext :tags:two,bad tag');
  });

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

  it('validates tag syntax correctly', () => {
    expect(TagParser.isValidTag('priority-one')).toBe(true);
    expect(TagParser.isValidTag('работа_2')).toBe(true);
    expect(TagParser.isValidTag('')).toBe(false);
    expect(TagParser.isValidTag('two words')).toBe(false);
    expect(TagParser.isValidTag('bad,tag')).toBe(false);
  });

  it('adds tags to empty notes, plain notes, and existing :tags: directives without duplicating', () => {
    expect(TagParser.addTag('', 'urgent')).toBe(':tags:urgent');
    expect(TagParser.addTag('Купить молоко', 'home')).toBe('Купить молоко\n:tags:home');
    expect(TagParser.addTag('Описание\n:tags:work,urgent', 'home')).toBe(
      'Описание\n:tags:work,urgent,home',
    );
    expect(TagParser.addTag('Описание\n:tags:work,urgent', 'work')).toBe(
      'Описание\n:tags:work,urgent',
    );
    expect(TagParser.addTag('Описание', 'invalid tag')).toBe('Описание');
  });

  it('removes tags cleanly and drops empty :tags: lines while preserving notes', () => {
    expect(TagParser.removeTag(':tags:work', 'work')).toBe('');
    expect(TagParser.removeTag('Купить молоко\n\n:tags:work', 'work')).toBe('Купить молоко');
    expect(TagParser.removeTag(':tags:work\n\nКупить молоко', 'work')).toBe('Купить молоко');
    expect(TagParser.removeTag('Описание\n:tags:work,home,urgent', 'home')).toBe(
      'Описание\n:tags:work,urgent',
    );
    expect(TagParser.removeTag('Описание :tags:work,home', 'work')).toBe('Описание :tags:home');
    expect(TagParser.removeTag('Описание :tags:work', 'work')).toBe('Описание');
    expect(TagParser.removeTag(':tags:a,b\nТекст\n:tags:a', 'a')).toBe(':tags:b\nТекст');
    expect(TagParser.removeTag(':tags:work', 'missing')).toBe(':tags:work');
  });
});
