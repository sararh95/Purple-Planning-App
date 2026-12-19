import { describe, expect, it } from 'vitest';
import type { Subscription } from '../../types';
import { activeMonthlyTotal, subscriptionThisMonth } from '../subscriptionStatus';

const today = '2026-12-10';
const later = '2026-12-20';
const subscription = (values: Partial<Subscription> = {}): Subscription => ({
    id: 'december-stream', name: 'December Stream', cost: 10, category: 'Entertainment',
    logoColor: '#fff', logoBg: '#000', logoText: 'DS', renewalType: 'Automatic',
    frequency: 'Monthly', usage: 'Medium', renewalDate: '2027-01-03', startDate: later, ...values,
});

describe('subscriptionThisMonth', () => {
    it.each<{ name: string; fields: Partial<Subscription>; count: number }>([
        { name: 'active today', fields: { startDate: today }, count: 1 },
        { name: 'active at its December start', fields: {}, count: 1 },
        { name: 'starts in January', fields: { startDate: '2027-01-01', renewalDate: later }, count: 0 },
        { name: 'cancelled today', fields: { startDate: today, endDate: today }, count: 0 },
        { name: 'paused today even if the pause ends before renewal', fields: {
            startDate: '2026-12-01', inactivePeriods: [{ startDate: today, endDate: later, reason: 'paused' }],
        }, count: 0 },
        { name: 'stops before its December start', fields: { endDate: '2026-12-18' }, count: 0 },
        { name: 'stops on its December start', fields: { endDate: later }, count: 0 },
        { name: 'paused at its December start', fields: {
            inactivePeriods: [{ startDate: '2026-12-15', endDate: '2026-12-21', reason: 'paused' }],
        }, count: 0 },
        { name: 'cancelled at its December start', fields: {
            inactivePeriods: [{ startDate: later, reason: 'cancelled' }],
        }, count: 0 },
        { name: 'pause ends on its December start', fields: {
            inactivePeriods: [{ startDate: '2026-12-15', endDate: later, reason: 'paused' }],
        }, count: 1 },
    ])('R1 counts a subscription that is $name as $count', ({ fields, count }) => {
        expect(subscriptionThisMonth([subscription(fields)], today).count).toBe(count);
    });

    it('R2 adds the December start to the monthly spend', () => {
        const active = subscription({ startDate: today, cost: 20 });
        const scheduled = subscription({ id: 'starts-later', cost: 10 });
        expect(subscriptionThisMonth([active, scheduled], today).monthlyTotal).toBe(30);
    });

    it('includes a saved subscription without a tracked start or history', () => {
        const legacy = subscription({ startDate: undefined });
        expect(subscriptionThisMonth([legacy], today)).toEqual({ monthlyTotal: 10, count: 1 });
    });

    it('normalizes weekly and yearly cost and keeps fractional cents for the annual projection', () => {
        const weekly = subscription({ startDate: today, cost: 15, frequency: 'Weekly' });
        const yearly = subscription({ id: 'yearly', startDate: today, cost: 120, frequency: 'Yearly' });
        expect(subscriptionThisMonth([weekly, yearly], today).monthlyTotal).toBe(75);
        const fractional = { ...weekly, cost: 10 };
        expect(subscriptionThisMonth([fractional], today).monthlyTotal * 12).toBe(520);
        expect(activeMonthlyTotal([fractional, subscription({ id: 'later' })], today)).toBe(43.33);
    });

    it.each([null, undefined])('returns zero for %s', subs => {
        expect(subscriptionThisMonth(subs, today)).toEqual({ monthlyTotal: 0, count: 0 });
        expect(activeMonthlyTotal(subs, today)).toBe(0);
    });
});
