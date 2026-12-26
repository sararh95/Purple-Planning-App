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

/**
 * Calculates the rollover amount from the previous month.
 * Without a saved carry, use previous-month income minus spending under H3.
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
    const [yearStr, monthStr] = currentMonthYYYYMM.split('-');
    const currentYear = parseInt(yearStr);
    const currentMonth = parseInt(monthStr);

    // Calculate Previous Month
    let prevMonth = currentMonth - 1;
    let prevYear = currentYear;
    if (prevMonth === 0) {
        prevMonth = 12;
        prevYear = currentYear - 1;
    }

    // Filter Transactions for Previous Month
    const prevMonthTxs = transactions.filter(t => {
        const [y, m] = t.date.split('-').map(Number);
        return y === prevYear && m === prevMonth;
    });

    const income = prevMonthTxs
        .filter(t => t.type === 'income' && t.category !== 'Emergency Dip')
        .reduce((sum, t) => sum + t.amount, 0);

    const expenses = prevMonthTxs
        .filter(t => t.type === 'expense')
        .reduce((sum, t) => {
            const payment = cardPaymentBreakdown(t, debts);
            return sum + (payment ? payment.spendingCents / 100 : t.amount);
        }, 0);

    // New closures record the user's allowance directly. Reopening retains it until
    // a subsequent close changes it; it never creates income or moves cash.
    const previousId = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
    const closure = closures.find(row => row.id === previousId && row.effectsVersion === 1);
    const desired = closure && Number.isFinite(closure.carryAmount) ? closure.carryAmount! : income - expenses;
    // Consumers exclude historical carry rows from base income/spending, for
    // current, average, lowest and manual income alike. The allowance is added once.
    return Math.round(desired * 100) / 100;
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
