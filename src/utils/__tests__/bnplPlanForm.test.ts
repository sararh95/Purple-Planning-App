import { describe, it, expect } from 'vitest';
import { BNPLInstallment } from '../../types';
import { toFormInstallments, toStoredInstallments, InstallmentFormRow } from '../bnplPlanForm';

/**
 * BL-O106. The bug was a lossy round trip: load a plan into the edit form,
 * press Save without touching anything, and the paid installments came back
 * pending under brand-new ids.
 *
 * These tests pin the property that was violated, so the failure mode cannot
 * come back through a different route.
 */

const plan: BNPLInstallment[] = [
    { id: 'inst-a', dueDate: '2026-07-01', amount: 62.5, status: 'paid', paidDate: '2026-07-01' },
    { id: 'inst-b', dueDate: '2026-07-15', amount: 62.5, status: 'paid', paidDate: '2026-07-16' },
    { id: 'inst-c', dueDate: '2026-07-29', amount: 62.5, status: 'pending' },
    { id: 'inst-d', dueDate: '2026-08-12', amount: 62.5, status: 'pending' }
];

describe('BNPL plan form round trip', () => {
    it('preserves original due dates and cancelled history through edits', () => {
        const history: BNPLInstallment[] = [
            { id: 'moved', amount: 25, dueDate: '2026-09-20', originalDueDate: '2026-09-01', status: 'pending' },
            { id: 'cancelled', amount: 25, dueDate: '2026-09-15', status: 'cancelled' }
        ];
        expect(toStoredInstallments(toFormInstallments(history))).toEqual(history);
    });
    it('returns the plan unchanged when nothing is edited', () => {
        expect(toStoredInstallments(toFormInstallments(plan))).toEqual(plan);
    });

    it('keeps every installment id — the link to the transaction that paid it', () => {
        const out = toStoredInstallments(toFormInstallments(plan));
        expect(out.map(i => i.id)).toEqual(['inst-a', 'inst-b', 'inst-c', 'inst-d']);
    });

    it('does not un-pay a paid installment', () => {
        const out = toStoredInstallments(toFormInstallments(plan));
        expect(out.filter(i => i.status === 'paid')).toHaveLength(2);
        expect(out[0].paidDate).toBe('2026-07-01');
        // Deliberately different from its due date: the second was paid a day
        // late, and that is exactly the kind of detail the old path discarded.
        expect(out[1].paidDate).toBe('2026-07-16');
    });

    it('carries an edit to a pending row without disturbing the paid ones', () => {
        const rows = toFormInstallments(plan);
        rows[3] = { ...rows[3], amount: '80.00', dueDate: '2026-08-19' };

        const out = toStoredInstallments(rows);
        expect(out[3]).toEqual({
            id: 'inst-d',
            dueDate: '2026-08-19',
            amount: 80,
            status: 'pending',
            paidDate: undefined
        });
        expect(out.slice(0, 3)).toEqual(plan.slice(0, 3));
    });

    it('treats an unrecognised status as pending, never as paid', () => {
        // Plans written before the schema settled, or by a future writer: the
        // safe reading of "not explicitly paid" is that the money is still owed.
        const loose = [{ id: 'x', dueDate: '2026-07-01', amount: 10, status: undefined as never }];
        expect(toFormInstallments(loose)[0].status).toBe('pending');
    });

    it('leaves paidDate absent on a pending row rather than inventing one', () => {
        const rows: InstallmentFormRow[] = [
            { id: 'x', amount: '10.00', dueDate: '2026-07-01', status: 'pending' }
        ];
        expect(toStoredInstallments(rows)[0].paidDate).toBeUndefined();
    });
});
