import { BNPLInstallment, BNPLPlan, Debt } from '../types';
import { installmentState, InstallmentState } from './bnplStatus';
import { addDays } from './dateUtils';

/**
 * One BNPL schedule across every provider — spec `C8`.
 *
 * The problem this exists for is the whole reason someone tracks BNPL in a
 * budgeting app rather than in the providers' own apps: each provider shows
 * perfect fidelity for its own plans and has no idea the other three exist. Four
 * apps, four schedules, no total. Ours had the data — `allBNPLPlans` is a
 * collection-group subscription over every plan the user owns — and still only
 * ever rendered it grouped by provider, which is the one arrangement that
 * answers no useful question.
 *
 * The question this answers is "what is coming out of my account, in what order,
 * and how much is it altogether".
 *
 * Two rules decide what is in the list:
 *
 * - **Arrears are always in it**, however old. They are owed now, and a horizon
 *   measured forward from today would drop exactly the installments that most
 *   need looking at — the same failure mode as `BL-O112`, one layer up.
 * - Everything else is in it if it falls on or before the horizon.
 *
 * Dates are compared as `YYYY-MM-DD` STRINGS, like `bnplStatus` and
 * `aggregateBnplPlans`. That format sorts lexicographically, so comparison and
 * ordering are the same operation and neither needs parsing.
 */

export interface ScheduledInstallment {
    /** Stable per-row key: an installment id is only unique within its plan. */
    key: string;
    planId: string;
    debtId: string;
    /** The provider debt's name — `Unknown Provider` if the debt is missing. */
    provider: string;
    merchant: string;
    installmentId: string;
    dueDate: string;
    amount: number;
    /** Only ever `overdue` or `pending`; settled rows never reach the list. */
    state: InstallmentState;
}

export interface BnplSchedule {
    items: ScheduledInstallment[];
    /** Everything in `items`, arrears included. */
    total: number;
    overdueTotal: number;
    overdueCount: number;
    /** How many providers the list actually spans — the point of the view. */
    providerCount: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const emptySchedule = (): BnplSchedule => ({
    items: [],
    total: 0,
    overdueTotal: 0,
    overdueCount: 0,
    providerCount: 0
});

/**
 * @param plans   Active plans, each carrying `debtId` — i.e. `allBNPLPlans`.
 * @param debts   Every debt, used only to name the provider.
 * @param todayStr Local YYYY-MM-DD (`getTodayLocalDateString()`).
 * @param horizonDays How far forward to look. 30 by default, per `C8`.
 */
export const buildBnplSchedule = (
    plans: readonly (BNPLPlan & { debtId?: string })[] | null | undefined,
    debts: readonly Pick<Debt, 'id' | 'name'>[] | null | undefined,
    todayStr: string,
    horizonDays = 30
): BnplSchedule => {
    const schedule = emptySchedule();
    if (!Array.isArray(plans)) return schedule;

    const providerName = new Map<string, string>();
    for (const d of debts || []) providerName.set(d.id, d.name);

    const horizonEnd = addDays(todayStr, horizonDays);
    const providers = new Set<string>();

    for (const plan of plans) {
        const installments: BNPLInstallment[] = Array.isArray(plan?.installments) ? plan.installments : [];
        const debtId = plan?.debtId || '';

        for (const inst of installments) {
            const state = installmentState(inst, todayStr);
            if (state === 'paid' || state === 'cancelled') continue;
            // Arrears bypass the horizon entirely; everything else must fall
            // inside it. Note `overdue` already means dueDate < todayStr, so the
            // two branches cannot both miss a row.
            if (state !== 'overdue' && !(inst.dueDate && inst.dueDate <= horizonEnd)) continue;

            const amount = inst.amount || 0;
            schedule.items.push({
                key: `${plan.id}:${inst.id}`,
                planId: plan.id,
                debtId,
                provider: providerName.get(debtId) || 'Unknown Provider',
                merchant: plan.merchant,
                installmentId: inst.id,
                dueDate: inst.dueDate,
                amount,
                state
            });

            schedule.total += amount;
            if (state === 'overdue') {
                schedule.overdueCount++;
                schedule.overdueTotal += amount;
            }
            providers.add(debtId);
        }
    }

    // Soonest first, which puts arrears at the top for free. Ties break on
    // provider then merchant so the order is stable across renders rather than
    // whatever order the collection-group snapshot happened to arrive in.
    schedule.items.sort((a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.provider.localeCompare(b.provider) ||
        a.merchant.localeCompare(b.merchant)
    );

    schedule.total = round2(schedule.total);
    schedule.overdueTotal = round2(schedule.overdueTotal);
    schedule.providerCount = providers.size;
    return schedule;
};
