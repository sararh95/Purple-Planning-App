import { formatLocalDateString } from './dateUtils';

export interface ScheduledDebt {
    minPayment?: number | null;
    targetPayment?: number | null;
    frequency?: 'monthly' | 'weekly' | 'bi-weekly';
    startDate?: string;
    dueDate?: number;
    studentLoanDetails?: { status?: string };
}
export interface DebtDue { key: string; date?: string; amount: number; targetOnly?: boolean }

/** Minimums are per occurrence; the optional target is for the whole month. */
export function debtSchedule(debt: ScheduledDebt | null | undefined, month: string): DebtDue[] {
    if (!debt || !/^\d{4}-\d{2}$/.test(month) || ['in_school', 'grace'].includes(debt.studentLoanDetails?.status || '')) return [];
    const [year, monthNumber] = month.split('-').map(Number);
    if (monthNumber < 1 || monthNumber > 12) return [];
    const last = new Date(year, monthNumber, 0).getDate();
    const min = Math.max(0, Math.round((debt.minPayment || 0) * 100));
    const target = Math.max(0, Math.round((debt.targetPayment || 0) * 100));
    if ((debt.frequency === 'weekly' || debt.frequency === 'bi-weekly') && debt.startDate) {
        const [y, m, d] = debt.startDate.split('-').map(Number);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(debt.startDate) || m < 1 || m > 12 || d < 1 || d > new Date(y, m, 0).getDate()) return [];
        // UTC day numbers represent calendar days, so DST never shifts an occurrence.
        const anchor = Date.UTC(y, m - 1, d) / 86400000;
        if (!Number.isFinite(anchor)) return [];
        const first = Date.UTC(year, monthNumber - 1, 1) / 86400000;
        const end = Date.UTC(year, monthNumber - 1, last) / 86400000;
        const interval = debt.frequency === 'weekly' ? 7 : 14;
        const rows: DebtDue[] = [];
        for (let day = anchor + Math.max(0, Math.ceil((first - anchor) / interval)) * interval; day <= end; day += interval) {
            const date = new Date(day * 86400000).toISOString().slice(0, 10);
            rows.push({ key: date, date, amount: min / 100 });
        }
        if (rows.length && target > rows.length * min) rows.push({ key: 'target', date: `${month}-${last}`, amount: (target - rows.length * min) / 100, targetOnly: true });
        return rows;
    }
    return [{ key: 'monthly', date: debt.dueDate ? formatLocalDateString(new Date(year, monthNumber - 1, Math.min(Math.max(1, debt.dueDate), last))) : undefined,
        amount: Math.max(min, target) / 100 }];
}
