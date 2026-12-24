import { TagParser } from '../domain/TagParser';

export const TAG_ORDER_KEY = 'gtt_tag_order_v1';

const alphabet = new Intl.Collator(undefined, { sensitivity: 'base' });

/** An absent or empty preference means alphabetical order. Names are case-sensitive. */
export function parseTagOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags = new Set<string>();
  for (const name of raw) {
    if (typeof name === 'string' && TagParser.isValidTag(name)) tags.add(name.trim());
  }
  return [...tags];
}

/** Project the shared order onto the names actually present in this view. */
export function orderedTags(names: Iterable<string>, order: readonly string[]): string[] {
  const remaining = new Set(names);
  const sorted: string[] = [];
  for (const name of order) {
    if (remaining.delete(name)) sorted.push(name);
  }
  return sorted.concat([...remaining].sort((a, b) => alphabet.compare(a, b) || a.localeCompare(b)));
}

/** Move to the target's previous index, including when a view shows only part of the catalog. */
export function moveTag(
  order: readonly string[], from: string, to: string, names: Iterable<string>,
): string[] {
  const next = orderedTags([...order, ...names], order);
  const source = next.indexOf(from);
  const target = next.indexOf(to);
  if (source < 0 || target < 0 || source === target) return [...order];
  next.splice(source, 1);
  next.splice(target, 0, from);
  return next;
}

/** A rename keeps its slot. A merge keeps the destination's slot. */
export function changeTagOrder(
  order: readonly string[], from: string, to: string | null, merged: boolean,
): string[] {
  if (!order.length || from === to) return [...order];
  if (to && !merged && order.includes(from)) {
    return order.filter(name => name !== to).map(name => name === from ? to : name);
  }
  const next = order.filter(name => name !== from);
  if (to && !next.includes(to)) next.push(to);
  return next;
}
