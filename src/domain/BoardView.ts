import { extractYmdFromDue, toLocalYmd } from '../shared/dateUtils';
import type { SearchMatchResult, TaskTreeNode } from '../shared/types';
import { BOARDS, type BoardId } from './BoardDefinitions';
import { TaskSearchService } from './TaskSearchService';

export const SORT_FIELDS = [
  'title', 'due', 'updated', 'completed', 'list', 'tagCount', 'subtaskCount', 'starred',
] as const;

const TEXT_OPERATORS = ['contains', 'equals', 'startsWith', 'endsWith', 'empty'] as const;
const DATE_OPERATORS = ['before', 'after', 'between', 'on'] as const;
const COUNT_OPERATORS = ['equals', 'gt', 'lt'] as const;

export const FILTER_OPERATORS = {
  title: TEXT_OPERATORS,
  notes: TEXT_OPERATORS,
  tags: ['any', 'all', 'empty'],
  list: ['any'],
  due: ['today', 'tomorrow', 'yesterday', 'overdue', 'thisWeek', 'nextWeek', ...DATE_OPERATORS, 'empty'],
  status: ['needsAction', 'completed'],
  starred: ['yes', 'no'],
  subtasks: ['any', 'empty', 'allCompleted', 'unfinished'],
  tagCount: COUNT_OPERATORS,
  subtaskCount: COUNT_OPERATORS,
  updated: DATE_OPERATORS,
  completed: DATE_OPERATORS,
  search: ['contains'],
} as const;

export type SortField = (typeof SORT_FIELDS)[number];
export type FilterField = keyof typeof FILTER_OPERATORS;
export type FilterOperator = (typeof FILTER_OPERATORS)[FilterField][number];

export interface SortRule {
  field: SortField;
  direction: 'asc' | 'desc';
}

export interface FilterCondition {
  field: FilterField;
  operator: FilterOperator;
  value?: string | string[] | number;
  negated?: boolean;
}

export interface FilterGroup {
  operator: 'and' | 'or';
  children: FilterExpression[];
  negated?: boolean;
}

export type FilterExpression = FilterGroup | FilterCondition;

export interface BoardSettings {
  filters: FilterGroup;
  sorting: SortRule[];
  hideEmpty: boolean;
}

export function defaultBoardSettings(): BoardSettings {
  return { filters: { operator: 'and', children: [] }, sorting: [], hideEmpty: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseCondition(raw: unknown): FilterCondition | null {
  if (!isRecord(raw)) return null;
  const { field, operator, value, negated } = raw;
  if (negated !== undefined && typeof negated !== 'boolean') return null;
  if (typeof field !== 'string' || !Object.hasOwn(FILTER_OPERATORS, field)) return null;
  const operators: readonly string[] = FILTER_OPERATORS[field as FilterField];
  if (typeof operator !== 'string' || !operators.includes(operator)) return null;
  const result: FilterCondition = { field: field as FilterField, operator: operator as FilterOperator };
  if (negated) result.negated = true;
  if (operator === 'empty') return result;
  if (field === 'title' || field === 'notes' || field === 'search') {
    if (typeof value !== 'string' || !value.trim()) return null;
    result.value = value;
  } else if (field === 'tags' || field === 'list') {
    if (!Array.isArray(value) || !value.length ||
        !value.every(entry => typeof entry === 'string' && entry.trim())) return null;
    result.value = [...value];
  } else if (field === 'tagCount' || field === 'subtaskCount') {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
    result.value = value;
  } else if (operator === 'between') {
    if (!Array.isArray(value) || value.length !== 2 ||
        !isDay(value[0]) || !isDay(value[1]) || value[0] > value[1]) return null;
    result.value = [...value];
  } else if (operator === 'before' || operator === 'after' || operator === 'on') {
    if (!isDay(value)) return null;
    result.value = value;
  }
  return result;
}

export function isValidCondition(raw: unknown): raw is FilterCondition {
  const condition = parseCondition(raw);
  return !!condition && isRecord(raw) && (condition.value !== undefined || raw.value === undefined);
}

// Reject a malformed tree as a whole. Dropping a clause under NOT/OR changes its meaning.
function parseGroup(raw: unknown, board: BoardId, depth = 0): FilterGroup | null {
  if (!isRecord(raw) || depth > 512) return null;
  const { operator, children, negated } = raw;
  if (operator !== 'and' && operator !== 'or') return null;
  if (negated !== undefined && typeof negated !== 'boolean') return null;
  if (!Array.isArray(children) || (depth > 0 && !children.length)) return null;
  const result: FilterGroup = { operator, children: [] };
  if (negated) result.negated = true;

  for (const child of children) {
    if (isRecord(child) && 'children' in child) {
      const group = parseGroup(child, board, depth + 1);
      if (!group) return null;
      result.children.push(group);
      continue;
    }
    const condition = parseCondition(child);
    if (!condition || !BOARDS[board].allowsField(condition.field)) return null;
    result.children.push(condition);
  }
  return result;
}

export function parseBoardSettings(raw: unknown, board: BoardId = 'native'): BoardSettings {
  const result = defaultBoardSettings();
  if (!isRecord(raw)) return result;
  result.filters = parseGroup(raw.filters, board) ?? result.filters;
  if (typeof raw.hideEmpty === 'boolean') result.hideEmpty = raw.hideEmpty;
  if (Array.isArray(raw.sorting)) {
    for (const rule of raw.sorting) {
      if (!isRecord(rule)) continue;
      const { field, direction } = rule;
      if (!SORT_FIELDS.includes(field as SortField) || (direction !== 'asc' && direction !== 'desc')) continue;
      if (BOARDS[board].allowsField(field as SortField) && !result.sorting.some(item => item.field === field)) {
        result.sorting.push({ field: field as SortField, direction });
      }
    }
  }
  return result;
}

export function countFilters(expr: FilterExpression): number {
  if ('field' in expr) return 1;
  return expr.children.reduce((total, child) => total + countFilters(child), 0);
}

export function usesTaskDates(settings: BoardSettings): boolean {
  const isDate = (field: string) => field === 'due' || field === 'updated' || field === 'completed';
  const usesDate = (expr: FilterExpression): boolean =>
    'field' in expr ? isDate(expr.field) : expr.children.some(usesDate);
  return settings.sorting.some(rule => isDate(rule.field)) || usesDate(settings.filters);
}

// A positive completion date or completed status opts into completed cards.
// NOT (status = active) and nested negations count as explicit requests too.
export function includesCompleted(expr: FilterExpression, inverted = false): boolean {
  const negated = inverted !== !!expr.negated;
  if ('children' in expr) return expr.children.some(child => includesCompleted(child, negated));
  if (expr.field === 'status') return (expr.operator === 'completed') !== negated;
  return expr.field === 'completed' && !negated;
}

function localDay(timestamp?: string): string | null {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? toLocalYmd(date) : null;
}

function calendar(now: Date) {
  const day = (offset: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    return toLocalYmd(date);
  };
  const monday = -((now.getDay() + 6) % 7);
  return {
    today: day(0), tomorrow: day(1), yesterday: day(-1),
    monday: day(monday), nextMonday: day(monday + 7), followingMonday: day(monday + 14),
  };
}

const searchService = new TaskSearchService();
type Predicate = (result: SearchMatchResult) => boolean;

function compileCondition(
  { field, operator, value }: FilterCondition,
  days: ReturnType<typeof calendar>,
): Predicate {
  switch (field) {
    case 'search': {
      const search = searchService.compile(String(value ?? ''));
      return result => {
        const match = search(result.node);
        if (match?.matchedInSubtask) result.matchedInSubtask = true;
        return !!match;
      };
    }
    case 'title':
    case 'notes': {
      const needle = String(value ?? '').trim().toLowerCase();
      return ({ node: { task } }) => {
        const text = (field === 'title' ? task.title : task.displayNotes).trim().toLowerCase();
        switch (operator) {
          case 'empty': return !text;
          case 'contains': return text.includes(needle);
          case 'equals': return text === needle;
          case 'startsWith': return text.startsWith(needle);
          case 'endsWith': return text.endsWith(needle);
          default: return false;
        }
      };
    }
    case 'tags':
    case 'list': {
      const selected = Array.isArray(value) ? value : [];
      if (field === 'list') return ({ node }) => selected.includes(node.task.listId);
      if (operator === 'empty') return ({ node }) => node.task.tags.length === 0;
      return operator === 'all'
        ? ({ node }) => selected.every(tag => node.task.tags.includes(tag))
        : ({ node }) => selected.some(tag => node.task.tags.includes(tag));
    }
    case 'status': return ({ node }) => node.task.status === operator;
    case 'starred': return ({ node }) => node.task.starred === (operator === 'yes');
    case 'subtasks':
      return ({ node: { subtasks } }) => {
        if (operator === 'empty') return !subtasks.length;
        if (operator === 'any') return subtasks.length > 0;
        if (operator === 'unfinished') return subtasks.some(task => task.status === 'needsAction');
        return subtasks.length > 0 && subtasks.every(task => task.status === 'completed');
      };
    case 'tagCount':
    case 'subtaskCount':
      return ({ node }) => {
        const count = field === 'tagCount' ? node.task.tags.length : node.subtasks.length;
        if (operator === 'gt') return count > Number(value);
        if (operator === 'lt') return count < Number(value);
        return count === value;
      };
    case 'due':
    case 'completed':
    case 'updated':
      return ({ node: { task } }) => {
        const date = field === 'due' ? extractYmdFromDue(task.due) : localDay(task[field]);
        if (operator === 'empty') return !date;
        if (!date) return false;
        switch (operator) {
          case 'today':
          case 'tomorrow':
          case 'yesterday': return date === days[operator];
          case 'overdue': return task.status !== 'completed' && date < days.today;
          case 'thisWeek': return date >= days.monday && date < days.nextMonday;
          case 'nextWeek': return date >= days.nextMonday && date < days.followingMonday;
          case 'on': return date === value;
          case 'before': return date < String(value);
          case 'after': return date > String(value);
          case 'between': return Array.isArray(value) && date >= value[0]! && date <= value[1]!;
          default: return false;
        }
      };
  }
}

function compileFilter(expr: FilterExpression, days: ReturnType<typeof calendar>): Predicate {
  let test: Predicate;
  if ('field' in expr) {
    test = compileCondition(expr, days);
  } else {
    const predicates = expr.children.map(child => compileFilter(child, days));
    test = expr.operator === 'and'
      ? result => predicates.every(check => check(result))
      : result => predicates.some(check => check(result));
  }
  return expr.negated ? result => !test(result) : test;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

function sortValue({ task, subtasks }: TaskTreeNode, field: SortField): string | number | null {
  switch (field) {
    case 'title': return task.title.trim() || null;
    case 'list': return task.listTitle.trim() || null;
    case 'due': return extractYmdFromDue(task.due);
    case 'updated':
    case 'completed': {
      const time = Date.parse(task[field] ?? '');
      return Number.isFinite(time) ? time : null;
    }
    case 'starred': return Number(task.starred);
    case 'subtaskCount': return subtasks.length;
    case 'tagCount': return task.tags.length;
  }
}

export function compileBoardView(settings: BoardSettings, systemFilters: FilterGroup, now = new Date()) {
  // Preserve the two roots, including any nested OR/NOT in the user's draft.
  const children: FilterExpression[] = [systemFilters];
  if (settings.filters.children.length) children.push(settings.filters);
  if (!includesCompleted(settings.filters) && !includesCompleted(systemFilters)) {
    children.push({ field: 'status', operator: 'needsAction' });
  }
  const test = compileFilter({ operator: 'and', children }, calendar(now));

  function match(node: TaskTreeNode): SearchMatchResult | null {
    const result = { node, matchedInSubtask: false };
    return test(result) ? result : null;
  }

  // Resolve ties with the next rule. Return zero to keep the original Google order.
  function compare(a: TaskTreeNode, b: TaskTreeNode): number {
    for (const { field, direction } of settings.sorting) {
      const left = sortValue(a, field);
      const right = sortValue(b, field);
      if (left === right) continue;
      if (left === null) return 1;
      if (right === null) return -1;
      const diff = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : collator.compare(String(left), String(right));
      if (diff) return direction === 'asc' ? diff : -diff;
    }
    return 0;
  }

  return { match, matches: (node: TaskTreeNode) => match(node) !== null, compare };
}

export function applyBoardView(
  nodes: readonly TaskTreeNode[],
  settings: BoardSettings,
  systemFilters: FilterGroup,
  now = new Date(),
): SearchMatchResult[] {
  const view = compileBoardView(settings, systemFilters, now);
  const results: SearchMatchResult[] = [];
  for (const node of nodes) {
    const result = view.match(node);
    if (result) results.push(result);
  }
  if (settings.sorting.length) results.sort((a, b) => view.compare(a.node, b.node));
  return results;
}
