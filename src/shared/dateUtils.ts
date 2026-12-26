import type { GoogleTaskDeadline } from './types';

// Google Tasks due dates represent calendar days, even when encoded as UTC timestamps.
export function extractYmdFromDue(due?: string): string | null {
  return due?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null;
}

/** Round-trip a complete calendar date in UTC to reject rollover (e.g. February 30). */
export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function deadlineDay(deadline?: GoogleTaskDeadline): string | undefined {
  if (!deadline?.date) return;
  const { year, month, day } = deadline.date;
  if (![year, month, day].every(Number.isInteger)) return;
  const value = [year, month, day].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
  return isCalendarDay(value) ? value : undefined;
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
