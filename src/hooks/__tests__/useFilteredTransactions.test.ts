import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolveDateRange, isWithinRange } from '../useFilteredTransactions';

/**
 * Guards the shared date-range resolution used by Expenses and Income.
 *
 * The bug this replaced: both pages compared `new Date(t.date)` — which parses
 * YYYY-MM-DD as UTC — against local-midnight boundaries. West of UTC that made
 * the "Daily" filter match ZERO of the transactions logged that day, and shifted
 * "Weekly" and "Custom" by one. "Monthly" was correct only because it alone
 * split the string instead of building a Date.
 *
 * `resolveDateRange` reads `new Date()` for Daily and Weekly, so the clock is
 * pinned with vi.setSystemTime. Everything else here is pure.
 */

afterEach(() => {
    vi.useRealTimers();
});

/** Pins the clock to a local wall-clock instant (month is 1-indexed here). */
const pinLocal = (y: number, m: number, d: number, hh = 12, mm = 0) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(y, m - 1, d, hh, mm, 0));
};

const MONTHLY = (y: number, m: number) => ({
    timeRange: 'Monthly',
    selectedMonth: new Date(y, m - 1, 1)
});

describe('resolveDateRange — Daily', () => {
    it('spans exactly today, and today falls inside it (the regression)', () => {
        pinLocal(2026, 8, 2);
        const range = resolveDateRange({ timeRange: 'Daily', selectedMonth: new Date() });

        expect(range).toEqual({ start: '2026-08-02', end: '2026-08-02' });
        // The old implementation matched nothing here.
        expect(isWithinRange('2026-08-02', range)).toBe(true);
        expect(isWithinRange('2026-08-01', range)).toBe(false);
        expect(isWithinRange('2026-08-03', range)).toBe(false);
    });

    it('names the LOCAL date late at night, not the UTC one', () => {
        // 23:30 local is already "tomorrow" in UTC for any western zone — the
        // exact window where toISOString() produced the wrong day.
        pinLocal(2026, 8, 2, 23, 30);
        const range = resolveDateRange({ timeRange: 'Daily', selectedMonth: new Date() });
        expect(range.start).toBe('2026-08-02');
        expect(range.end).toBe('2026-08-02');
    });

    it('handles a month boundary at midnight', () => {
        pinLocal(2026, 9, 1, 0, 5);
        const range = resolveDateRange({ timeRange: 'Daily', selectedMonth: new Date() });
        expect(range).toEqual({ start: '2026-09-01', end: '2026-09-01' });
    });
});

describe('resolveDateRange — Weekly', () => {
    const weekFor = (y: number, m: number, d: number) => {
        pinLocal(y, m, d);
        return resolveDateRange({ timeRange: 'Weekly', selectedMonth: new Date() });
    };

    it('runs Monday to Sunday', () => {
        // 2026-08-05 is a Wednesday.
        expect(weekFor(2026, 8, 5)).toEqual({ start: '2026-08-03', end: '2026-08-09' });
    });

    it('treats Sunday as the END of the week that began the previous Monday', () => {
        // 2026-08-09 is a Sunday — the getDay() === 0 edge.
        expect(weekFor(2026, 8, 9)).toEqual({ start: '2026-08-03', end: '2026-08-09' });
    });

    it('starts the week on Monday itself', () => {
        expect(weekFor(2026, 8, 3)).toEqual({ start: '2026-08-03', end: '2026-08-09' });
    });

    it('spans exactly 7 inclusive days and crosses month boundaries', () => {
        // 2026-09-02 is a Wednesday, so the week starts in August.
        const range = weekFor(2026, 9, 2);
        expect(range).toEqual({ start: '2026-08-31', end: '2026-09-06' });
        expect(isWithinRange('2026-08-31', range)).toBe(true);
        expect(isWithinRange('2026-09-06', range)).toBe(true);
        expect(isWithinRange('2026-08-30', range)).toBe(false);
        expect(isWithinRange('2026-09-07', range)).toBe(false);
    });
});

describe('resolveDateRange — Monthly', () => {
    it('spans the whole month', () => {
        expect(resolveDateRange(MONTHLY(2026, 7))).toEqual({
            start: '2026-07-01',
            end: '2026-07-31'
        });
    });

    it('handles February in leap and non-leap years', () => {
        expect(resolveDateRange(MONTHLY(2024, 2)).end).toBe('2024-02-29');
        expect(resolveDateRange(MONTHLY(2026, 2)).end).toBe('2026-02-28');
    });

    it('handles December without rolling into the next year', () => {
        expect(resolveDateRange(MONTHLY(2026, 12))).toEqual({
            start: '2026-12-01',
            end: '2026-12-31'
        });
    });

    it('is the fallback for an unknown timeRange', () => {
        expect(
            resolveDateRange({ timeRange: 'Whatever', selectedMonth: new Date(2026, 6, 15) })
        ).toEqual({ start: '2026-07-01', end: '2026-07-31' });
    });
});

describe('resolveDateRange — Custom', () => {
    const base = { timeRange: 'Custom', selectedMonth: new Date(2026, 7, 1) };

    it('uses the supplied bounds', () => {
        expect(
            resolveDateRange({ ...base, customStartDate: '2026-03-10', customEndDate: '2026-04-02' })
        ).toEqual({ start: '2026-03-10', end: '2026-04-02' });
    });

    it('swaps an inverted range instead of returning nothing', () => {
        expect(
            resolveDateRange({ ...base, customStartDate: '2026-04-02', customEndDate: '2026-03-10' })
        ).toEqual({ start: '2026-03-10', end: '2026-04-02' });
    });

    it('accepts a single-day range', () => {
        const range = resolveDateRange({
            ...base,
            customStartDate: '2026-03-10',
            customEndDate: '2026-03-10'
        });
        expect(isWithinRange('2026-03-10', range)).toBe(true);
    });

    it('falls back to Monthly when either bound is missing', () => {
        expect(resolveDateRange({ ...base, customStartDate: '2026-03-10' })).toEqual({
            start: '2026-08-01',
            end: '2026-08-31'
        });
        expect(resolveDateRange(base)).toEqual({ start: '2026-08-01', end: '2026-08-31' });
    });
});

describe('isWithinRange', () => {
    const range = { start: '2026-08-01', end: '2026-08-31' };

    it('is inclusive at both ends', () => {
        expect(isWithinRange('2026-08-01', range)).toBe(true);
        expect(isWithinRange('2026-08-31', range)).toBe(true);
    });

    it('excludes the days either side', () => {
        expect(isWithinRange('2026-07-31', range)).toBe(false);
        expect(isWithinRange('2026-09-01', range)).toBe(false);
    });

    it('orders correctly across a year boundary', () => {
        const yearEnd = { start: '2026-12-28', end: '2027-01-03' };
        expect(isWithinRange('2026-12-31', yearEnd)).toBe(true);
        expect(isWithinRange('2027-01-01', yearEnd)).toBe(true);
        expect(isWithinRange('2027-01-04', yearEnd)).toBe(false);
    });

    it('compares as strings — no Date is constructed, so no timezone can shift it', () => {
        // Zero-padding is what makes lexicographic order match chronological
        // order; this is the property the whole approach rests on.
        expect(isWithinRange('2026-08-09', { start: '2026-08-08', end: '2026-08-10' })).toBe(true);
        expect(isWithinRange('2026-08-10', { start: '2026-08-09', end: '2026-08-11' })).toBe(true);
    });
});
