import { describe, expect, it } from 'vitest';
import { reconcileBnplPlanEdit } from '../bnplPlanEdit';
import { toFormInstallments, toStoredInstallments, type InstallmentFormRow } from '../bnplPlanForm';
import type { BNPLPlan } from '../../types';

const plan: BNPLPlan = { id: 'plan', merchant: 'Purchase', totalAmount: 200, remainingBalance: 100,
    frequency: 'monthly', startDate: '2026-09-01', status: 'active', installments: [
        { id: 'paid', amount: 100, dueDate: '2026-09-01', paidDate: '2026-09-02', status: 'paid' },
        { id: 'pending', amount: 100, dueDate: '2026-10-01', status: 'pending' }
    ] };

describe('BNPL plan edits', () => {
    it('preserves server settlement when an editor has stale pending status', () => {
        const stale = plan.installments.map(row => ({ ...row, status: 'pending' as const }));
        expect(reconcileBnplPlanEdit(plan, { installments: stale }).installments[0]).toEqual(plan.installments[0]);
    });
    it('refuses changes or deletion of settled installments', () => {
        expect(() => reconcileBnplPlanEdit(plan, { installments: plan.installments.slice(1) })).toThrow('cannot be changed');
        expect(() => reconcileBnplPlanEdit(plan, { installments: [{ ...plan.installments[0], amount: 150 }, plan.installments[1]] })).toThrow('cannot be changed');
    });
    it('derives remaining balance from the edited pending schedule in cents', () => {
        const edited = reconcileBnplPlanEdit(plan, { remainingBalance: 999, installments: [plan.installments[0], { ...plan.installments[1], amount: 125.25, dueDate: '2026-10-15' }] });
        expect(edited.remainingBalance).toBe(125.25);
        expect(edited.totalAmount).toBe(225.25);
        expect(edited.installments[1].originalDueDate).toBe('2026-10-01');
    });
    it('cannot reopen a refunded plan or manufacture a paid row', () => {
        expect(() => reconcileBnplPlanEdit({ ...plan, status: 'refunded' }, {})).toThrow('cannot be edited');
        expect(() => reconcileBnplPlanEdit(plan, { installments: [...plan.installments, { id: 'new', amount: 10, dueDate: '2026-11-01', status: 'paid' }] })).toThrow('payment entry');
    });
});

/**
 * B3, `BL-O143`: any plan edit, even a rename, reset `remainingBalance` to the
 * sum of the pending installments. The form also sends `remainingBalance`,
 * `totalAmount` and `status` copied from when it opened.
 *
 * `formSave` builds the payload exactly as `AddDebtModal.handlePlanSubmit` does
 * for an edit: the installments go through the form's own round trip, and the
 * money fields are the copy the form loaded.
 */
const drifted: BNPLPlan = { id: 'drift', merchant: 'Desk', totalAmount: 80, remainingBalance: 48,
    frequency: 'monthly', startDate: '2026-09-01', status: 'active', installments: [
        { id: 'one', amount: 24, dueDate: '2026-09-01', paidDate: '2026-09-01', status: 'paid', transactionIds: ['tx-one'] },
        { id: 'two', amount: 28, dueDate: '2026-10-01', status: 'pending' },
        { id: 'three', amount: 28, dueDate: '2026-11-01', originalDueDate: '2026-10-25', status: 'pending' }
    ] };

const formSave = (opened: BNPLPlan, edit: (rows: InstallmentFormRow[]) => void = () => {}, merchant = opened.merchant): Partial<BNPLPlan> => {
    const rows = toFormInstallments(opened.installments);
    edit(rows);
    const installments = toStoredInstallments(rows);
    return { id: opened.id, merchant, totalAmount: Math.round(installments.reduce((sum, row) => sum + row.amount, 0) * 100) / 100,
        remainingBalance: opened.remainingBalance, installments, frequency: opened.frequency, startDate: opened.startDate,
        status: opened.status || 'active', apr: opened.apr || 0 };
};

describe('B3: a plan edit that changes no installment keeps the stored money fields', () => {
    it('a rename keeps the stored remaining balance, total and status, though the pending sum differs', () => {
        const edited = reconcileBnplPlanEdit(drifted, formSave(drifted, undefined, 'Standing desk'));
        expect(edited.merchant).toBe('Standing desk');
        expect(edited.remainingBalance).toBe(48);
        expect(edited.totalAmount).toBe(80);
        expect(edited.status).toBe('active');
        expect(edited.installments).toEqual(drifted.installments);
    });
    it('takes the money fields from the stored plan, never from the form copy', () => {
        // The form opened before a payment landed, so its copy is stale.
        const opened: BNPLPlan = { ...drifted, remainingBalance: 76, installments: drifted.installments.map(row => ({ ...row, status: 'pending' as const })) };
        const edited = reconcileBnplPlanEdit(drifted, { ...formSave(opened, undefined, 'Standing desk'), totalAmount: 999, status: 'completed' });
        expect(edited.remainingBalance).toBe(48);
        expect(edited.totalAmount).toBe(80);
        expect(edited.status).toBe('active');
        expect(edited.installments[0]).toEqual(drifted.installments[0]);
    });
    it('an edit that sends no installments keeps the money fields too', () => {
        const edited = reconcileBnplPlanEdit(drifted, { merchant: 'Standing desk', remainingBalance: 56 });
        expect(edited.remainingBalance).toBe(48);
        expect(edited.installments).toEqual(drifted.installments);
    });
});

describe('B3: a schedule change', () => {
    it('is refused on a plan whose balance does not equal its pending installments', () => {
        expect(() => reconcileBnplPlanEdit(drifted, formSave(drifted, rows => { rows[1].amount = '30'; })))
            .toThrow("This plan's balance ($48.00) does not match its unpaid installments ($56.00)");
        expect(() => reconcileBnplPlanEdit(drifted, formSave(drifted, rows => { rows[2].dueDate = '2026-11-15'; })))
            .toThrow('does not match its unpaid installments');
    });
    it('on a plan with no drift derives the balance from the new schedule and still reaches 0 when fully paid', () => {
        const clean: BNPLPlan = { ...drifted, remainingBalance: 56 };
        const edited = reconcileBnplPlanEdit(clean, formSave(clean, rows => { rows[1].amount = '30'; }));
        expect(edited.remainingBalance).toBe(58);
        expect(edited.totalAmount).toBe(82);
        // The payment trigger takes each installment's amount off the balance.
        const left = edited.installments.filter(row => row.status === 'pending')
            .reduce((cents, row) => cents - Math.round(row.amount * 100), Math.round(edited.remainingBalance * 100));
        expect(left).toBe(0);
    });
});
