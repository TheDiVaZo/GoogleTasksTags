import type { FilterExpression, FilterField, FilterGroup } from './BoardView';
import type { TaskCreationDefaults } from './TaskEditorDraft';

export type BoardGrouping = 'single' | 'lists' | 'tags';

/** Only the editable group belongs to the rule editor and extension storage.
 * Required conditions and the live search are rebuilt for each evaluation. */
function defineBoard(
  grouping: BoardGrouping, required: FilterExpression[] = [], creationDefaults: TaskCreationDefaults = {},
) {
  return {
    grouping,
    creationDefaults,
    systemFilters(query: string): FilterGroup {
      const children = [...required];
      if (query.trim()) children.push({ field: 'search', operator: 'contains', value: query });
      return { operator: 'and', children };
    },
    allowsField(field: FilterField): boolean {
      // The search box owns search. A fixed field such as Starred cannot vary within its board.
      return field !== 'search' && !required.some(rule => 'field' in rule && rule.field === field);
    },
  };
}

export const BOARDS = {
  native: defineBoard('lists'),
  search: defineBoard('single'),
  lists: defineBoard('lists'),
  tags: defineBoard('tags'),
  starred: defineBoard('single', [{ field: 'starred', operator: 'yes' }], { starred: true }),
};

export type BoardId = keyof typeof BOARDS;
