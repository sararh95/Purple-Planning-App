import { Subscription } from '../types';

/** Subscription dates use local YYYY-MM-DD strings. The start is inclusive;
 * stop dates and the end of each inactive interval are exclusive.
 * Missing start dates preserve the legacy repeating schedule without migration.
 */
export interface SubscriptionLike {
    endDate?: string | null;
    startDate?: string | null;
    inactivePeriods?: Subscription['inactivePeriods'];
}

export const subscriptionStateOn = (sub: SubscriptionLike | null | undefined, date: string): 'active' | 'scheduled' | 'paused' | 'cancelled' => {
    if (!date) return 'active';
    if (sub?.endDate && date >= sub.endDate) return 'cancelled';
    const gap = sub?.inactivePeriods?.find(period => date >= period.startDate && (!period.endDate || date < period.endDate));
    if (gap) return gap.reason;
    if (sub?.startDate && date < sub.startDate) return 'scheduled';
    return 'active';
};

export const isSubscriptionActiveOn = (sub: SubscriptionLike | null | undefined, date: string): boolean => subscriptionStateOn(sub, date) === 'active';

export type SubscriptionLifecycleAction = 'pause' | 'resume' | 'cancel';
/** Interval starts are inclusive and ends exclusive. Resume never erases an inactive gap. */
export function subscriptionLifecyclePatch(sub: SubscriptionLike, action: SubscriptionLifecycleAction, date: string): Pick<Subscription, 'endDate' | 'inactivePeriods'> {
    const periods = (sub.inactivePeriods || []).map(period => ({ ...period }));
    const state = subscriptionStateOn(sub, date);
    if (action === 'resume') {
        if (sub.endDate && sub.endDate <= date && !periods.some(period => period.reason === 'cancelled' && period.startDate === sub.endDate)) {
            periods.push({ startDate: sub.endDate, reason: 'cancelled' });
        }
        return { endDate: '', inactivePeriods: periods.map(period => !period.endDate ? { ...period, endDate: date < period.startDate ? period.startDate : date } : period) };
    }
    if ((action === 'pause' && state === 'paused') || (action === 'cancel' && state === 'cancelled')) return { endDate: sub.endDate || '', inactivePeriods: periods };
    if (action === 'pause' && state === 'cancelled') throw new Error('Reactivate this subscription before pausing it.');
    const closed = periods.map(period => !period.endDate ? { ...period, endDate: date < period.startDate ? period.startDate : date } : period);
    return { endDate: action === 'cancel' ? date : sub.endDate || '', inactivePeriods: [...closed, { startDate: date, reason: action === 'pause' ? 'paused' : 'cancelled' }] };
}

/** Editing End Date adjusts the cancellation for that date and preserves other periods. */
export function subscriptionEndDateEdit(
    saved: Subscription, endDate: string | undefined, today: string
): Pick<Subscription, 'endDate' | 'inactivePeriods'> {
    const oldEnd = saved.endDate;
    if (!oldEnd || endDate === oldEnd) return {};

    const periods = saved.inactivePeriods || [];
    const matchesEnd = (period: NonNullable<Subscription['inactivePeriods']>[number]) =>
        period.reason === 'cancelled' && !period.endDate && period.startDate === oldEnd;

    if (endDate) {
        if (endDate <= oldEnd || subscriptionStateOn(saved, today) !== 'cancelled' || !periods.some(matchesEnd)) return {};
        return { endDate, inactivePeriods: periods.map(period => matchesEnd(period) ? { ...period, startDate: endDate } : period) };
    }

    if (oldEnd > today) {
        const remaining = periods.filter(period => !matchesEnd(period));
        return remaining.length === periods.length ? { endDate: '' } : { endDate: '', inactivePeriods: remaining };
    }

    const history = periods.map(period => matchesEnd(period) ? { ...period, endDate: today } : period);
    const coversOldEnd = history.some(period => period.reason === 'cancelled'
        && period.startDate <= oldEnd && (!period.endDate || period.endDate >= today));
    if (!coversOldEnd) history.push({ startDate: oldEnd, endDate: today, reason: 'cancelled' });
    return { endDate: '', inactivePeriods: history };
}

/** True when the subscription has been cancelled and that date has passed. */
export const isSubscriptionEnded = (
    sub: SubscriptionLike | null | undefined,
    todayStr: string
): boolean => subscriptionStateOn(sub, todayStr) === 'cancelled';

/** Active service today, used for weekly renewals, savings and cancellation advice. */
export const activeSubscriptions = <T extends SubscriptionLike>(
    subs: readonly T[] | null | undefined,
    todayStr: string
): T[] => (Array.isArray(subs) ? subs.filter(s => isSubscriptionActiveOn(s, todayStr)) : []);

/** Monthly-equivalent cost, normalising weekly and yearly billing. */
export const monthlyCostOf = (sub: Pick<Subscription, 'cost' | 'frequency'> | null | undefined): number => {
    const cost = sub?.cost || 0;
    if (sub?.frequency === 'Weekly') return cost * 52 / 12;
    if (sub?.frequency === 'Yearly') return cost / 12;
    return cost;
};

/** Monthly-equivalent total for active service today, rounded to cents. */
export const activeMonthlyTotal = (
    subs: readonly Subscription[] | null | undefined,
    todayStr: string
): number => Math.round(
    activeSubscriptions(subs, todayStr).reduce((sum, s) => sum + monthlyCostOf(s), 0) * 100
) / 100;

/** Monthly estimates also include a scheduled start with active service on its first day this month. */
export const subscriptionThisMonth = (subs: readonly Subscription[] | null | undefined, today: string) => {
    const month = today.slice(0, 7);
    const eligible = (subs ?? []).filter(sub => {
        const state = subscriptionStateOn(sub, today);
        const start = sub.startDate;
        return state === 'active' || (state === 'scheduled' && start?.slice(0, 7) === month && isSubscriptionActiveOn(sub, start));
    });
    return { monthlyTotal: eligible.reduce((sum, sub) => sum + monthlyCostOf(sub), 0), count: eligible.length };
};
