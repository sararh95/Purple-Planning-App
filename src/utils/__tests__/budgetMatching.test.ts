import { describe, it, expect } from 'vitest';
import {
    normaliseCategory, monthKeyOf, budgetAppliesToMonth,
    transactionMatchesBudget, spendContribution, computeSpent
} from '../../../functions/src/budgetMatching';

/**
 * Pins THE rule for budget.spent (BL-O42, BL-O39, BL-O69, BL-O37).
 *
 * Three implementations disagreed, so the Budget page and the Dashboard could
 * show different numbers for the same month, and the nightly reconcile
 * manufactured drift rather than healing it. These tests fix the three axes they
 * disagreed on: case, description matching, and whether income subtracts.
 */

const tx = (o: any) => ({ category: 'Groceries', amount: 10, type: 'expense', date: '2026-08-05', ...o });

describe('the three axes the writers disagreed on', () => {
    it('matches case-INSENSITIVELY (the trigger was case-sensitive)', () => {
        expect(transactionMatchesBudget(tx({ category: 'groceries' }), { category: 'Groceries' })).toBe(true);
        expect(transactionMatchesBudget(tx({ category: 'GROCERIES' }), { category: 'groceries' })).toBe(true);
        expect(transactionMatchesBudget(tx({ category: ' Groceries ' }), { category: 'Groceries' })).toBe(true);
    });

    it('does NOT match on description (the reconcile did, and double-counted)', () => {
        // Categorised Entertainment, described Netflix. Under the old reconcile
        // this landed in BOTH budgets, so the sum of spent exceeded reality.
        const t = tx({ category: 'Entertainment', description: 'Netflix' });
        expect(transactionMatchesBudget(t, { category: 'Entertainment' })).toBe(true);
        expect(transactionMatchesBudget(t, { category: 'Netflix' })).toBe(false);
    });

    it('subtracts income (the trigger never saw it at all)', () => {
        expect(spendContribution(tx({ type: 'expense', amount: 40 }))).toBe(40);
        expect(spendContribution(tx({ type: 'income', amount: 40 }))).toBe(-40);
        expect(spendContribution(tx({ type: 'transfer', amount: 40 }))).toBe(0);
    });
});

describe('month key (BL-O37)', () => {
    it('reads the month from the string, not from a Date', () => {
        // `new Date('2026-08-01')` + local getters puts this in July west of UTC.
        expect(monthKeyOf('2026-08-01')).toBe('2026-08');
        expect(monthKeyOf('2026-12-31')).toBe('2026-12');
        expect(monthKeyOf('2027-01-01')).toBe('2027-01');
    });
});

describe('which budgets a month applies to', () => {
    it('includes global budgets, which have no month', () => {
        expect(budgetAppliesToMonth({ category: 'X' }, '2026-08')).toBe(true);
        expect(budgetAppliesToMonth({ category: 'X', month: null }, '2026-08')).toBe(true);
    });
    it('includes the matching month and excludes others', () => {
        expect(budgetAppliesToMonth({ category: 'X', month: '2026-08' }, '2026-08')).toBe(true);
        expect(budgetAppliesToMonth({ category: 'X', month: '2026-07' }, '2026-08')).toBe(false);
    });
});

describe('computeSpent', () => {
    const budget = { category: 'Groceries', month: '2026-08' };

    it('adds expenses and subtracts income in the same category', () => {
        const txs = [tx({ amount: 100 }), tx({ amount: 30 }), tx({ amount: 20, type: 'income' })];
        expect(computeSpent(txs, budget, '2026-08')).toBe(110);
    });

    it('can go NEGATIVE when a refund exceeds the spending', () => {
        // This is why budgetSchema.spent has no .min(0) — BL-O59, where that
        // constraint made such a budget impossible to edit.
        const txs = [tx({ amount: 10 }), tx({ amount: 50, type: 'income' })];
        expect(computeSpent(txs, budget, '2026-08')).toBe(-40);
    });

    it('ignores other categories and transfers', () => {
        const txs = [tx({ category: 'Rent', amount: 900 }), tx({ type: 'transfer', amount: 500 })];
        expect(computeSpent(txs, budget, '2026-08')).toBe(0);
    });

    it('returns 0 for a budget belonging to another month', () => {
        expect(computeSpent([tx({ amount: 100 })], { category: 'Groceries', month: '2026-07' }, '2026-08')).toBe(0);
    });

    it('counts toward a global budget', () => {
        expect(computeSpent([tx({ amount: 100 })], { category: 'Groceries' }, '2026-08')).toBe(100);
    });

    it('is empty-safe', () => {
        expect(computeSpent([], budget, '2026-08')).toBe(0);
        expect(transactionMatchesBudget(tx({}), { category: undefined })).toBe(false);
    });
});

describe('normaliseCategory', () => {
    it('survives null and undefined', () => {
        expect(normaliseCategory(undefined)).toBe('');
        expect(normaliseCategory(null)).toBe('');
    });
});
