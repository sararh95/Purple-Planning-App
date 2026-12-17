const MONTH_ID_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

const MONTH_NAMES: readonly string[] = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const INVALID_MONTH_MESSAGE = 'That month cannot be closed.';

function isValidMonthId(value: unknown): boolean {
  return typeof value === 'string' && MONTH_ID_REGEX.test(value);
}

function formatYear(year: number): string {
  return String(year).padStart(4, '0');
}

export function monthCloseProblem(closingMonthId: string, currentMonthId: string): string {
  if (!isValidMonthId(closingMonthId) || !isValidMonthId(currentMonthId)) {
    return INVALID_MONTH_MESSAGE;
  }

  const closingYear = Number(closingMonthId.slice(0, 4));
  const closingMonth = Number(closingMonthId.slice(5, 7));
  const currentYear = Number(currentMonthId.slice(0, 4));
  const currentMonth = Number(currentMonthId.slice(5, 7));

  if (closingYear < currentYear || (closingYear === currentYear && closingMonth < currentMonth)) {
    return '';
  }

  const nextMonth = closingMonth === 12 ? 1 : closingMonth + 1;
  const nextYear = closingMonth === 12 ? closingYear + 1 : closingYear;

  const closingMonthName = MONTH_NAMES[closingMonth - 1] ?? '';
  const nextMonthName = MONTH_NAMES[nextMonth - 1] ?? '';

  const closingLabel = `${closingMonthName} ${formatYear(closingYear)}`;
  const openDateLabel = `${nextMonthName} 1, ${formatYear(nextYear)}`;

  return `You can close ${closingLabel} from ${openDateLabel}.`;
}
