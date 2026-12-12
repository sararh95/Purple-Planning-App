import { describe, it, expect } from 'vitest';
import { matchSubscriptionPayments, upcomingSubscriptionBills } from '../subscriptionMatching';
import { Transaction } from '../../types';

/**
 * Guards BL-O16. This matching decides whether a subscription shows as paid on
 * the calendar and whether it counts toward the obligations total. It was
 * refactored with its semantics preserved "by inspection only" — the failure
 * mode being a quiet, plausible-looking wrong answer that nobody reports.
 */

const tx = (over: Partial<Transaction>): Transaction => ({
    id: 't', date: '2026-08-05', amount: 12, description: 'Streamly',
    category: 'Entertainment', type: 'expense', ...over
} as Transaction);

const SUB = { name: 'Streamly', cost: 12 };

describe('explicit links (priority A)', () => {
    it('settles the occurrence it names, whatever its own date', () => {
        // A payment logged late still settles the occurrence it was meant for.
        const linked = [tx({ id: 'a', date: '2026-09-20', linkedSubscriptionDate: '2026-08-05' })];
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], linked, []);
        expect(m.isPaid).toBe(true);
        expect(m.matchedPayment?.id).toBe('a');
    });

    it('does not settle an occurrence it does not name', () => {
        const linked = [tx({ id: 'a', linkedSubscriptionDate: '2026-08-05' })];
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-19'], linked, []);
        expect(m.isPaid).toBe(false);
    });

    it('ignores a link belonging to a different subscription', () => {
        const linked = [tx({ id: 'a', description: 'Gym', linkedSubscriptionDate: '2026-08-05' })];
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], linked, []);
        expect(m.isPaid).toBe(false);
    });
});

describe('heuristic candidates (priority B)', () => {
    it('matches on name and a close amount', () => {
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], [], [tx({ id: 'c' })]);
        expect(m.isPaid).toBe(true);
        expect(m.matchedPayment?.id).toBe('c');
    });

    it('rejects an amount outside the tolerance', () => {
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], [], [tx({ amount: 40 })]);
        expect(m.isPaid).toBe(false);
    });

    it('accepts a near-miss amount inside the tolerance', () => {
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], [], [tx({ amount: 20 })]);
        expect(m.isPaid).toBe(true);
    });

    it('matches a description that merely CONTAINS the name', () => {
        const [m] = matchSubscriptionPayments(SUB, ['2026-08-05'], [], [tx({ description: 'STREAMLY.COM monthly' })]);
        expect(m.isPaid).toBe(true);
    });
});

describe('consumption — the part most likely to regress silently', () => {
    it('uses each candidate ONCE, so two charges need two payments', () => {
        const dates = ['2026-08-05', '2026-08-19'];
        const ms = matchSubscriptionPayments(SUB, dates, [], [tx({ id: 'c1' })]);
        expect(ms[0].isPaid).toBe(true);
        expect(ms[1].isPaid).toBe(false); // only one payment exists
    });

    it('pays both when both payments exist', () => {
        const ms = matchSubscriptionPayments(SUB, ['2026-08-05', '2026-08-19'], [],
            [tx({ id: 'c1', date: '2026-08-06' }), tx({ id: 'c2', date: '2026-08-20' })]);
        expect(ms.map(m => m.isPaid)).toEqual([true, true]);
    });

    it('consumes candidates in date order, not array order', () => {
        const ms = matchSubscriptionPayments(SUB, ['2026-08-05', '2026-08-19'], [],
            [tx({ id: 'late', date: '2026-08-20' }), tx({ id: 'early', date: '2026-08-06' })]);
        expect(ms[0].matchedPayment?.id).toBe('early');
        expect(ms[1].matchedPayment?.id).toBe('late');
    });

    it('does not mutate the caller\'s arrays', () => {
        const window = [tx({ id: 'c1' })];
        matchSubscriptionPayments(SUB, ['2026-08-05', '2026-08-19'], [], window);
        expect(window).toHaveLength(1);
    });

    it('an explicit link does not consume a heuristic candidate', () => {
        // The linked payment settles the 5th; the loose one must still be
        // available for the 19th.
        const linked = [tx({ id: 'L', linkedSubscriptionDate: '2026-08-05' })];
        const window = [tx({ id: 'c1', date: '2026-08-20' })];
        const ms = matchSubscriptionPayments(SUB, ['2026-08-05', '2026-08-19'], linked, window);
        expect(ms[0].matchedPayment?.id).toBe('L');
        expect(ms[1].matchedPayment?.id).toBe('c1');
    });
});

describe('edges', () => {
    it('returns nothing for no projected dates', () => {
        expect(matchSubscriptionPayments(SUB, [], [], [tx({})])).toEqual([]);
    });

    it('marks everything unpaid when there are no payments at all', () => {
        const ms = matchSubscriptionPayments(SUB, ['2026-08-05', '2026-08-19'], [], []);
        expect(ms.every(m => !m.isPaid)).toBe(true);
    });

    it('is case-insensitive on the name', () => {
        const [m] = matchSubscriptionPayments({ name: 'StReAmLy', cost: 12 }, ['2026-08-05'], [], [tx({ description: 'streamly' })]);
        expect(m.isPaid).toBe(true);
    });
});


describe('stable links and remaining amounts', () => {
    it('keeps a partial linked payment partial after renaming the subscription', () => {
        const sub = { id: 'stream', name: 'Renamed', cost: 12 };
        const result = matchSubscriptionPayments(sub, ['2026-08-05'], [tx({ linkedSubscriptionId: 'stream', linkedSubscriptionDate: '2026-08-05', amount: 5 })], [], [sub]);
        expect(result[0]).toMatchObject({ isPaid: false, paidAmount: 5, remaining: 7 });
    });
    it('sums partial payments without crediting a different same-name subscription', () => {
        const sub = { id: 'one', name: 'Streamly', cost: 12 }, other = { ...sub, id: 'two' };
        const payments = [tx({ id: 'a', linkedSubscriptionId: 'one', linkedSubscriptionDate: '2026-08-05', amount: 5 }), tx({ id: 'b', linkedSubscriptionId: 'one', linkedSubscriptionDate: '2026-08-05', amount: 7 })];
        expect(matchSubscriptionPayments(sub, ['2026-08-05'], payments, [], [sub, other])[0]).toMatchObject({ isPaid: true, paidAmount: 12, remaining: 0 });
        expect(matchSubscriptionPayments(other, ['2026-08-05'], payments, [], [sub, other])[0].isPaid).toBe(false);
    });
    it('does not guess between ambiguous legacy names or unrelated debt payments', () => {
        const sub = { id: 'one', name: 'Streamly', cost: 12 }, other = { ...sub, id: 'two' };
        expect(matchSubscriptionPayments(sub, ['2026-08-05'], [tx({ linkedSubscriptionDate: '2026-08-05' })], [], [sub, other])[0].isPaid).toBe(false);
        expect(matchSubscriptionPayments(sub, ['2026-08-05'], [], [tx({ linkedDebtId: 'loan' })], [sub])[0].isPaid).toBe(false);
    });
    it('does not reuse an unlinked payment in a later month', () => {
        expect(matchSubscriptionPayments(SUB, ['2026-09-05'], [], [tx({ date: '2026-08-05' })])[0].isPaid).toBe(false);
    });
});


it('upcoming bills use weekly dates, future starts, pause gaps and remaining amounts', () => {
    const subs: any[] = [
        { id: 'weekly', name: 'Weekly', cost: 10, frequency: 'Weekly', renewalDate: '2026-09-22', startDate: '2026-09-22' },
        { id: 'future', name: 'Future', cost: 20, frequency: 'Monthly', renewalDate: '2026-10-03', startDate: '2026-10-03' },
        { id: 'paused', name: 'Paused', cost: 30, frequency: 'Monthly', renewalDate: '2026-09-25', inactivePeriods: [{ startDate: '2026-09-01', reason: 'paused' }] }
    ];
    const bills = upcomingSubscriptionBills(subs, [tx({ linkedSubscriptionId: 'weekly', linkedSubscriptionDate: '2026-09-22', amount: 6 })], new Date(2026, 8, 22));
    expect(bills[0]).toMatchObject({ cost: 4, daysUntil: 0 });
    expect(bills.find(b => b.projectedDate === '2026-09-29')).toMatchObject({ cost: 10, daysUntil: 7 });
    expect(bills.find(b => b.name === 'Future')).toMatchObject({ cost: 20, daysUntil: 11 });
    expect(bills.some(b => b.name === 'Paused')).toBe(false);
});
