/**
 * Formats a YYYY-MM-DD date string for display in the user's locale.
 * explicitly parsing the components to avoid timezone shifts (UTC to constant Local).
 * 
 * @param dateString YYYY-MM-DD string
 * @param options Intl.DateTimeFormatOptions
 * @returns Formatted date string or empty string if invalid
 */
export const formatDateForDisplay = (dateString: string, options?: Intl.DateTimeFormatOptions): string => {
    if (!dateString) return '';

    try {
        // Split YYYY-MM-DD explicitly
        const parts = dateString.split('-');
        if (parts.length !== 3) {
            // Fallback for non-standard strings, though we expect YYYY-MM-DD from inputs
            return new Date(dateString).toLocaleDateString(undefined, options);
        }

        const [year, month, day] = parts.map(Number);

        // Create local date object (month is 0-indexed)
        // This creates a date at local midnight for the specific components
        const date = new Date(year, month - 1, day);

        return date.toLocaleDateString(undefined, options);
    } catch {
        console.error('Error formatting date');
        return dateString;
    }
};

/**
 * Parses a YYYY-MM-DD string into a Local Date object (at midnight).
 * Avoids UTC conversion shifts.
 */
export const parseLocalDate = (dateString: string): Date => {
    if (!dateString) return new Date();
    const parts = dateString.split('-');
    // Fallback if not YYYY-MM-DD
    if (parts.length < 3) return new Date(dateString);

    const [year, month, day] = parts.map(Number);
    return new Date(year, month - 1, day);
};

/**
 * Adds months to a date string (YYYY-MM-DD)
 * Safely handles day overflow (e.g. Jan 31 + 1 month -> Feb 28/29)
 */
export const addMonths = (dateString: string, months: number): string => {
    if (!dateString) return '';
    const parts = dateString.split('-');
    if (parts.length < 3) return dateString;
    const [y0, m0, d0] = parts.map(Number);

    // Clamp the day instead of relying on Date.setMonth, which ROLLS OVER
    // (Jan 31 + 1 → Mar 3). Callers build BNPL installment schedules from
    // this — rollover skipped February entirely for month-end start dates
    // and stacked two installments in March (BUG_LEDGER BL-024).
    const totalMonths = (m0 - 1) + months;
    const y = y0 + Math.floor(totalMonths / 12);
    const m = ((totalMonths % 12) + 12) % 12; // 0-indexed target month
    const daysInTarget = new Date(y, m + 1, 0).getDate();
    const d = Math.min(d0, daysInTarget);

    return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * Adds days to a date string (YYYY-MM-DD), staying in LOCAL time throughout.
 *
 * Use this instead of `new Date(str)` + setDate() + toISOString(). That pattern
 * parses as UTC but mutates in local time, so the two conversions only cancel
 * while the UTC offset is constant — any span crossing a DST boundary lands a
 * day early. A bi-weekly BNPL schedule starting 2026-03-01 produced Mar 14 /
 * Mar 28 / Apr 11 instead of Mar 15 / Mar 29 / Apr 12.
 */
export const addDays = (dateString: string, days: number): string => {
    if (!dateString) return '';
    const parts = dateString.split('-');
    if (parts.length < 3) return dateString;
    const [y, m, d] = parts.map(Number);

    // Local-time construction and local-time readback: no UTC round-trip, so
    // there is no offset for a DST change to shift.
    const result = new Date(y, m - 1, d + days);
    return `${result.getFullYear()}-${String(result.getMonth() + 1).padStart(2, '0')}-${String(result.getDate()).padStart(2, '0')}`;
};

/**
 * Returns today's date as a YYYY-MM-DD string in the User's LOCAL timezone.
 * Replaces new Date().toISOString().split('T')[0] which uses UTC and causes "Tomorrow" bugs in the evening.
 */
export const getTodayLocalDateString = (): string => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/**
 * Returns the current month ID (YYYY-MM) in the User's LOCAL timezone.
 */
/**
 * The `YYYY-MM` key for a Date, read in LOCAL terms.
 *
 * Sliced from the local components rather than from `toISOString()`, which is
 * UTC: for anyone west of Greenwich, the 1st of a month at midnight local is
 * still the previous month in UTC, so an ISO slice books it to the wrong month.
 * That is the same defect class as BL-O22 and BL-O37.
 */
export const monthKeyOf = (date: Date): string =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

export const getCurrentMonthId = (): string => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
};

/**
 * Converts a Date object to YYYY-MM-DD string in LOCAL timezone.
 * Use this INSTEAD of date.toISOString().split('T')[0] which uses UTC
 * and causes off-by-one errors in evening hours (e.g., 9pm PST shows tomorrow's date).
 * 
 * @param date JavaScript Date object
 * @returns YYYY-MM-DD string in local timezone
 */
export const formatLocalDateString = (date: Date): string => {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};

/**
 * Returns the first and last day of a given month as YYYY-MM-DD strings.
 * Both dates are in LOCAL timezone.
 * 
 * @param year Full year (e.g., 2026)
 * @param month 0-indexed month (0 = January, 11 = December)
 * @returns Object with 'start' (1st of month) and 'end' (last day of month)
 */
export const getMonthDateRange = (year: number, month: number): { start: string; end: string } => {
    const startDate = new Date(year, month, 1);
    const endDate = new Date(year, month + 1, 0); // Day 0 of next month = last day of this month
    return {
        start: formatLocalDateString(startDate),
        end: formatLocalDateString(endDate)
    };
};

/**
 * "1st", "2nd", "3rd", "4th"… for a day of the month.
 *
 * BL-O27: the obligations card hard-coded "th", so the 1st, 2nd, 3rd, 21st,
 * 22nd, 23rd and 31st all rendered wrong even once the number itself was right.
 */
export const ordinalDay = (day: number): string => {
    if (!Number.isFinite(day)) return String(day);
    const n = Math.trunc(day);
    // 11-13 are the exception: "11th", not "11st".
    const teens = Math.abs(n) % 100;
    if (teens >= 11 && teens <= 13) return `${n}th`;
    switch (Math.abs(n) % 10) {
        case 1: return `${n}st`;
        case 2: return `${n}nd`;
        case 3: return `${n}rd`;
        default: return `${n}th`;
    }
};

/** Number of days in a month. `monthIndex` is 0-based, and may be out of range. */
export const daysInMonth = (year: number, monthIndex: number): number => {
    const y = year + Math.floor(monthIndex / 12);
    const m = ((monthIndex % 12) + 12) % 12;
    return new Date(y, m + 1, 0).getDate();
};

/**
 * A date in the given month, with the day CLAMPED to that month's length.
 *
 * `new Date(2026, 3, 31)` is May 1st — April has 30 days, so the constructor
 * rolls forward rather than clamping. That silently skipped whole months:
 *   BL-O50  a subscription renewing on the 31st skipped every short month
 *   BL-O61  the payoff plan dodged it by capping every due day at 28, which
 *           moved real due dates by up to three days on every instalment
 *
 * `monthIndex` may be out of range (e.g. `getMonth() + 14`); it normalises,
 * matching what callers already relied on from the Date constructor.
 */
export const dateInMonth = (year: number, monthIndex: number, day: number): Date => {
    const y = year + Math.floor(monthIndex / 12);
    const m = ((monthIndex % 12) + 12) % 12;
    return new Date(y, m, Math.min(Math.max(day, 1), daysInMonth(y, m)));
};

/**
 * Whole months from `from` (default today) until a YYYY-MM-DD date, floored at 1.
 *
 * BL-O55: sinking funds divided the shortfall by a hardcoded 12 regardless of
 * the deadline the user typed, so a fund due in three months was planned at one
 * twelfth per month and missed its date by nine.
 *
 * Deliberately ROUNDS DOWN when the target day-of-month has not been reached —
 * fewer months means a larger monthly figure, which overfunds slightly rather
 * than arriving late. For a savings deadline, early is safe and late is the bug.
 * A past or same-month date clamps to 1 so callers never divide by zero.
 */
export const monthsUntil = (dateString: string, from: Date = new Date()): number => {
    if (!dateString) return 12; // no deadline given — the historical default
    const target = parseLocalDate(dateString);
    if (Number.isNaN(target.getTime())) return 12;

    let months = (target.getFullYear() - from.getFullYear()) * 12
        + (target.getMonth() - from.getMonth());
    if (target.getDate() < from.getDate()) months -= 1;

    return Math.max(1, months);
};
