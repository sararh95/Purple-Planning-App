import { useMemo } from 'react';
import { Transaction, TransactionType } from '../types';
import {
    formatLocalDateString,
    getTodayLocalDateString,
    getMonthDateRange
} from '../utils/dateUtils';

export type TimeRange = 'Daily' | 'Weekly' | 'Monthly' | 'Custom' | string;

/** Inclusive window, both ends YYYY-MM-DD in the user's LOCAL timezone. */
export interface DateRange {
    start: string;
    end: string;
}

export interface DateRangeInput {
    timeRange: TimeRange;
    selectedMonth: Date;
    customStartDate?: string;
    customEndDate?: string;
}

/**
 * Resolves the shared time-range controls into an inclusive YYYY-MM-DD window.
 *
 * Everything stays in local-date STRING space on purpose. `new Date('2026-08-02')`
 * parses as UTC midnight, so comparing it against a local-midnight boundary drops
 * a day for every user west of UTC — which made the "Daily" filter hide the very
 * transactions logged that day. ISO date strings already compare chronologically,
 * so the comparison needs no Date object at all.
 */
export const resolveDateRange = ({
    timeRange,
    selectedMonth,
    customStartDate,
    customEndDate
}: DateRangeInput): DateRange => {
    if (timeRange === 'Daily') {
        const today = getTodayLocalDateString();
        return { start: today, end: today };
    }

    if (timeRange === 'Weekly') {
        const now = new Date();
        const day = now.getDay();
        // Monday-start week; getDay() returns 0 for Sunday, which belongs to the
        // week that began the previous Monday.
        const mondayOffset = now.getDate() - day + (day === 0 ? -6 : 1);
        const weekStart = new Date(now.getFullYear(), now.getMonth(), mondayOffset);
        const weekEnd = new Date(
            weekStart.getFullYear(),
            weekStart.getMonth(),
            weekStart.getDate() + 6
        );
        return {
            start: formatLocalDateString(weekStart),
            end: formatLocalDateString(weekEnd)
        };
    }

    if (timeRange === 'Custom' && customStartDate && customEndDate) {
        // Tolerate an inverted range rather than silently returning nothing.
        return customStartDate <= customEndDate
            ? { start: customStartDate, end: customEndDate }
            : { start: customEndDate, end: customStartDate };
    }

    // Monthly (default)
    return getMonthDateRange(selectedMonth.getFullYear(), selectedMonth.getMonth());
};

/** Inclusive membership test for a YYYY-MM-DD date against a window. */
export const isWithinRange = (date: string, range: DateRange): boolean =>
    date >= range.start && date <= range.end;

/**
 * Memoized form of `resolveDateRange`, for pages that only need the window
 * (e.g. Income, which aggregates per source rather than listing transactions).
 */
export const useDateRange = (input: DateRangeInput): DateRange => {
    const { timeRange, selectedMonth, customStartDate, customEndDate } = input;
    return useMemo(
        () => resolveDateRange({ timeRange, selectedMonth, customStartDate, customEndDate }),
        [timeRange, selectedMonth, customStartDate, customEndDate]
    );
};

export interface UseFilteredTransactionsOptions extends DateRangeInput {
    /** Restrict to a single transaction type. Omit to include all. */
    type?: TransactionType;
    /** Case-insensitive match against description and category. */
    searchTerm?: string;
    /** Sort by date. Defaults to 'desc' (newest first). */
    sort?: 'asc' | 'desc';
}

/**
 * Shared date-range + search filtering for the transaction list pages.
 * Replaces the near-identical blocks that Income and Expenses each maintained.
 */
export const useFilteredTransactions = (
    transactions: Transaction[],
    options: UseFilteredTransactionsOptions
) => {
    const {
        timeRange,
        selectedMonth,
        customStartDate,
        customEndDate,
        type,
        searchTerm,
        sort = 'desc'
    } = options;

    const range = useDateRange({ timeRange, selectedMonth, customStartDate, customEndDate });

    const filtered = useMemo(() => {
        let result = transactions;

        if (type) {
            result = result.filter(t => t.type === type);
        }

        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            result = result.filter(t =>
                t.description.toLowerCase().includes(term) ||
                t.category.toLowerCase().includes(term)
            );
        }

        result = result.filter(t => isWithinRange(t.date, range));

        // Dates are YYYY-MM-DD, so a plain string compare orders them correctly.
        return [...result].sort((a, b) =>
            sort === 'desc' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)
        );
    }, [transactions, type, searchTerm, range, sort]);

    return { transactions: filtered, range };
};
