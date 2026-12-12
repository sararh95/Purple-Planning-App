import { expect, it } from 'vitest';
import { budgetDebtAllocations } from '../budgetDebtAllocations';
import type { BNPLPlan, Debt, Transaction } from '../../types';

const debt: Debt = { id: 'loan', name: 'Weekly loan', type: 'loan', rate: 0, balance: 1000, minPayment: 50, frequency: 'weekly', startDate: '2026-09-01' };
it('shares weekly obligations, target top-ups and linked partial payments', () => {
    const payment: Transaction = { id: 'p', linkedDebtId: 'loan', type: 'expense', category: 'Debt', description: 'Payment', date: '2026-09-10', amount: 75 };
    expect(budgetDebtAllocations([{ ...debt, targetPayment: 300 }], [payment], [], '2026-09', [])[0].budget).toMatchObject({ limit: 300, spent: 75 });
});
it('does not invent future or deferred obligations or negative credit allocations', () => {
    expect(budgetDebtAllocations([{ ...debt, startDate: '2027-01-01' }, { ...debt, balance: -50 },
        { ...debt, studentLoanDetails: { status: 'in_school' } } as Debt], [], [], '2026-09', []).map(row => row.budget.limit)).toEqual([0, 0, 0]);
});
it('uses completed V2 history over stale embedded plans and ignores cancelled installments', () => {
    const plan = { id: 'p', debtId: debt.id, merchant: 'Purchase', status: 'completed', installments: [
        { id: 'i', amount: 40, dueDate: '2026-09-01', status: 'paid' }, { id: 'c', amount: 60, dueDate: '2026-09-02', status: 'cancelled' }
    ] } as BNPLPlan;
    const provider = { ...debt, type: 'bnpl', bnplPlans: [{ ...plan, status: 'active' }] } as Debt;
    expect(budgetDebtAllocations([provider], [], [plan], '2026-09', [])[0].budget).toMatchObject({ limit: 40, spent: 40 });
    expect(budgetDebtAllocations([provider], [], [{ ...plan, status: 'refunded' }], '2026-09', [])[0].budget.limit).toBe(0);
});
it('a manual category replaces only its matching derived allocation', () => {
    const rows = budgetDebtAllocations([debt, { ...debt, id: 'other', name: 'Other' }], [], [], '2026-09', [{ category: ' weekly LOAN ', type: 'debt', limit: 300, spent: 0 }]);
    expect(rows.map(row => row.budget.category)).toEqual(['Other']);
});
