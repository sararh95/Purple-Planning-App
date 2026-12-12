import { subscriptionLifecyclePatch } from '../subscriptionStatus';
import { describe, it, expect } from 'vitest';
import {
    activeMonthlyTotal, activeSubscriptions, isSubscriptionActiveOn, isSubscriptionEnded, monthlyCostOf
} from '../subscriptionStatus';
import { Subscription } from '../../types';

/**
 * Cancelling a subscription has to mean the same thing everywhere.
 *
 * `endDate` existed for a long time and was respected by exactly one consumer —
 * `checkRecurring`, which stops auto-logging. Every figure the user acts on
 * (Safe-to-Spend, the monthly total, the calendar, Monthly Obligations) ignored
 * it, so cancelling stopped the bookkeeping and left the advice untouched.
 */

const TODAY = '2026-08-25';
const sub = (over: Partial<Subscription> = {}): Subscription => ({
    id: 's1', name: 'Netflix', category: 'Entertainment', cost: 15.99,
    logoColor: '', logoText: 'N', logoBg: '', usage: 'High',
    renewalDate: '2026-08-01', renewalType: 'Automatic', frequency: 'Monthly',
    ...over
} as Subscription);

describe('isSubscriptionActiveOn', () => {
    it('is active when it has no end date', () => {
        expect(isSubscriptionActiveOn(sub(), TODAY)).toBe(true);
    });

    it('is INACTIVE on the end date — that is the day it stops', () => {
        // Cancel sets the end date to today and has to take effect today.
        // Reading it as the last ACTIVE day left the subscription counted for
        // the rest of the day, which is the app arguing with the button.
        expect(isSubscriptionActiveOn(sub({ endDate: TODAY }), TODAY)).toBe(false);
    });

    it('is active the day before it ends', () => {
        expect(isSubscriptionActiveOn(sub({ endDate: '2026-08-26' }), TODAY)).toBe(true);
    });

    it('is inactive well after', () => {
        expect(isSubscriptionActiveOn(sub({ endDate: '2026-08-24' }), TODAY)).toBe(false);
    });

    it('is still active when cancellation is scheduled for later', () => {
        // Cancelled with notice: you keep paying until the period ends.
        expect(isSubscriptionActiveOn(sub({ endDate: '2026-12-31' }), TODAY)).toBe(true);
    });

    it('does not hide anything when the date is missing', () => {
        expect(isSubscriptionActiveOn(sub({ endDate: '2020-01-01' }), '')).toBe(true);
        expect(isSubscriptionActiveOn(null, TODAY)).toBe(true);
    });

    it('isSubscriptionEnded is its exact inverse', () => {
        expect(isSubscriptionEnded(sub({ endDate: '2026-08-24' }), TODAY)).toBe(true);
        expect(isSubscriptionEnded(sub({ endDate: TODAY }), TODAY)).toBe(true);
        expect(isSubscriptionEnded(sub({ endDate: '2026-08-26' }), TODAY)).toBe(false);
    });
});

describe('monthlyCostOf', () => {
    it('normalises weekly and yearly to a monthly figure', () => {
        expect(monthlyCostOf({ cost: 10, frequency: 'Weekly' })).toBeCloseTo(43.333333, 5);
        expect(monthlyCostOf({ cost: 120, frequency: 'Yearly' })).toBe(10);
        expect(monthlyCostOf({ cost: 15.99, frequency: 'Monthly' })).toBe(15.99);
    });

    it('treats a missing frequency as monthly and a missing cost as zero', () => {
        expect(monthlyCostOf({ cost: 9 } as never)).toBe(9);
        expect(monthlyCostOf(null)).toBe(0);
    });
});

describe('activeSubscriptions / activeMonthlyTotal', () => {
    const list = [
        sub({ id: 'live', cost: 10 }),
        sub({ id: 'cancelled', cost: 100, endDate: '2026-08-01' }),
        sub({ id: 'ending-later', cost: 5, endDate: '2026-09-30' })
    ];

    it('keeps live and future-ending subscriptions, drops the cancelled one', () => {
        expect(activeSubscriptions(list, TODAY).map(s => s.id)).toEqual(['live', 'ending-later']);
    });

    it('leaves a cancelled subscription out of the monthly total', () => {
        // The headline defect: $100 of cancelled Netflix used to keep being
        // subtracted from Safe-to-Spend every month, forever.
        expect(activeMonthlyTotal(list, TODAY)).toBe(15);
    });

    it('adds cents without floating-point dust', () => {
        expect(activeMonthlyTotal([sub({ cost: 0.1 }), sub({ id: 's2', cost: 0.2 })], TODAY)).toBe(0.3);
    });

    it('survives missing input rather than throwing', () => {
        expect(activeSubscriptions(null, TODAY)).toEqual([]);
        expect(activeMonthlyTotal(undefined, TODAY)).toBe(0);
    });
});


describe('pause and resume preserve intervals', () => {
    it('stops active status while paused and restores only dates after resume', () => {
        const original = sub();
        const paused = { ...original, ...subscriptionLifecyclePatch(original, 'pause', '2026-09-08') };
        expect(isSubscriptionActiveOn(paused, '2026-09-15')).toBe(false);
        const resumed = { ...paused, ...subscriptionLifecyclePatch(paused, 'resume', '2026-09-22') };
        expect(isSubscriptionActiveOn(resumed, '2026-09-15')).toBe(false);
        expect(isSubscriptionActiveOn(resumed, '2026-09-22')).toBe(true);
        expect(resumed.inactivePeriods).toEqual([{ startDate: '2026-09-08', endDate: '2026-09-22', reason: 'paused' }]);
    });
    it('reactivating a legacy cancellation retains the cancelled gap', () => {
        const original = sub({ endDate: '2026-08-01' });
        const resumed = { ...original, ...subscriptionLifecyclePatch(original, 'resume', '2026-09-22') };
        expect(resumed.endDate).toBe('');
        expect(isSubscriptionActiveOn(resumed, '2026-08-15')).toBe(false);
        expect(isSubscriptionActiveOn(resumed, '2026-09-22')).toBe(true);
    });
});
