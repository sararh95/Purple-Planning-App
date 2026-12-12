import { BNPLInstallment } from '../types';

/**
 * The two halves of AddDebtModal's installment editor: stored plan → editable
 * form rows, and back again.
 *
 * They live here rather than inline in the modal for one reason — BL-O106. The
 * modal used to drop `status` and `paidDate` loading a plan and hard-code
 * `status: 'pending'` with a freshly minted id saving it, so pressing Save on a
 * plan with two paid installments un-paid both of them and orphaned the
 * `linkedInstallmentId` on every transaction already logged against them. That
 * is a round-trip property, and a round-trip property can be tested. Inline in
 * a 900-line component it could not be.
 *
 * The rule these encode: **loading and saving a plan you did not change must
 * give back exactly the plan you started with.**
 */

/** One row of the editable schedule. Amounts are strings — they are bound to inputs. */
export interface InstallmentFormRow {
    id: string;
    amount: string;
    dueDate: string;
    status: 'pending' | 'paid' | 'cancelled';
    paidDate?: string;
    originalDueDate?: string;
}

/**
 * Stored installments → form rows.
 *
 * `status` is normalised rather than trusted: plans written before the schema
 * settled can carry anything, and a row that is not explicitly 'paid' must be
 * treated as pending — erring toward "still owed" rather than silently marking
 * something settled.
 */
export const toFormInstallments = (
    installments: readonly BNPLInstallment[]
): InstallmentFormRow[] =>
    installments.map(inst => ({
        id: inst.id,
        amount: String(inst.amount),
        dueDate: inst.dueDate,
        status: inst.status === 'paid' || inst.status === 'cancelled' ? inst.status : 'pending',
        paidDate: inst.paidDate,
        originalDueDate: inst.originalDueDate
    }));

/**
 * Form rows → stored installments.
 *
 * The id is the row's own, never regenerated: it is what links a paid
 * installment to the transaction that paid it.
 */
export const toStoredInstallments = (
    rows: readonly InstallmentFormRow[]
): BNPLInstallment[] =>
    rows.map(row => ({
        id: row.id,
        dueDate: row.dueDate,
        amount: parseFloat(row.amount),
        status: row.status,
        paidDate: row.paidDate,
        originalDueDate: row.originalDueDate
    }));
