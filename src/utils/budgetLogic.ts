import { Debt, Transaction, MonthlyClosure } from '../types';
import { cardPaymentBreakdown, type SpendingDebt } from './spendingTotals';

/** Historical wizard bookkeeping is preserved in history, not treated as new income/spending. */
export const isLegacyMonthCarry = (row: Partial<Transaction>) => !row.sourceAccountId && !row.sourceDebtId && !row.linkedDebtId
    && ((row.type === 'income' && row.category === 'Rollover Surplus' && row.description?.startsWith('Surplus from '))
        || (row.type === 'expense' && row.category === 'Debt' && row.description?.startsWith('Deficit from ')));

export interface BudgetDistribution {
    needs: number;
    wants: number;
    savings: number;
}

export interface ZeroBasedStatus {
    remaining: number;
    isBalanced: boolean;
    status: 'over' | 'under' | 'balanced';
}

export interface EnvelopeStatus {
    status: 'empty' | 'low' | 'healthy' | 'overspent';
    color: string;
    percentage: number;
}

export interface MonthResult {
    incomeCents: number;
    spendingCents: number;
    netCents: number;
    carryInCents: number;
    leftToCarryCents: number;
}

export interface ReconciledDraft {
    action: MonthlyClosure['selectedAction'] | null | undefined;
    targetGoalId: string | null;
    adjustedSurplus: number | null;
    adjustmentCleared: boolean;
}

export interface EmergencyDipPreview {
    beforeCents: number;
    afterCents: number;
    rolloverCents: number;
    nextIncomeCents: number;
}

const POSITIVE_CLOSURE_ACTIONS: ReadonlySet<MonthlyClosure['selectedAction']> = new Set(['rollover', 'sinking_fund', 'debt']);
const NEGATIVE_CLOSURE_ACTIONS: ReadonlySet<MonthlyClosure['selectedAction']> = new Set(['deduct', 'savings']);

export const previousMonthId = (monthYYYYMM: string): string => {
    const [yearStr, monthStr] = monthYYYYMM.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    return `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
};

const savedCarryForMonth = (closures: readonly MonthlyClosure[], monthId: string): number | null => {
    const closure = closures.find(row => row.id === monthId && row.effectsVersion === 1);
    return closure && Number.isFinite(closure.carryAmount) ? closure.carryAmount! : null;
};

/**
 * Shared cashflow result for a month, in integer cents.
 * Income (excluding Emergency Dip, legacy carry rows, transfers) minus spending
 * (expenses excluding legacy carry rows, with credit card principal excluded via
 * cardPaymentBreakdown), plus any saved v1 carry from the immediately preceding month.
 */
export const calculateMonthResult = (
    transactions: readonly Transaction[],
    monthYYYYMM: string,
    closures: readonly MonthlyClosure[] = [],
    debts: readonly SpendingDebt[] = [],
): MonthResult => {
    let incomeCents = 0;
    let spendingCents = 0;

    for (const row of transactions) {
        if ((row.date ?? '').slice(0, 7) !== monthYYYYMM) continue;
        if (isLegacyMonthCarry(row)) continue;

        if (row.type === 'income' && row.category !== 'Emergency Dip') {
            incomeCents += Math.round(row.amount * 100);
        } else if (row.type === 'expense') {
            const payment = cardPaymentBreakdown(row, debts);
            spendingCents += payment ? payment.spendingCents : Math.round(row.amount * 100);
        }
    }

    const netCents = (incomeCents - spendingCents) + 0;
    const prevCarry = savedCarryForMonth(closures, previousMonthId(monthYYYYMM));
    const carryInCents = prevCarry !== null ? Math.round(prevCarry * 100) + 0 : 0;
    const leftToCarryCents = (netCents + carryInCents) + 0;

    return { incomeCents, spendingCents, netCents, carryInCents, leftToCarryCents };
};

export const actionFitsResult = (action: MonthlyClosure['selectedAction'], result: number): boolean => {
    if (result < 0) return NEGATIVE_CLOSURE_ACTIONS.has(action);
    return POSITIVE_CLOSURE_ACTIONS.has(action);
};

export const reconcileDraftClosure = (
    draft: Pick<MonthlyClosure, 'selectedAction' | 'targetGoalId' | 'adjustedSurplus' | 'surplusBasis'>,
    calculatedResult: number,
): ReconciledDraft => {
    const hasSavedAdjustment = draft.adjustedSurplus !== undefined && Number.isFinite(draft.adjustedSurplus);
    const keepAdjustment = hasSavedAdjustment && draft.surplusBasis === 'cashflow';
    const adjustedSurplus = keepAdjustment ? draft.adjustedSurplus! : null;
    const adjustmentCleared = hasSavedAdjustment && !keepAdjustment;
    const effectiveResult = adjustedSurplus !== null ? adjustedSurplus : calculatedResult;

    if (!draft.selectedAction) {
        return { action: undefined, targetGoalId: draft.targetGoalId || null, adjustedSurplus, adjustmentCleared };
    }

    const fits = actionFitsResult(draft.selectedAction, effectiveResult);
    return {
        action: fits ? draft.selectedAction : null,
        targetGoalId: fits ? (draft.targetGoalId || null) : null,
        adjustedSurplus,
        adjustmentCleared,
    };
};

/**
 * Calculates the rollover amount from the previous month.
 * Without a saved carry, use previous-month income minus spending under H3
 * plus any saved v1 carry into that previous month.
 *
 * BL-O35: this CAN return a negative number, and that is deliberate. Overspending
 * in July genuinely leaves less to allocate in August, so the deficit carries.
 * Decided by Sara on 2026-08-19; SystemMap.md's budget section and the label in
 * Budget.tsx were brought into line with it in the same change.
 *
 * This docstring previously claimed "Returns 0 if result is negative", which the
 * code has never done — three sources (docstring, code comment, SystemMap) each
 * described a different behaviour, so nobody could tell what was intended. If the
 * rule ever changes, change all three.
 */
export const calculateRollover = (transactions: Transaction[], currentMonthYYYYMM: string, closures: MonthlyClosure[] = [], debts: readonly SpendingDebt[] = []): number => {
    // New closures record the user's allowance directly. Reopening retains it until
    // a subsequent close changes it; it never creates income or moves cash.
    const previousId = previousMonthId(currentMonthYYYYMM);
    const savedCarry = savedCarryForMonth(closures, previousId);
    const desiredCents = savedCarry !== null
        ? Math.round(savedCarry * 100)
        : calculateMonthResult(transactions, previousId, closures, debts).leftToCarryCents;
    // Consumers exclude historical carry rows from base income/spending, for
    // current, average, lowest and manual income alike. The allowance is added once.
    return (desiredCents === 0 ? 0 : desiredCents) / 100;
};

/**
 * Projects next month's starting budget balance using the same shared month-result
 * and rollover rules that Budget.tsx displays for next month.
 */
export const previewEmergencyDipNextMonth = (
    transactions: readonly Transaction[],
    selectedMonthYYYYMM: string,
    dipAmount: number,
    closures: readonly MonthlyClosure[] = [],
    debts: readonly SpendingDebt[] = [],
): EmergencyDipPreview => {
    const [y, m] = selectedMonthYYYYMM.split('-').map(Number);
    const nextMonthId = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
    const nextIncomeCents = calculateMonthResult(transactions, nextMonthId, closures, debts).incomeCents;
    const rolloverCents = Math.round(calculateRollover([...transactions], nextMonthId, [...closures], debts) * 100) + 0;
    let nextDipCents = 0;
    for (const row of transactions) {
        if ((row.date ?? '').slice(0, 7) === nextMonthId && row.type === 'income' && row.category === 'Emergency Dip') {
            nextDipCents += Math.round(row.amount * 100);
        }
    }
    const beforeCents = (nextIncomeCents + rolloverCents + nextDipCents) + 0;
    const dipCents = Number.isFinite(dipAmount) && dipAmount > 0 ? Math.round(dipAmount * 100) : 0;
    const hasFrozenCarry = savedCarryForMonth(closures, selectedMonthYYYYMM) !== null;
    const afterCents = (hasFrozenCarry ? beforeCents : beforeCents - dipCents) + 0;
    return { beforeCents, afterCents, rolloverCents, nextIncomeCents };
};

/**
 * Calculates the ideal 50/30/20 split for a given income.
 */
export const calculate503020 = (income: number): BudgetDistribution => {
    // BL-O52: flooring all three independently always loses the remainder, so
    // the parts summed to LESS than income and a zero-based budget could never
    // reach "balanced" — validateZeroBased only accepts |remaining| < 0.01.
    // $3,001 came out $1 short, $5,555.55 came out $1.55 short.
    //
    // Wants and savings are still floored; needs absorbs whatever is left, so
    // needs + wants + savings === income exactly, for any input. Needs is the
    // conventional home for the remainder — it is the bucket you cannot skip.
    const wants = Math.floor(income * 0.30);
    const savings = Math.floor(income * 0.20);
    return {
        needs: income - wants - savings,
        wants,
        savings
    };
};

/**
 * Validates a zero-based budget.
 * Returns the status and remaining amount to allocate.
 */
export const validateZeroBased = (income: number, allocated: number): ZeroBasedStatus => {
    const remaining = income - allocated;

    // Using a small epsilon for float comparison safety
    const isBalanced = Math.abs(remaining) < 0.01;

    let status: ZeroBasedStatus['status'] = 'balanced';
    if (remaining > 0.01) status = 'under'; // Money left to assign
    if (remaining < -0.01) status = 'over'; // Over budget

    return { remaining, isBalanced, status };
};

/**
 * Determines the visual status of an envelope based on its limit (funding) and spent amount.
 */
export const getEnvelopeStatus = (limit: number, spent: number): EnvelopeStatus => {
    if (limit === 0) {
        return { status: 'empty', color: 'text-slate-400', percentage: 0 };
    }

    const remaining = limit - spent;
    const percentage = Math.min(100, (spent / limit) * 100);

    if (remaining < 0) {
        return { status: 'overspent', color: 'text-red-500', percentage };
    }

    // If less than 20% of the funds are left
    if ((remaining / limit) < 0.20) {
        return { status: 'low', color: 'text-amber-500', percentage };
    }

    return { status: 'healthy', color: 'text-emerald-500', percentage };
};
