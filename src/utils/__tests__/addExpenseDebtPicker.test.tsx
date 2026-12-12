import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Debt, Transaction } from '../../types';

/**
 * B5, `BL-O139`: the Debt tab of Add Expense greys out a debt it thinks is
 * already paid this month. It had its own copy of the old name guess (any row
 * whose description names the debt, within $100 of the minimum, any type), so a
 * fee CHARGED to the card greyed the card out as paid.
 */
const finance = vi.hoisted(() => ({
    budgets: [], subscriptions: [], incomeSources: [], accounts: [], allBNPLPlans: [] as unknown[],
    debts: [] as unknown[], transactions: [] as unknown[],
    logIncome: async () => ({ ok: true }), addTransaction: async () => ({ ok: true }), payBNPLInstallment: async () => ({ ok: true }),
    refreshBudgetSpend: () => undefined, isMonthLocked: () => false
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));
// The real shell portals into document.body. The picker inside it is under test.
vi.mock('../../components/modals/Modal', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import { AddExpenseModal } from '../../components/AddExpenseModal';

const amex: Debt = { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, minPayment: 25, rate: 20 };
// What Add Expense writes for an expense with Paid From = the card.
const fee: Transaction = { id: 'fee', date: '2026-08-10', amount: 30, description: 'Amex annual fee', category: 'General', type: 'expense', isRecurring: false, sourceDebtId: 'amex' };

function amexTile(transactions: Transaction[]) {
    finance.debts = [amex];
    finance.transactions = transactions;
    finance.allBNPLPlans = [];
    const html = renderToStaticMarkup(<AddExpenseModal onSave={() => undefined} onCancel={() => undefined} allowedTabs={['debt']} />);
    const tile = html.split('<button').find(part => part.includes('>Amex</p>'));
    expect(tile).toBeTruthy();
    return tile!;
}

describe('Add Expense debt picker: paid this month (B5, BL-O139)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 15)); });
    afterEach(() => { vi.useRealTimers(); });

    it('does not grey out a card because of a purchase charged to it', () => {
        expect(amexTile([fee])).not.toContain('grayscale');
    });

    it('still greys out a card with a linked payment this month', () => {
        expect(amexTile([{ ...fee, id: 'pay', description: 'Payment for Amex', category: 'Amex', amount: 25, sourceDebtId: undefined, linkedDebtId: 'amex' }])).toContain('grayscale');
    });
});

/**
 * H4, `BL-O149`: the same tile treated ANY linked payment as paid, whatever the
 * amount. A $10 payment against a $25 minimum greyed the card out with a green
 * check, while the debt card itself says "Partly Paid" with $15 left (BL-O111).
 */
describe('Add Expense debt picker: a part payment is not paid (H4, BL-O149)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 15)); });
    afterEach(() => { vi.useRealTimers(); });

    // What Add Expense writes for a $10 payment on the Debt tab.
    const part: Transaction = { id: 'part', date: '2026-08-10', amount: 10, principalAmount: 10, description: 'Payment for Amex', category: 'Amex', type: 'expense', isRecurring: false, linkedDebtId: 'amex' };

    it('does not show a $10 payment against a $25 minimum as paid', () => {
        const tile = amexTile([part]);
        expect(tile).not.toContain('grayscale');
        expect(tile).not.toContain('bg-emerald-500/20');
    });

    it('shows it paid once the payments add up to the minimum', () => {
        const tile = amexTile([part, { ...part, id: 'rest', date: '2026-08-12', amount: 15, principalAmount: 15 }]);
        expect(tile).toContain('grayscale');
        expect(tile).toContain('bg-emerald-500/20');
    });
});

/**
 * H12, `BL-O190`: a BNPL provider's tile showed the green paid check while an
 * installment was still due this month. The server sets the provider's
 * `minPayment` to what is still pending (`functions/src/bnplAggregation.ts`), so
 * after one $25 installment of two, the minimum is the $25 still owed, and
 * `paymentStatusFor` compares the $25 paid with it and says `paid`.
 */
describe('Add Expense debt picker: a BNPL provider with an installment still due is not paid (H12, BL-O190)', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 15)); });
    afterEach(() => { vi.useRealTimers(); });

    type Row = { id: string; amount: number; dueDate: string; status: 'pending' | 'paid' };
    const plan = (installments: Row[]) => ({ id: 'plan', debtId: 'klarna', merchant: 'Desk', status: 'active', frequency: 'bi-weekly', startDate: installments[0].dueDate, apr: 0,
        totalAmount: installments.reduce((sum, row) => sum + row.amount, 0),
        remainingBalance: installments.filter(row => row.status === 'pending').reduce((sum, row) => sum + row.amount, 0), installments });
    // What Pay on an installment saves (`payBNPLInstallment`).
    const paid = (installmentId: string, date: string): Transaction => ({ id: `bnpl_${installmentId}`, date, amount: 25, description: 'BNPL Payment: Desk', category: 'Debt',
        type: 'expense', isRecurring: false, linkedDebtId: 'klarna', linkedPlanId: 'plan', linkedInstallmentId: installmentId });

    /** The Klarna tile, with the provider figures the server would hold. */
    function klarnaTile(provider: { balance: number; minPayment: number }, plans: unknown[], transactions: Transaction[]) {
        finance.debts = [{ id: 'klarna', name: 'Klarna', type: 'bnpl', rate: 0, ...provider } satisfies Debt];
        finance.allBNPLPlans = plans;
        finance.transactions = transactions;
        const html = renderToStaticMarkup(<AddExpenseModal onSave={() => undefined} onCancel={() => undefined} allowedTabs={['debt']} />);
        const tile = html.split('<button').find(part => part.includes('>Klarna</p>'));
        expect(tile).toBeTruthy();
        return tile!;
    }
    const greyedWithCheck = (tile: string) => tile.includes('grayscale') && tile.includes('bg-emerald-500/20');

    it('is not paid after the first of two installments due this month', () => {
        // A $50 plan, two $25 installments this month. The first is paid, so the server holds 25 / 25.
        const tile = klarnaTile({ balance: 25, minPayment: 25 },
            [plan([{ id: 'i1', amount: 25, dueDate: '2026-08-05', status: 'paid' }, { id: 'i2', amount: 25, dueDate: '2026-08-19', status: 'pending' }])],
            [paid('i1', '2026-08-05')]);
        expect(tile).not.toContain('grayscale');
        expect(tile).not.toContain('bg-emerald-500/20');
    });

    it('is not paid while an installment from last month is still pending', () => {
        // Overdue counts as owed now (DEBT_SPEC C3). The server's minimum is that $25.
        const tile = klarnaTile({ balance: 50, minPayment: 25 },
            [plan([{ id: 'i0', amount: 25, dueDate: '2026-07-22', status: 'pending' }, { id: 'i1', amount: 25, dueDate: '2026-08-05', status: 'paid' },
                { id: 'i2', amount: 25, dueDate: '2026-09-02', status: 'pending' }])],
            [paid('i1', '2026-08-05')]);
        expect(greyedWithCheck(tile)).toBe(false);
    });

    it('shows the check once the second payment clears this month', () => {
        // Both August installments paid; one left in September. The server holds 25 / 0.
        const tile = klarnaTile({ balance: 25, minPayment: 0 },
            [plan([{ id: 'i1', amount: 25, dueDate: '2026-08-05', status: 'paid' }, { id: 'i2', amount: 25, dueDate: '2026-08-19', status: 'paid' },
                { id: 'i3', amount: 25, dueDate: '2026-09-02', status: 'pending' }])],
            [paid('i1', '2026-08-05'), paid('i2', '2026-08-12')]);
        expect(greyedWithCheck(tile)).toBe(true);
    });

    it('falls back to the payment rule when the form has no plan for the provider', () => {
        // No active plan document (an old embedded-only provider, or a finished plan): as before H12.
        expect(greyedWithCheck(klarnaTile({ balance: 25, minPayment: 25 }, [], [paid('i1', '2026-08-05')]))).toBe(true);
    });
});
