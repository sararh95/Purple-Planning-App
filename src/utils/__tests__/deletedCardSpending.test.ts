import { describe, it, expect } from 'vitest';
import type { Debt, Transaction } from '../../types';
import { debtsForSpending, spendingTotals } from '../spendingTotals';
import { calculateRollover } from '../budgetLogic';
import { debtDeleteQuestion } from '../deleteQuestion';

const row = (values: Partial<Transaction>) => ({ id: 'row', type: 'expense', date: '2026-12-05', amount: 600, category: 'Food', description: 'Row', ...values }) as Transaction;
const rows = [
    row({ id: 'pay-in', type: 'income', amount: 1000, category: 'Job' }),
    row({ id: 'buy', sourceDebtId: 'visa' }),
    row({ id: 'pay', date: '2026-12-20', amount: 610, principalAmount: 600, linkedDebtId: 'visa' }),
];
const visa = { id: 'visa', type: 'credit_card' as const };
const loan = (id: string) => ({ id, type: 'loan' }) as Debt;

describe('payments of a deleted card (BL-O449)', () => {
    it('count the same after the card is deleted: spending, card principal and the carry', () => {
        for (const known of [debtsForSpending([visa], []), debtsForSpending([], [visa]), debtsForSpending([visa], [visa])]) {
            expect(known).toHaveLength(1);
            expect(spendingTotals(rows, known)).toEqual({ spending: 610, debtPayments: 600 });
            expect(calculateRollover(rows, '2027-01', [], known)).toBe(390);
        }
    });
    it('are spending when a live loan has the id of the note', () => {
        const known = debtsForSpending([loan('visa')], [visa]);
        expect(known).toEqual([loan('visa')]);
        expect(spendingTotals(rows, known).spending).toBe(1210);
    });
    it('of a deleted loan stay spending', () => {
        const paid = [row({ linkedDebtId: 'car', amount: 300 })];
        expect(spendingTotals(paid, debtsForSpending([loan('car')], [])).spending).toBe(300);
        expect(spendingTotals(paid, debtsForSpending([], [])).spending).toBe(300);
    });
    it('are named in the question for a card with payments, and only there', () => {
        const line = 'Its past payments still do not count as spending, except for interest.';
        expect(debtDeleteQuestion({ name: 'Visa', balance: 0 }, 2, null, 1).message).toContain(line);
        expect(debtDeleteQuestion({ name: 'Visa', balance: 600 }, 1, null, 0).message).not.toContain(line);
        expect(debtDeleteQuestion({ name: 'Car', balance: 0 }, 2, null).message).not.toContain(line);
    });
});
