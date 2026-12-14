// Google Tasks due dates represent calendar days, even when encoded as UTC timestamps.
export function extractYmdFromDue(due?: string): string | null {
  return due?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;
}

export function toLocalYmd(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Completion and update timestamps represent instants, unlike Google Tasks due dates. */
export function localDay(timestamp?: string): string | null {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? toLocalYmd(date) : null;
}
