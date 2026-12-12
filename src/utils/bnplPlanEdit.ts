import type { BNPLInstallment, BNPLPlan } from '../types';

/** A plan edit the app refuses. Its message is written for the person saving. */
export class BnplPlanEditError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BnplPlanEditError';
    }
}

const cents = (amount: number) => Math.round(amount * 100);
const money = (amountInCents: number) => `$${(amountInCents / 100).toFixed(2)}`;
const pendingCents = (rows: readonly BNPLInstallment[]) =>
    rows.filter(row => row.status === 'pending').reduce((sum, row) => sum + cents(row.amount), 0);

/**
 * B3 (BL-O143): the form sends every installment on every save, so their
 * presence says nothing. A schedule is unchanged when each installment keeps
 * its id, amount and due date.
 */
const sameSchedule = (current: readonly BNPLInstallment[], proposed: readonly BNPLInstallment[]) =>
    current.length === proposed.length && current.every(row => {
        const match = proposed.find(candidate => candidate.id === row.id);
        return !!match && cents(match.amount) === cents(row.amount) && match.dueDate === row.dueDate;
    });

/**
 * Reconcile an edit with the current server schedule, including settled rows.
 * `current` is the plan as read inside the caller's transaction.
 */
export function reconcileBnplPlanEdit(current: BNPLPlan, updates: Partial<BNPLPlan>): BNPLPlan {
    if (current.status === 'refunded' || current.status === 'cancelled') {
        throw new BnplPlanEditError('A refunded or cancelled plan cannot be edited.');
    }
    // B3 (BL-O143): the form sends these as it loaded them. The payment
    // trigger owns them, so an edit never takes them from the caller.
    const { totalAmount: _total, remainingBalance: _remaining, status: _status, installments: proposedRows, ...details } = updates;
    const proposed = proposedRows ?? current.installments;
    if (new Set(proposed.map(row => row.id)).size !== proposed.length) throw new BnplPlanEditError('Installment IDs must be unique.');
    for (const row of current.installments.filter(row => row.status !== 'pending')) {
        const replacement = proposed.find(candidate => candidate.id === row.id);
        if (!replacement || replacement.amount !== row.amount || replacement.dueDate !== row.dueDate) {
            throw new BnplPlanEditError('Paid or cancelled installments cannot be changed. Edit or delete the payment entry first.');
        }
    }
    // Only details changed: every money field stays as stored.
    if (sameSchedule(current.installments, proposed)) return { ...current, ...details };
    // A new schedule re-derives the balance from its pending rows. That is
    // only safe when the stored balance already equals them. Otherwise refuse
    // rather than guess which figure is right (R3 resolves those plans).
    const storedPending = pendingCents(current.installments);
    if (cents(current.remainingBalance) !== storedPending) {
        throw new BnplPlanEditError(`This plan's balance (${money(cents(current.remainingBalance))}) does not match its unpaid installments (${money(storedPending)}), so its payment schedule cannot be changed yet. You can still change its name and other details.`);
    }
    const installments = proposed.map(row => {
        const old = current.installments.find(candidate => candidate.id === row.id);
        if (old && old.status !== 'pending') return old;
        if (row.status !== 'pending') throw new BnplPlanEditError('Use a payment entry to mark an installment paid.');
        const originalDueDate = old?.originalDueDate || (old && old.dueDate !== row.dueDate ? old.dueDate : row.originalDueDate);
        return { ...row, ...(originalDueDate ? { originalDueDate } : {}) };
    });
    const totalAmount = installments.reduce((sum, row) => sum + cents(row.amount), 0) / 100;
    const remainingBalance = pendingCents(installments) / 100;
    return { ...current, ...details, installments, totalAmount, remainingBalance,
        status: remainingBalance > 0 ? 'active' : 'completed' };
}
