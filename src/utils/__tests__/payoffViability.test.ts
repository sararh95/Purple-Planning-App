import { describe, it, expect } from 'vitest';
import { assessPayoff, generatePayoffPlan } from '../payoffUtils';
import type { Debt } from '../../types';

/**
 * Guards BL-O117 and BL-O130.
 *
 * Both were the same fact stated in two places: when the monthly payment is
 * below the monthly interest, the balance never falls and there is no finite
 * payoff. `generatePayoffPlan` already returned `[]` for it, but an empty array
 * is ambiguous — `DebtCard` also gets `[]` when it is simply not showing a plan
 * — so the screen that most needed a warning showed nothing at all, and the
 * simulator turned the 600-month cap into "INTEREST SAVED $10,091,441.04".
 *
 * `assessPayoff` is the single answer both screens now ask. These tests pin the
 * boundary and pin that the plan generator agrees with it.
 */

const card = (over: Partial<Debt> = {}): Debt => ({
    id: 'd1',
    name: 'Test Card',
    balance: 2000,
    rate: 19.99,
    minPayment: 25,
    type: 'credit_card',
    ...over
});

describe('assessPayoff', () => {
    it('reports the real-world case that started this: $2,000 at 19.99% paying $25', () => {
        const v = assessPayoff(card(), 0);
        expect(v.viable).toBe(false);
        expect(v.payment).toBe(25);            // max(target, minPayment)
        expect(v.monthlyInterest).toBeCloseTo(33.32, 2);
    });

    it('is viable once the payment clears the interest', () => {
        // 2% of the balance is $40 — the default this app now gives a card
        // added at onboarding, chosen precisely so it clears the $33.32.
        expect(assessPayoff(card({ minPayment: 40 }), 0).viable).toBe(true);
    });

    it('uses the larger of the target payment and the minimum', () => {
        const v = assessPayoff(card(), 500);
        expect(v.payment).toBe(500);
        expect(v.viable).toBe(true);
    });

    it('treats a 0% debt as always payable, however small the payment', () => {
        // No interest means the balance falls by the whole payment every month,
        // so there is always a finite plan. This is why the rate check is part
        // of the condition rather than being simplified away.
        const v = assessPayoff(card({ rate: 0, minPayment: 1 }), 0);
        expect(v.viable).toBe(true);
        expect(v.monthlyInterest).toBe(0);
    });

    it('is not viable when the payment exactly equals the interest', () => {
        // Paying precisely the interest leaves the balance unchanged forever.
        const balance = 1200;
        const rate = 12; // 1% a month → $12
        expect(assessPayoff(card({ balance, rate, minPayment: 12 }), 0).viable).toBe(false);
        expect(assessPayoff(card({ balance, rate, minPayment: 12.01 }), 0).viable).toBe(true);
    });
});

describe('generatePayoffPlan agrees with assessPayoff', () => {
    const cases: { label: string; debt: Debt; target: number }[] = [
        { label: 'under water', debt: card(), target: 0 },
        { label: 'just viable', debt: card({ minPayment: 40 }), target: 0 },
        { label: 'zero rate', debt: card({ rate: 0, minPayment: 1 }), target: 0 },
        { label: 'large payment', debt: card(), target: 500 },
        { label: 'interest exactly', debt: card({ balance: 1200, rate: 12, minPayment: 12 }), target: 0 }
    ];

    for (const { label, debt, target } of cases) {
        it(`${label}: an empty plan means, and only means, "not viable"`, () => {
            const plan = generatePayoffPlan(debt, target);
            expect(plan.length > 0).toBe(assessPayoff(debt, target).viable);
        });
    }

    it('still produces a finite schedule for a viable payment', () => {
        const plan = generatePayoffPlan(card(), 500);
        expect(plan.length).toBeGreaterThan(0);
        expect(plan[plan.length - 1].remainingBalance).toBeLessThanOrEqual(0.01);
    });
});

it('does not project repayment of an outstanding zero-interest debt with zero payments', () => {
    const debt = card({ balance: 1000, rate: 0, minPayment: 0 });
    expect(assessPayoff(debt, 0).viable).toBe(false);
    expect(generatePayoffPlan(debt, 0)).toEqual([]);
});