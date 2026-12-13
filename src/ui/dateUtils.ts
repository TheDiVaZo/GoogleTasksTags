import { i18n, t } from '../i18n/i18n';

export interface FormattedDueDate {
  label: string;
  isOverdue: boolean;
  isToday: boolean;
  ymd: string;
}

export function extractYmdFromDue(due?: string): string | null {
  if (!due) {
    return null;
  }
  const match = due.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

export function toLocalYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDaysYmd(daysOffset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysOffset);
  return toLocalYmd(date);
}

export function formatDueDate(due?: string): FormattedDueDate | null {
  const ymd = extractYmdFromDue(due);
  if (!ymd) {
    return null;
  }

  const parts = ymd.split('-').map(Number);
  const year = parts[0] ?? 1970;
  const month = parts[1] ?? 1;
  const day = parts[2] ?? 1;

  const target = new Date(year, month - 1, day);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000);

  let label: string;
  if (diffDays === 0) {
    label = t('date.today');
  } else if (diffDays === 1) {
    label = t('date.tomorrow');
  } else if (diffDays === -1) {
    label = t('date.yesterday');
  } else {
    const options: Intl.DateTimeFormatOptions =
      year === today.getFullYear()
        ? { day: 'numeric', month: 'short' }
        : { day: 'numeric', month: 'short', year: 'numeric' };
    label = new Intl.DateTimeFormat(i18n.getIntlLocale(), options).format(target);
  }

  return {
    label,
    isOverdue: diffDays < 0,
    isToday: diffDays === 0,
    ymd,
  };
}
