import { i18n, t } from '../i18n/i18n';
import { extractYmdFromDue, toLocalYmd } from '../shared/dateUtils';

export { extractYmdFromDue, toLocalYmd };

export interface FormattedDueDate {
  label: string;
  isOverdue: boolean;
  isToday: boolean;
  ymd: string;
}

export function addDaysYmd(daysOffset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysOffset);
  return toLocalYmd(date);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function formatDueDate(due?: string, monthStyle: 'short' | 'long' = 'short'): FormattedDueDate | null {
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
    const locale = i18n.getIntlLocale();
    const includeYear = year !== today.getFullYear();
    const key = [locale, monthStyle, includeYear].join('/');
    let formatter = formatters.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, {
        day: 'numeric', month: monthStyle, year: includeYear ? 'numeric' : undefined,
      });
      formatters.set(key, formatter);
    }
    label = formatter.format(target);
  }

  return {
    label,
    isOverdue: diffDays < 0,
    isToday: diffDays === 0,
    ymd,
  };
}
