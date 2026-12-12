import { describe, it, expect } from 'vitest';
import { computeIncomeWindow } from '../incomeWindow';

/**
 * Guards BL-O43. The two assertions that matter are the ones that fail against
 * the old inline version:
 *   - the window must follow the month being budgeted, not today
 *   - a genuine zero-income month must reach "Lowest"
 */

const income = (date: string, amount: number, category = 'Salary') =>
    ({ date, amount, type: 'income', category });
const expense = (date: string, amount: number) =>
    ({ date, amount, type: 'expense', category: 'Food' });

const AUG = new Date(2026, 7, 1);  // 2026-08
const JUN = new Date(2026, 5, 1);  // 2026-06

describe('computeIncomeWindow', () => {
    it('returns zeroes when nothing is tracked', () => {
        expect(computeIncomeWindow([], AUG)).toEqual({ totals: [], average: 0, lowest: 0 });
    });

    it('ignores months before the user started tracking', () => {
        // One month of history: the other eleven are unknown, not zero.
        const r = computeIncomeWindow([income('2026-08-05', 3000)], AUG);
        expect(r.totals).toEqual([3000]);
        expect(r.average).toBe(3000);
        expect(r.lowest).toBe(3000);
    });

    it('counts a genuine zero-income month once tracking has started', () => {
        // THE REGRESSION. July has an expense but no income — the user was
        // tracking and earned nothing. The old code filtered `m > 0`, so July
        // vanished: average read 3000 and lowest read 3000, both flattering.
        const r = computeIncomeWindow(
            [income('2026-06-05', 3000), expense('2026-07-09', 40), income('2026-08-05', 3000)],
            AUG
        );
        expect(r.totals).toEqual([3000, 0, 3000]);
        expect(r.average).toBe(2000);
        expect(r.lowest).toBe(0);
    });

    it('follows the month being budgeted, not today', () => {
        // THE OTHER REGRESSION. Anchored at June, August must not be in view.
        const txs = [income('2026-06-05', 1000), income('2026-07-05', 2000), income('2026-08-05', 9000)];
        const june = computeIncomeWindow(txs, JUN);
        expect(june.totals).toEqual([1000]);
        expect(june.average).toBe(1000);

        const aug = computeIncomeWindow(txs, AUG);
        expect(aug.totals).toEqual([1000, 2000, 9000]);
        expect(aug.average).toBe(4000);
    });

    it('excludes Emergency Dip, which is savings withdrawn rather than income', () => {
        const r = computeIncomeWindow(
            [income('2026-08-05', 2000), income('2026-08-20', 500, 'Emergency Dip')],
            AUG
        );
        expect(r.totals).toEqual([2000]);
    });

    it('keeps the window to the requested length', () => {
        const txs = Array.from({ length: 18 }, (_, i) => {
            const m = String((i % 12) + 1).padStart(2, '0');
            const y = 2025 + Math.floor(i / 12);
            return income(`${y}-${m}-10`, 100);
        });
        expect(computeIncomeWindow(txs, AUG, 12).totals.length).toBeLessThanOrEqual(12);
        expect(computeIncomeWindow(txs, AUG, 3).totals.length).toBeLessThanOrEqual(3);
    });

    it('orders totals oldest first', () => {
        const r = computeIncomeWindow(
            [income('2026-06-05', 1), income('2026-07-05', 2), income('2026-08-05', 3)],
            AUG
        );
        expect(r.totals).toEqual([1, 2, 3]);
    });

    it('survives malformed rows', () => {
        const r = computeIncomeWindow(
            [income('2026-08-05', 3000), { date: null, amount: 5, type: 'income' }, { date: 'nope', amount: 5, type: 'income' }],
            AUG
        );
        expect(r.average).toBe(3000);
    });
});
