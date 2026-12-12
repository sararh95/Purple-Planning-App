import { Subscription } from '../types';
import { isSubscriptionActiveOn } from './subscriptionStatus';
import { parseLocalDate, dateInMonth } from './dateUtils';

export const getDaysUntilRenewal = (renewalDateStr: string, frequency: 'Weekly' | 'Monthly' | 'Yearly' = 'Monthly'): number => {
    if (!renewalDateStr) return 0;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Parse input date using local date parser (avoids UTC conversion)
    const renewalDate = parseLocalDate(renewalDateStr);
    if (isNaN(renewalDate.getTime())) return 0;

    if (renewalDate > today) return Math.ceil((renewalDate.getTime() - today.getTime()) / 86400000);
    let nextRenewal = new Date(today);

    if (frequency === 'Yearly') {
        // Same month and day, this year or next
        nextRenewal = new Date(today.getFullYear(), renewalDate.getMonth(), renewalDate.getDate());
        if (nextRenewal < today) {
            nextRenewal = new Date(today.getFullYear() + 1, renewalDate.getMonth(), renewalDate.getDate());
        }
    } else if (frequency === 'Weekly') {
        // Find next occurance of the day of week (0-6)
        // Actually, for "Weekly", it usually means "every 7 days from start date"
        // But for simplicity in a planner, let's assume it means "Same day of the week as the start date"

        // Simpler approach: Just keep adding 7 days to the original date until we are >= today
        // Optimisation: Calculate difference in weeks
        const dayOfWeek = renewalDate.getDay(); // 0 (Sun) to 6 (Sat)
        const distance = (dayOfWeek + 7 - today.getDay()) % 7;
        nextRenewal = new Date(today.getFullYear(), today.getMonth(), today.getDate() + distance);

        // If today is the day, but we might want to check exact time? 
        // No, for "days until", if it's today (distance 0), return 0. 
        // Logic holds.
    } else {
        // Monthly (Default)
        const dayOfMonth = renewalDate.getDate();
        // BL-O50: clamped. `new Date(2026, 3, 31)` is May 1st, so a renewal day
        // of 29-31 skipped every short month and counted to the wrong one.
        nextRenewal = dateInMonth(today.getFullYear(), today.getMonth(), dayOfMonth);

        // If we've already passed this day this month, move to next month
        if (nextRenewal < today) {
            nextRenewal = dateInMonth(today.getFullYear(), today.getMonth() + 1, dayOfMonth);
        }
    }

    // Calculate difference in milliseconds
    const diffTime = nextRenewal.getTime() - today.getTime();

    // Convert to days
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    return diffDays;
};

/**
 * Calculates projected occurrence dates for a subscription within a specific month.
 * Used for both Calendar projection and "Select Bill to Pay" dropdowns.
 */
export const getSubscriptionOccurrences = (
    renewalDateStr: string,
    frequency: 'Weekly' | 'Monthly' | 'Yearly' = 'Monthly',
    targetYear: number,
    targetMonth: number, // 0-indexed (0 = Jan)
    endDate?: string,
    startDate?: string,
    inactivePeriods?: Subscription['inactivePeriods']
): string[] => {
    if (!renewalDateStr) return [];

    const dateParts = renewalDateStr.split('-');
    if (dateParts.length !== 3) return [];

    const [anchorYear, anchorMonth, anchorDay] = dateParts.map(Number);
    const anchorDate = new Date(anchorYear, anchorMonth - 1, anchorDay);

    // Validate date
    if (isNaN(anchorDate.getTime())) return [];

    const daysInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
    const dates: string[] = [];

    const currentMonthStr = (targetMonth + 1).toString().padStart(2, '0');
    const normalizedFreq = (frequency || 'Monthly').toLowerCase();

    if (normalizedFreq === 'weekly') {
        // Iterate through all days in the target month
        for (let d = 1; d <= daysInMonth; d++) {
            const candidate = new Date(targetYear, targetMonth, d);
            const diffTime = candidate.getTime() - anchorDate.getTime();
            const diffDays = diffTime / (1000 * 3600 * 24);

            // Check alignment (bidirectional)
            // Use Math.round to check proximity to integer, then modulo
            // But floating point modulo can be tricky.
            // Safe way: Check if diffDays is effectively an integer multiple of 7
            // abs(diffDays % 7) < 0.1 handles forward. 
            // For negative: -7 % 7 is -0. -1 % 7 is -1. 
            // We want (diffDays % 7) close to 0.
            const remainder = Math.abs(diffDays % 7);
            const isAligned = remainder < 0.1 || remainder > 6.9;

            if (isAligned) {
                dates.push(`${targetYear}-${currentMonthStr}-${d.toString().padStart(2, '0')}`);
            }
        }
    } else if (normalizedFreq === 'yearly') {
        // Only if target month matches anchor month (0-indexed comparison)
        if ((anchorMonth - 1) === targetMonth) {
            const targetDay = Math.min(anchorDay, daysInMonth);
            dates.push(`${targetYear}-${currentMonthStr}-${targetDay.toString().padStart(2, '0')}`);
        }
    } else {
        // Default: Monthly
        // Projects to the target month, respecting month length
        const targetDay = Math.min(anchorDay, daysInMonth);
        dates.push(`${targetYear}-${currentMonthStr}-${targetDay.toString().padStart(2, '0')}`);
    }

    return dates.filter(date => isSubscriptionActiveOn({ endDate, startDate, inactivePeriods }, date));
};


/** All application readers pass the whole schedule, so lifecycle boundaries cannot be omitted. */
export const subscriptionOccurrences = (sub: Pick<Subscription, 'renewalDate' | 'frequency' | 'endDate' | 'startDate' | 'inactivePeriods' | 'scheduleHistory'>, year: number, month: number) => {
    const history = sub.scheduleHistory || [];
    if (!history.length) return getSubscriptionOccurrences(sub.renewalDate, sub.frequency, year, month, sub.endDate, sub.startDate, sub.inactivePeriods);
    let from = '';
    return [...history, { ...sub, effectiveUntil: '9999-12-31' }].flatMap((schedule, index) => {
        const dates = getSubscriptionOccurrences(schedule.renewalDate, schedule.frequency, year, month, schedule.endDate, schedule.startDate, sub.inactivePeriods)
            .filter(date => date >= from && date < schedule.effectiveUntil && (index === 0 || date >= schedule.renewalDate));
        from = schedule.effectiveUntil;
        return dates;
    });
};

/** Amount belonging to the occurrence, before later billing edits. */
export const subscriptionCostOn = (sub: Pick<Subscription, 'cost' | 'scheduleHistory'>, date: string) =>
    sub.scheduleHistory?.find(schedule => date < schedule.effectiveUntil)?.cost ?? sub.cost;
