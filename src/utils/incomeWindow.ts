import { parseLocalDate } from './dateUtils';

/**
 * The rolling income window behind the Budget page's "Average" and "Lowest"
 * income strategies.
 *
 * BL-O43. Two faults, both in `Budget.tsx`'s inline version:
 *
 * 1. The window was built from `new Date()` — always the twelve months ending
 *    TODAY — with `[transactions]` as its only dependency. Navigating to a past
 *    month recomputed that month's own income and rollover but left Average and
 *    Lowest anchored to today, so the figures on screen stopped describing the
 *    same period.
 *
 * 2. Both helpers filtered `m > 0`, dropping zero-income months. That is right
 *    for months BEFORE the user started tracking — a zero there means "no data",
 *    not "earned nothing" — but wrong afterwards, and wrong in opposite
 *    directions: it flatters the average, and it hides the worst month from
 *    "Lowest", which is the one figure a variable-income user picks it for.
 *
 * The fix separates those two cases. Months before the first transaction of any
 * kind are excluded as unknown; months from there on are included even at zero,
 * because by then a zero is a fact about the user's income rather than a gap in
 * the record.
 */

export interface TxLike {
    date?: string | null;
    amount?: number | null;
    type?: string | null;
    category?: string | null;
}

export interface IncomeWindow {
    /** One total per covered month, oldest first. Empty when nothing is tracked. */
    totals: number[];
    /** Mean of `totals`, rounded. 0 when the window is empty. */
    average: number;
    /** Smallest entry in `totals`. 0 when the window is empty. */
    lowest: number;
}

const monthKey = (year: number, monthIndex: number): number => year * 12 + monthIndex;

/**
 * @param anchorMonth the month being budgeted — the window ENDS here, inclusive.
 *                    Pass the page's selected month, never `new Date()`.
 */
export const computeIncomeWindow = (
    transactions: readonly TxLike[] = [],
    anchorMonth: Date,
    months = 12
): IncomeWindow => {
    const anchor = monthKey(anchorMonth.getFullYear(), anchorMonth.getMonth());

    // Earliest month the user has ANY transaction in — income or expense. It is
    // the best available evidence that they were tracking at all that month.
    let firstTracked = Infinity;
    for (const t of transactions) {
        if (!t?.date) continue;
        const d = parseLocalDate(t.date);
        if (Number.isNaN(d.getTime())) continue;
        const k = monthKey(d.getFullYear(), d.getMonth());
        if (k < firstTracked) firstTracked = k;
    }
    if (firstTracked === Infinity) return { totals: [], average: 0, lowest: 0 };

    const totals: number[] = [];
    // Oldest first, so `totals` reads left to right in time.
    for (let i = months - 1; i >= 0; i--) {
        const m = new Date(anchorMonth.getFullYear(), anchorMonth.getMonth() - i, 1);
        const k = monthKey(m.getFullYear(), m.getMonth());
        if (k < firstTracked || k > anchor) continue;

        let total = 0;
        for (const t of transactions) {
            if (t?.type !== 'income') continue;
            // Emergency Dip is money pulled from savings, not income earned.
            // Averaging it in would inflate the ceiling for every later month.
            if (t.category === 'Emergency Dip') continue;
            if (!t.date) continue;
            const d = parseLocalDate(t.date);
            if (d.getFullYear() === m.getFullYear() && d.getMonth() === m.getMonth()) {
                total += t.amount || 0;
            }
        }
        totals.push(total);
    }

    if (totals.length === 0) return { totals: [], average: 0, lowest: 0 };

    const sum = totals.reduce((a, b) => a + b, 0);
    return {
        totals,
        average: Math.round(sum / totals.length),
        lowest: Math.min(...totals)
    };
};
