import { describe, it, expect } from 'vitest';
import { transactionSchema } from '../../schemas/finance.schemas';
import { parseLocalDate, addMonths, addDays, formatLocalDateString, getMonthDateRange, ordinalDay, dateInMonth, daysInMonth,
    monthsUntil
} from '../dateUtils';

describe('parseLocalDate', () => {
    it('parses YYYY-MM-DD as local midnight (no UTC shift)', () => {
        const d = parseLocalDate('2026-07-07');
        expect(d.getFullYear()).toBe(2026);
        expect(d.getMonth()).toBe(6); // 0-indexed July
        expect(d.getDate()).toBe(7);
        expect(d.getHours()).toBe(0);
    });

    it('round-trips with formatLocalDateString', () => {
        for (const s of ['2026-01-01', '2024-02-29', '2025-12-31']) {
            expect(formatLocalDateString(parseLocalDate(s))).toBe(s);
        }
    });
});

describe('addMonths', () => {
    it('adds a month to a mid-month date', () => {
        expect(addMonths('2026-03-15', 1)).toBe('2026-04-15');
    });

    it('crosses year boundaries', () => {
        expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
        expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    });

    // Regression guard for BL-024: month-end dates must CLAMP, not roll over.
    // BNPL installment schedules are built with addMonths(start, i) — rollover
    // skipped February for Jan-31 plans and stacked two payments in March.
    it('clamps month-end dates to shorter months (BL-024)', () => {
        expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
        expect(addMonths('2024-01-31', 1)).toBe('2024-02-29'); // leap year
        expect(addMonths('2026-08-31', 1)).toBe('2026-09-30');
    });

    it('produces a correct BNPL schedule from a month-end anchor (BL-024)', () => {
        const schedule = [0, 1, 2, 3].map(i => addMonths('2026-01-31', i));
        expect(schedule).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    });

    it('handles negative months across years with clamping', () => {
        expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
        expect(addMonths('2026-01-15', -2)).toBe('2025-11-15');
    });
});

describe('addDays', () => {
    it('adds days within a month', () => {
        expect(addDays('2026-02-15', 7)).toBe('2026-02-22');
    });

    it('crosses month and year boundaries', () => {
        expect(addDays('2026-01-28', 7)).toBe('2026-02-04');
        expect(addDays('2026-12-25', 14)).toBe('2027-01-08');
        expect(addDays('2024-02-28', 1)).toBe('2024-02-29'); // leap year
    });

    it('handles negative offsets', () => {
        expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    });

    // Regression guard: bi-weekly BNPL schedules must not shift across a DST
    // transition. The previous implementation parsed YYYY-MM-DD with
    // `new Date()` (UTC), mutated with setDate() (local), then formatted with
    // toISOString() (UTC). Those conversions cancel only while the UTC offset
    // holds, so in a DST-observing zone every date after the spring-forward
    // came out one day early: Mar 14 / Mar 28 / Apr 11 instead of
    // Mar 15 / Mar 29 / Apr 12.
    it('does not drift across a DST spring-forward', () => {
        const schedule = [0, 1, 2, 3].map(i => addDays('2026-03-01', i * 14));
        expect(schedule).toEqual(['2026-03-01', '2026-03-15', '2026-03-29', '2026-04-12']);
    });

    it('does not drift across a DST fall-back', () => {
        const schedule = [0, 1, 2].map(i => addDays('2026-10-25', i * 14));
        expect(schedule).toEqual(['2026-10-25', '2026-11-08', '2026-11-22']);
    });

    it('always advances by exactly N calendar days', () => {
        // Walk a full year in weekly steps; every step must land 7 days later
        // regardless of any offset change in between.
        let cursor = '2026-01-01';
        for (let i = 0; i < 52; i++) {
            const next = addDays(cursor, 7);
            const diff = (parseLocalDate(next).getTime() - parseLocalDate(cursor).getTime());
            // Allow for the one-hour offset shift; the calendar delta is what matters.
            expect(Math.round(diff / 86400000)).toBe(7);
            cursor = next;
        }
    });
});

describe('getMonthDateRange', () => {
    it('returns first and last day of a 31-day month', () => {
        expect(getMonthDateRange(2026, 6)).toEqual({ start: '2026-07-01', end: '2026-07-31' });
    });

    it('handles February in leap and non-leap years', () => {
        expect(getMonthDateRange(2024, 1).end).toBe('2024-02-29');
        expect(getMonthDateRange(2026, 1).end).toBe('2026-02-28');
    });

    it('handles December', () => {
        expect(getMonthDateRange(2026, 11)).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    });
});

describe('ordinalDay (BL-O27)', () => {
    it('uses st/nd/rd, not a blanket "th"', () => {
        // The card hard-coded "th", so these four all rendered wrong.
        expect(ordinalDay(1)).toBe('1st');
        expect(ordinalDay(2)).toBe('2nd');
        expect(ordinalDay(3)).toBe('3rd');
        expect(ordinalDay(21)).toBe('21st');
        expect(ordinalDay(22)).toBe('22nd');
        expect(ordinalDay(23)).toBe('23rd');
        expect(ordinalDay(31)).toBe('31st');
    });

    it('keeps the 11-13 exception', () => {
        expect(ordinalDay(11)).toBe('11th');
        expect(ordinalDay(12)).toBe('12th');
        expect(ordinalDay(13)).toBe('13th');
    });

    it('is plain "th" for the ordinary days', () => {
        expect(ordinalDay(4)).toBe('4th');
        expect(ordinalDay(15)).toBe('15th');
        expect(ordinalDay(30)).toBe('30th');
    });

    it('does not emit "NaNth" when handed something unusable', () => {
        // The original bug rendered the literal string "Due NaNth".
        expect(ordinalDay(NaN)).toBe('NaN');
        expect(ordinalDay(NaN)).not.toContain('th');
    });
});

describe('parseLocalDate vs new Date() — the whole Step 5 root cause', () => {
    it('reads the day the string says, not the UTC-shifted one', () => {
        // `new Date('2026-08-01')` is midnight UTC. Read with local getters west
        // of UTC that is July 31st — which is why "Safe to Spend" dropped every
        // transaction dated the 1st (BL-O56) and Planning mis-filed them (BL-O30).
        expect(parseLocalDate('2026-08-01').getDate()).toBe(1);
        expect(parseLocalDate('2026-08-01').getMonth()).toBe(7);
        expect(parseLocalDate('2026-12-31').getDate()).toBe(31);
    });
});

describe('transactionSchema.date calendar validation (BL-O60)', () => {
    const parse = (date: string) => transactionSchema.safeParse({
        id: 't1', date, amount: 10, description: 'x', category: 'General', type: 'expense'
    }).success;

    it('accepts real dates, including a genuine leap day', () => {
        expect(parse('2026-08-07')).toBe(true);
        expect(parse('2024-02-29')).toBe(true); // 2024 IS a leap year
        expect(parse('2026-01-31')).toBe(true);
    });

    it('rejects days that do not exist', () => {
        // The regex alone let all of these through.
        expect(parse('2026-02-31')).toBe(false);
        expect(parse('2026-02-30')).toBe(false);
        expect(parse('2025-02-29')).toBe(false); // 2025 is NOT a leap year
        expect(parse('2026-04-31')).toBe(false); // April has 30
    });

    it('rejects impossible months and days', () => {
        expect(parse('2026-13-01')).toBe(false);
        expect(parse('2026-00-10')).toBe(false);
        expect(parse('2026-01-00')).toBe(false);
    });

    it('still rejects the wrong shape entirely', () => {
        expect(parse('07/08/2026')).toBe(false);
        expect(parse('2026-8-7')).toBe(false);
    });
});

describe('dateInMonth — clamping (BL-O50, BL-O61)', () => {
    it('clamps to the end of a short month instead of rolling forward', () => {
        // `new Date(2026, 3, 31)` is May 1st — the exact skip in BL-O50.
        expect(new Date(2026, 3, 31).getMonth()).toBe(4);          // the bug
        expect(dateInMonth(2026, 3, 31).getMonth()).toBe(3);       // the fix
        expect(dateInMonth(2026, 3, 31).getDate()).toBe(30);
    });

    it('handles February in leap and non-leap years', () => {
        expect(dateInMonth(2024, 1, 31).getDate()).toBe(29); // 2024 is a leap year
        expect(dateInMonth(2025, 1, 31).getDate()).toBe(28);
        expect(dateInMonth(2026, 1, 30).getDate()).toBe(28);
    });

    it('leaves a day that genuinely fits alone', () => {
        expect(dateInMonth(2026, 0, 31).getDate()).toBe(31); // January has 31
        expect(dateInMonth(2026, 7, 15).getDate()).toBe(15);
    });

    it('does not cap at 28 the way the payoff plan used to', () => {
        // BL-O61 capped every due day at 28, moving real due dates by up to 3 days.
        expect(dateInMonth(2026, 0, 31).getDate()).toBe(31);
        expect(dateInMonth(2026, 8, 30).getDate()).toBe(30);
    });

    it('normalises an out-of-range month, as the Date constructor does', () => {
        // payoffUtils passes getMonth() + month + 1, which runs past December.
        const d = dateInMonth(2026, 13, 31);
        expect(d.getFullYear()).toBe(2027);
        expect(d.getMonth()).toBe(1);   // February
        expect(d.getDate()).toBe(28);   // and clamped
    });

    it('never produces a day below 1', () => {
        expect(dateInMonth(2026, 5, 0).getDate()).toBe(1);
    });
});

describe('daysInMonth', () => {
    it('knows the short months and leap years', () => {
        expect(daysInMonth(2026, 1)).toBe(28);
        expect(daysInMonth(2024, 1)).toBe(29);
        expect(daysInMonth(2026, 3)).toBe(30);
        expect(daysInMonth(2026, 0)).toBe(31);
    });
});

/**
 * Guards BL-O55 — sinking funds divided by a hardcoded 12 no matter what
 * deadline the user set.
 */
describe('monthsUntil', () => {
    const from = new Date(2026, 7, 20); // 2026-08-20, local

    it('counts whole months to a future deadline', () => {
        expect(monthsUntil('2026-11-25', from)).toBe(3);
        expect(monthsUntil('2027-08-20', from)).toBe(12);
    });

    it('rounds DOWN when the target day has not come round yet', () => {
        // Nov 15 is before the 20th, so the third month is incomplete. Fewer
        // months means a bigger monthly figure — overfund rather than arrive late.
        expect(monthsUntil('2026-11-15', from)).toBe(2);
    });

    it('never returns less than 1, so callers cannot divide by zero', () => {
        expect(monthsUntil('2026-08-25', from)).toBe(1); // days away
        expect(monthsUntil('2026-09-01', from)).toBe(1); // next month, earlier day
        expect(monthsUntil('2025-01-01', from)).toBe(1); // already past
    });

    it('falls back to 12 when there is no usable deadline', () => {
        expect(monthsUntil('', from)).toBe(12);
        expect(monthsUntil('not-a-date', from)).toBe(12);
    });

    it('crosses a year boundary correctly', () => {
        expect(monthsUntil('2027-02-20', from)).toBe(6);
    });
});
