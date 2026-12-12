import { BNPLInstallment, BNPLPlan } from '../types';

/**
 * The state machine for a BNPL installment, and the per-plan / per-provider
 * roll-ups the UI reads from it.
 *
 * Spec `C3`. Before this, an installment was a boolean — `pending` or `paid` —
 * so a payment you missed looked exactly like one due next fortnight. Nothing on
 * screen could tell you that you were late, and BL-O112 meant the amount stopped
 * being counted as owed the moment the month rolled over.
 *
 * **Overdue is derived, never stored.** It is a function of a date and today,
 * so storing it would mean a scheduled job to flip installments at midnight and
 * a new class of drift when that job did not run. Deriving costs one string
 * comparison per installment.
 *
 * Dates are compared as `YYYY-MM-DD` STRINGS. That format sorts
 * lexicographically, so `a < b` is a correct date comparison with no parsing —
 * the same rule `aggregateBnplPlans` uses server-side, which is what keeps the
 * two halves agreeing about what "late" means.
 */

export type InstallmentState = 'paid' | 'cancelled' | 'overdue' | 'pending';

/** `todayStr` is local YYYY-MM-DD — pass `getTodayLocalDateString()`. */
export const installmentState = (
    inst: Pick<BNPLInstallment, 'status' | 'dueDate'>,
    todayStr: string
): InstallmentState => {
    if (inst?.status === 'paid') return 'paid';
    // Cancelled by a refund (spec C4). Settled, and never late however long
    // ago it was scheduled — this check must come BEFORE the overdue one, or
    // a refunded plan would start reporting arrears it does not owe.
    if (inst?.status === 'cancelled') return 'cancelled';
    // An installment due TODAY is not late yet — strict less-than, not <=.
    if (inst?.dueDate && inst.dueDate < todayStr) return 'overdue';
    return 'pending';
};

export interface BnplSummary {
    /** Unpaid and past its due date. */
    overdueCount: number;
    overdueAmount: number;
    /** The soonest unpaid installment, overdue ones first. */
    nextUnpaid: BNPLInstallment | null;
    /** Every unpaid installment, regardless of when it falls. */
    remainingCount: number;
}

const emptySummary = (): BnplSummary => ({
    overdueCount: 0,
    overdueAmount: 0,
    nextUnpaid: null,
    remainingCount: 0
});

/** Roll up one plan's installments. */
export const summarisePlan = (
    plan: Pick<BNPLPlan, 'installments'> | null | undefined,
    todayStr: string
): BnplSummary => {
    const summary = emptySummary();
    const installments = plan?.installments;
    if (!Array.isArray(installments)) return summary;

    for (const inst of installments) {
        const state = installmentState(inst, todayStr);
        // Settled either way: paid, or cancelled by a refund. Neither is still
        // owed, so neither counts towards remaining, arrears or "next up".
        if (state === 'paid' || state === 'cancelled') continue;

        summary.remainingCount++;
        if (state === 'overdue') {
            summary.overdueCount++;
            summary.overdueAmount += inst.amount || 0;
        }
        // Earliest unpaid wins, which puts arrears first — they sort before
        // anything still in the future.
        if (!summary.nextUnpaid || inst.dueDate < summary.nextUnpaid.dueDate) {
            summary.nextUnpaid = inst;
        }
    }

    summary.overdueAmount = Math.round(summary.overdueAmount * 100) / 100;
    return summary;
};

/** Roll up every plan belonging to one provider. */
export const summariseProvider = (
    plans: readonly Pick<BNPLPlan, 'installments'>[],
    todayStr: string
): BnplSummary => {
    const total = emptySummary();
    for (const plan of plans) {
        const s = summarisePlan(plan, todayStr);
        total.overdueCount += s.overdueCount;
        total.overdueAmount += s.overdueAmount;
        total.remainingCount += s.remainingCount;
        if (s.nextUnpaid && (!total.nextUnpaid || s.nextUnpaid.dueDate < total.nextUnpaid.dueDate)) {
            total.nextUnpaid = s.nextUnpaid;
        }
    }
    total.overdueAmount = Math.round(total.overdueAmount * 100) / 100;
    return total;
};
