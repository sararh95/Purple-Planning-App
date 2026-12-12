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

/** True when the subscription has been cancelled and that date has passed. */
export const isSubscriptionEnded = (
    sub: SubscriptionLike | null | undefined,
    todayStr: string
): boolean => subscriptionStateOn(sub, todayStr) === 'cancelled';

/**
 * The subscriptions still costing money today.
 *
 * Use this for any figure a user acts on — a total, a forecast, Safe-to-Spend.
 * Use the raw list only where the intent is genuinely "everything on record",
 * such as the management list itself.
 */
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

/** Monthly-equivalent total of everything still live today. */
export const activeMonthlyTotal = (
    subs: readonly Subscription[] | null | undefined,
    todayStr: string
): number => Math.round(
    activeSubscriptions(subs, todayStr).reduce((sum, s) => sum + monthlyCostOf(s), 0) * 100
) / 100;
