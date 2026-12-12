import { expect, it } from 'vitest';
import { upcomingDebtBills } from '../upcomingDebtBills';
import type { Debt, Transaction, BNPLPlan } from '../../types';
const debt: Debt = { id: 'loan', name: 'Loan', type: 'loan', balance: 500, minPayment: 150, rate: 0, dueDate: 15 };
const payment: Transaction = { id: 'p', amount: 175, linkedDebtId: 'loan', type: 'expense', date: '2026-09-01', category: 'Debt', description: 'Payment' };
it('omits credit, settled and paid debts, and bills only the partial remainder', () => {
    expect(upcomingDebtBills([{ ...debt, balance: -60, type: 'credit_card' }], [], [], new Date(2026, 8, 14))).toEqual([]);
    expect(upcomingDebtBills([debt], [payment], [], new Date(2026, 8, 14))).toEqual([]);
    expect(upcomingDebtBills([debt], [{ ...payment, amount: 75 }], [], new Date(2026, 8, 14))).toMatchObject([{ minPayment: 75, daysUntil: 1 }]);
});
it('uses dated weekly occurrences without requiring a monthly due day', () => {
    const rows = upcomingDebtBills([{ ...debt, dueDate: undefined, frequency: 'weekly', startDate: '2026-09-01', minPayment: 50 }], [{ ...payment, amount: 75 }], [], new Date(2026, 8, 14));
    expect(rows[0]).toMatchObject({ minPayment: 25, daysUntil: -6 });
    expect(rows[1]).toMatchObject({ minPayment: 50, daysUntil: 1 });
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
});
it('uses pending BNPL installments and settled V2 history suppresses embedded fallback', () => {
    const plan = { id: 'plan', debtId: 'loan', merchant: 'Purchase', status: 'active', installments: [{ id: 'i', amount: 130, dueDate: '2026-09-15', status: 'pending' }] } as BNPLPlan;
    const provider = { ...debt, type: 'bnpl', bnplPlans: [plan] } as Debt;
    expect(upcomingDebtBills([provider], [], [plan], new Date(2026, 8, 14))).toMatchObject([{ minPayment: 130, daysUntil: 1 }]);
    expect(upcomingDebtBills([provider], [], [{ ...plan, status: 'completed' }], new Date(2026, 8, 14))).toEqual([]);
});
it('keeps current arrears distinct from the next month and clamps short-month dates', () => {
    const rows = upcomingDebtBills([{ ...debt, dueDate: 31 }], [], [], new Date(2026, 1, 28));
    expect(rows).toMatchObject([{ daysUntil: 0, minPayment: 150 }]);
    const both = upcomingDebtBills([debt], [], [], new Date(2026, 8, 30));
    expect(both.map(row => row.daysUntil)).toEqual([-15, 15]);
    expect(new Set(both.map(row => row.id)).size).toBe(2);
});
