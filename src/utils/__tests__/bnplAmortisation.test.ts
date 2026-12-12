import { describe, it, expect } from 'vitest';
import { amortiseBnpl, periodsPerYear } from '../bnplAmortisation';

/**
 * Spec `C6` / `BL-O118` — interest-bearing BNPL plans.
 *
 * The property that matters most is not any single figure: it is that
 * `Σ amounts === totalPayable` exactly, in cents. The plan's opening
 * `remainingBalance` is set to `totalPayable`, and `onTransactionWrite`
 * decrements it by each payment as it is made — so a schedule that does not sum
 * exactly leaves a plan that can never reach zero, or one that completes early.
 * Nearly every test here checks that alongside whatever else it is checking.
 */

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe('periodsPerYear', () => {
    it('compounds at the plan\'s own frequency, not monthly', () => {
        expect(periodsPerYear('weekly')).toBe(52);
        expect(periodsPerYear('bi-weekly')).toBe(26);
        expect(periodsPerYear('monthly')).toBe(12);
    });
});

describe('amortiseBnpl', () => {
    it('is an even split at 0%, exactly as before', () => {
        const s = amortiseBnpl(400, 0, 4, 'bi-weekly');
        expect(s.amounts).toEqual([100, 100, 100, 100]);
        expect(s.totalPayable).toBe(400);
        expect(s.totalInterest).toBe(0);
    });

    it('puts the cents remainder on the last payment at 0%', () => {
        // $100 over 3 is 33.33, 33.33, 33.34 — never 33.33 × 3 = 99.99.
        const s = amortiseBnpl(100, 0, 3, 'monthly');
        expect(s.amounts).toEqual([33.33, 33.33, 33.34]);
        expect(sum(s.amounts)).toBe(100);
        expect(s.totalPayable).toBe(100);
    });

    it('charges interest when apr > 0', () => {
        // The spec's own check: total cost exceeds the price of the item.
        const s = amortiseBnpl(1200, 15, 12, 'monthly');
        // The figure a lender would quote for this plan.
        expect(s.amounts[0]).toBe(108.31);
        expect(s.totalPayable).toBeGreaterThan(1200);
        expect(s.totalInterest).toBeCloseTo(s.totalPayable - 1200, 2);
        expect(sum(s.amounts)).toBe(s.totalPayable);
        // 15% over a year on a declining balance is roughly half the headline
        // rate on the original sum — about $99, not about $180.
        expect(s.totalInterest).toBeGreaterThan(80);
        expect(s.totalInterest).toBeLessThan(120);
    });

    it('sums exactly, whatever the shape', () => {
        // The property the cascade depends on, swept over awkward inputs.
        const cases: [number, number, number, 'weekly' | 'bi-weekly' | 'monthly'][] = [
            [499.99, 9.99, 4, 'bi-weekly'],
            [1234.56, 23.9, 7, 'weekly'],
            [50, 29.99, 3, 'monthly'],
            [10000, 5, 60, 'monthly'],
            [0.03, 15, 3, 'monthly'],
            [999, 0, 5, 'weekly']
        ];
        for (const [p, apr, n, freq] of cases) {
            const s = amortiseBnpl(p, apr, n, freq);
            const label = `${p} @ ${apr}% × ${n} ${freq}`;
            expect(sum(s.amounts), label).toBe(s.totalPayable);
            expect(s.amounts, label).toHaveLength(n);
            expect(s.totalInterest).toBeCloseTo(s.totalPayable - p, 2);
            // `bnplInstallmentSchema` rejects a non-positive amount, so a
            // schedule containing one could not be saved at all.
            expect(s.amounts.every(a => a >= 0), label).toBe(true);
        }
    });

    it('compounds a bi-weekly plan 26 times a year, not 12', () => {
        // Same APR, same count, different period → different cost. If the
        // frequency were ignored these would be equal.
        const biweekly = amortiseBnpl(1000, 20, 12, 'bi-weekly');
        const monthly = amortiseBnpl(1000, 20, 12, 'monthly');
        expect(biweekly.totalInterest).toBeLessThan(monthly.totalInterest);
        expect(biweekly.totalInterest).toBeGreaterThan(0);
    });

    it('costs more the longer the plan runs', () => {
        const short = amortiseBnpl(1000, 18, 6, 'monthly');
        const long = amortiseBnpl(1000, 18, 24, 'monthly');
        expect(long.totalInterest).toBeGreaterThan(short.totalInterest);
    });

    it('handles a single-installment plan', () => {
        const s = amortiseBnpl(250, 12, 1, 'monthly');
        expect(s.amounts).toHaveLength(1);
        expect(sum(s.amounts)).toBe(s.totalPayable);
        // One period of interest, and nothing more.
        expect(s.totalPayable).toBeCloseTo(250 * (1 + 0.12 / 12), 2);
    });

    it('survives nonsense rather than producing NaN', () => {
        expect(amortiseBnpl(0, 15, 4, 'monthly')).toEqual({ amounts: [0, 0, 0, 0], totalPayable: 0, totalInterest: 0 });
        expect(amortiseBnpl(100, 0, 0, 'monthly').amounts).toHaveLength(1);
        const neg = amortiseBnpl(-100, -5, 4, 'monthly');
        expect(neg.amounts.every(a => Number.isFinite(a))).toBe(true);
        const nan = amortiseBnpl(NaN as number, NaN as number, 4, 'monthly');
        expect(nan.amounts.every(a => Number.isFinite(a))).toBe(true);
    });
});
