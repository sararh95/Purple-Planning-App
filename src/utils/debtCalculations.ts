import { BNPLPlan, Debt } from '../types';
import { debtSchedule } from './debtSchedule';
import { getTodayLocalDateString, parseLocalDate, addMonths, formatLocalDateString } from './dateUtils';

/** True when a balance is more than $0.01, ignoring floating-point noise (for example 0.010000000000218). */
const owesMoreThanOneCent = (balance: number): boolean => balance - 0.01 > 1e-9;

/**
 * Simple daily interest accrual between two YYYY-MM-DD dates (BL-O4).
 * - Local-midnight parsing (no UTC shift) and Math.round on the day diff so
 *   DST 23/25-hour days can't add or drop a day.
 * - Never accrues backwards: a from-date in the future yields 0 days (the
 *   old inline code used Math.abs, which happily accrued on reversed dates).
 */
export const calculateAccruedInterest = (
    balance: number,
    apr: number,
    fromDateStr: string,
    toDateStr: string
): { interest: number; days: number } => {
    const from = parseLocalDate(fromDateStr);
    const to = parseLocalDate(toDateStr);
    from.setHours(0, 0, 0, 0);
    to.setHours(0, 0, 0, 0);

    const days = Math.max(0, Math.round((to.getTime() - from.getTime()) / 86400000));
    const dailyRate = (apr / 100) / 365;
    return { interest: balance * dailyRate * days, days };
};

/**
 * Sort debts by strategy
 * Snowball: Smallest balance first (psychological wins)
 * Avalanche: Highest APR first (financial optimization)
 * Hybrid: Quick wins then highest APR
 */
export type Strategy = 'snowball' | 'avalanche' | 'hybrid';

export const sortDebtsByStrategy = (debts: Debt[], strategy: Strategy): Debt[] => {
    // Only positive balances compete for payoff priority (including Hybrid's quick wins).
    // Keep zero, credit and missing balances visible afterwards, in their original order.
    const activeDebts = debts.filter(debt => debt.balance > 0);
    const unrankedDebts = debts.filter(debt => !(debt.balance > 0));
    if (strategy === 'snowball') {
        return activeDebts.sort((a, b) => a.balance - b.balance).concat(unrankedDebts);
    } else if (strategy === 'avalanche') {
        return activeDebts.sort((a, b) => b.rate - a.rate).concat(unrankedDebts);
    } else {
        // Hybrid: 2 smallest balance (Psychological wins), then rest by highest APR (Math wins)
        const sortedByBalance = activeDebts.sort((a, b) => a.balance - b.balance);
        const firstWins = sortedByBalance.slice(0, 2);
        const optimization = sortedByBalance.slice(2).sort((a, b) => b.rate - a.rate);
        return [...firstWins, ...optimization, ...unrankedDebts];
    }
};

/**
 * Basic Calculations
 */
export const calculateTotalDebt = (debts: Debt[]): number => {
    return debts.reduce((sum, debt) => sum + Math.max(0, debt.balance), 0);
};

export const calculateTotalMinPayment = (debts: Debt[]): number => {
    return debts.reduce((sum, debt) => sum + (debt.balance > 0 ? debtSchedule({ ...debt, targetPayment: 0 }, getTodayLocalDateString().slice(0, 7)).reduce((total, due) => total + due.amount, 0) : 0), 0);
};

export const calculateDailyInterest = (debts: Debt[]): number => {
    return debts.reduce((sum, debt) => {
        const dailyRate = (debt.rate / 100) / 365;
        return sum + (Math.max(0, debt.balance) * dailyRate);
    }, 0);
};

/**
 * The Smart Insight on Expenses (H1, BL-O147). It names ONE debt, so both
 * figures are for that debt alone:
 * - `dailyInterest`: what its balance costs a day at its APR.
 * - `monthlySaving`: what owing `extra` less saves over one month,
 *   `extra * rate / 100 / 12`, the monthly rate the payoff simulator uses.
 *   If less than `extra` is owed, only the balance can be paid.
 * A card in credit, or at 0%, saves nothing.
 */
export const extraPaymentInsight = (debt: Debt, extra = 100): { dailyInterest: number; monthlySaving: number } => {
    const owed = Math.max(0, debt.balance);
    return {
        dailyInterest: calculateDailyInterest([debt]),
        monthlySaving: Math.min(extra, owed) * (debt.rate / 100) / 12,
    };
};

export const calculateMonthlyInterest = (debts: Debt[]): number => {
    return calculateDailyInterest(debts) * 30;
};

export const findHighestAPRDebt = (debts: Debt[]): Debt | null => {
    if (debts.length === 0) return null;
    return debts.reduce((highest, debt) =>
        debt.rate > highest.rate ? debt : highest
    );
};

/**
 * Risk Analysis
 */
export type DebtRiskStatus = 'toxic' | 'leverage' | 'neutral';

export const analyzeDebtRisk = (debtRate: number, investmentReturn: number): { status: DebtRiskStatus; advice: string } => {
    const diff = debtRate - investmentReturn;
    if (diff > 1) {
        return { status: 'toxic', advice: 'Pay off ASAP. The interest cost exceeds potential investment gains.' };
    } else if (diff < -1) {
        return { status: 'leverage', advice: 'Pay minimums. You can earn more by investing the surplus.' };
    } else {
        return { status: 'neutral', advice: 'Balanced. Choose based on your preference for being debt-free.' };
    }
};

/**
 * ------------------------------------------------------------------
 * Advanced Simulation Engine (Date-Aware)
 * ------------------------------------------------------------------
 */

type UnfinishedReason = 'above-plans' | 'no-payment' | 'below-interest' | 'unchanged-balance' | 'remaining-balance';

export interface SimulationResult {
    payoffMonths: number;
    totalInterest: number;
    debtFreeDate: Date | null;
    timeSeries: {
        month: number;
        date: string; // ISO YYYY-MM-DD
        totalBalance: number;
        totalInterestPaid: number;
        debtBreakdown: { id: string; balance: number }[];
    }[];
    excluded: { id: string; name: string; reason: 'deferred' }[];
    growing: string[];
    unfinished: { id: string; name: string; reason: UnfinishedReason }[];
}

/** A plan as the collection-group subscription hands it over. */
export type SimBnplPlan = BNPLPlan & { debtId?: string };

export interface BnplMonthDemand {
    /** What this provider's schedule asks for in the month. */
    due: number;
    /** Whether anything is still scheduled at or after the month. */
    hasFutureSchedule: boolean;
}

/**
 * What a BNPL provider's SCHEDULE asks for in one month — spec `E1`.
 *
 * The simulator used `debt.minPayment` for BNPL like it does for a credit card,
 * and that field means something completely different here: `aggregateBnplPlans`
 * sets it to whatever falls due on or before the end of the CURRENT calendar
 * month. Feeding a one-month figure into a loop that treats it as a permanent
 * monthly payment gets two things wrong, and the second is severe:
 *
 * 1. A fixed 4-installment schedule is not a level monthly payment, so the
 *    burn-down curve and the debt-free date were approximations at best.
 * 2. **A plan that starts next month made `minPayment` zero**, and the
 *    simulator's generic "missing data" guard then invented
 *    `max(50, balance * 1%)` a month. A $400 plan with nothing due until the
 *    3rd became eight simulated months instead of two.
 *
 * A BNPL plan is a known list of dated amounts. This reads that list.
 *
 * @param sweepBacklog Set for the FIRST simulated month only: include everything
 *   due on or before that month, not just within it.
 *
 *   This is not only about arrears. The simulation's first month is NEXT month
 *   (`addMonths(today, 1)`), so an installment due later in the CURRENT month —
 *   the 29th, when today is the 24th — belongs to neither bucket and was
 *   silently dropped by the first version of this function. The plan then only
 *   terminated via the stale-balance guard below, one month late. A browser look
 *   at the simulator is what caught it; every unit test I had written passed.
 */
export const bnplDemandForMonth = (
    plans: readonly SimBnplPlan[] | null | undefined,
    debtId: string,
    monthKey: string,          // YYYY-MM
    sweepBacklog = false
): BnplMonthDemand => {
    const demand: BnplMonthDemand = { due: 0, hasFutureSchedule: false };
    if (!Array.isArray(plans)) return demand;

    for (const plan of plans) {
        if (plan?.debtId !== debtId) continue;
        const installments = Array.isArray(plan.installments) ? plan.installments : [];

        for (const inst of installments) {
            // Only `pending` is still owed. `paid` is gone and `cancelled` was
            // closed by a refund (spec C4).
            if (inst?.status !== 'pending') continue;
            const due = String(inst.dueDate ?? '');
            if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) continue;

            const amount = inst.amount || 0;
            const dueMonth = due.slice(0, 7);

            // Owed by the end of this simulated month. On the first month that
            // is everything up to and including it — arrears and anything still
            // to fall before the simulation's window opens.
            const owedNow = sweepBacklog ? dueMonth <= monthKey : dueMonth === monthKey;

            if (owedNow) demand.due += amount;
            else if (dueMonth > monthKey) demand.hasFutureSchedule = true;
        }
    }

    demand.due = Math.round(demand.due * 100) / 100;
    return demand;
};

const isDeferredStudentLoan = (debt: Debt): boolean => {
    const status = debt.studentLoanDetails?.status;
    return debt.type === 'student_loan' && (status === 'in_school' || status === 'grace');
};

/** Future coverage in cents, with the same monthly rounding as scheduled demand. */
const bnplCoverageAfterMonth = (plans: readonly SimBnplPlan[], debtId: string, monthKey: string): number => {
    const scheduled = new Map<string, number>();
    for (const plan of plans) {
        if (plan?.debtId !== debtId || !Array.isArray(plan.installments)) continue;
        for (const installment of plan.installments) {
            if (installment?.status !== 'pending') continue;
            const due = String(installment.dueDate ?? '');
            if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(due)) continue;
            const dueMonth = due.slice(0, 7);
            if (dueMonth <= monthKey) continue;
            scheduled.set(dueMonth, (scheduled.get(dueMonth) ?? 0) + (installment.amount || 0));
        }
    }
    return [...scheduled.values()].reduce((cents, amount) => cents + Math.round(amount * 100), 0);
};

/**
 * Run a full burn-down simulation on the debts
 * @param debts List of debts
 * @param monthlyExtraPayment Amount ABOVE minimums the user can pay
 * @param strategy Payoff strategy
 * @param oneTimeWindfall Optional one-time payment applied at month 1
 * @param bnplPlans Active BNPL plans (`allBNPLPlans`). Supplying them switches
 *   BNPL providers from a flat `minPayment` to their real dated schedule (`E1`).
 */
export const calculatePayoffSummary = (
    debts: Debt[],
    monthlyExtraPayment: number,
    strategy: Strategy = 'avalanche',
    oneTimeWindfall: number = 0,
    /**
     * Spec `E1`. When supplied, every BNPL provider is simulated from its real
     * installment schedule instead of from `debt.minPayment` — see
     * `bnplDemandForMonth`. Optional so the legacy wrappers below and any caller
     * that has no plans to hand keep their existing behaviour exactly.
     */
    bnplPlans: readonly SimBnplPlan[] = [],
    useTargets = false
): SimulationResult => {
    if (debts.length === 0) {
        return {
            payoffMonths: 0, totalInterest: 0, debtFreeDate: new Date(), timeSeries: [],
            excluded: [], growing: [], unfinished: [],
        };
    }

    // 1. Initialize Simulation State
    const positiveDebts = debts.filter(debt => debt.balance > 0);
    const excluded: SimulationResult['excluded'] = positiveDebts.filter(isDeferredStudentLoan)
        .map(({ id, name }) => ({ id, name, reason: 'deferred' }));
    const simDebts = positiveDebts.filter(debt => !isDeferredStudentLoan(debt)).map(d => ({
        ...d,
        currentBalance: d.balance,
        totalInterestAccrued: 0,
        receivedPayment: false,
    }));

    const startDate = new Date();
    const timeSeries: SimulationResult['timeSeries'] = [];
    let cumulativeInterest = 0;
    let month = 0;
    const MAX_MONTHS = 600; // 50 years cap

    // Initial Snapshot
    timeSeries.push({
        month: 0,
        date: getTodayLocalDateString(),
        totalBalance: simDebts.reduce((acc, d) => acc + d.currentBalance, 0),
        totalInterestPaid: 0,
        debtBreakdown: simDebts.map(d => ({ id: d.id, balance: d.currentBalance }))
    });

    while (simDebts.some(d => owesMoreThanOneCent(d.currentBalance)) && month < MAX_MONTHS) {
        month++;
        // BL-O57: setMonth OVERFLOWS rather than clamping — from Jan 31,
        // setMonth(+1) gives Mar 3, not Feb 28. Run the simulation on the
        // 29th-31st and whole months were skipped in the schedule and chart.
        const currentSimDate = parseLocalDate(
            addMonths(formatLocalDateString(startDate), month)
        );

        let availableSurplus = monthlyExtraPayment;

        // Apply Windfall in Month 1
        if (month === 1) availableSurplus += oneTimeWindfall;

        // --- Step A: Accrue Interest & Calculate Required Minimums ---
        let monthlyMinTotal = 0;

        simDebts.forEach(debt => {
            if (debt.currentBalance <= 0) return;

            // 1. Interest Accrual
            const monthlyRate = (debt.rate / 100) / 12;
            const interest = debt.currentBalance * monthlyRate;
            debt.currentBalance += interest;
            debt.totalInterestAccrued += interest;
            cumulativeInterest += interest;

            // 2. Determine Required Minimum
            let requiredMin = debtSchedule({ ...debt, studentLoanDetails: undefined, targetPayment: useTargets ? debt.targetPayment : 0 }, formatLocalDateString(currentSimDate).slice(0, 7)).reduce((sum, due) => sum + due.amount, 0);
            // Spec E1: a BNPL provider pays its SCHEDULE, not a level monthly
            // figure. A scheduled $0 month is a real answer.

            if (debt.type === 'bnpl' && bnplPlans.length > 0) {
                const monthKey = formatLocalDateString(currentSimDate).slice(0, 7);
                const demand = bnplDemandForMonth(
                    bnplPlans,
                    debt.id,
                    monthKey,
                    // Month 1 sweeps the whole backlog: arrears, plus anything
                    // due between today and the start of the simulation window.
                    // From month 2 on there is no backlog left to sweep.
                    month === 1
                );
                requiredMin = demand.due;
            }

            // Pay Minimum (capped at balance)
            const payment = Math.min(requiredMin, debt.currentBalance);
            debt.currentBalance -= payment;
            debt.receivedPayment ||= payment > 0;
            monthlyMinTotal += payment;
        });

        // --- Step B: Apply Surplus (Extra Payment) ---
        if (availableSurplus > 0) {
            // Sort active debts by strategy
            // Note: We filter for > 0.01 to avoid floating point ghosts
            const activeDebts = simDebts.filter(d => owesMoreThanOneCent(d.currentBalance));

            // Re-apply sort logic on dynamic balances if snowball (since balances change)
            // Avalanche is static (APR constant), Hybrid is mixed.
            let sortedTargets = [...activeDebts];

            if (strategy === 'snowball') {
                sortedTargets.sort((a, b) => a.currentBalance - b.currentBalance);
            } else if (strategy === 'avalanche') {
                sortedTargets.sort((a, b) => b.rate - a.rate);
            } else { // Hybrid
                // Re-eval hybrid on every step is tricky, usually you pick a target and stick to it?
                // Let's stick to the official logic: 2 smallest balances, then highest APR.
                const byBal = [...activeDebts].sort((a, b) => a.currentBalance - b.currentBalance);
                const firstWins = byBal.slice(0, 2);
                const optimization = byBal.slice(2).sort((a, b) => b.rate - a.rate);
                sortedTargets = [...firstWins, ...optimization];
            }

            // Waterfall the surplus
            for (const target of sortedTargets) {
                if (availableSurplus <= 0) break;
                const payment = Math.min(availableSurplus, target.currentBalance);
                target.currentBalance -= payment;
                target.receivedPayment ||= payment > 0;
                availableSurplus -= payment;
            }
        }

        // --- Step C: Record Snapshot ---
        timeSeries.push({
            month: month,
            date: (() => {
                const y = currentSimDate.getFullYear();
                const m = String(currentSimDate.getMonth() + 1).padStart(2, '0');
                const d = String(currentSimDate.getDate()).padStart(2, '0');
                return `${y}-${m}-${d}`;
            })(),
            totalBalance: simDebts.reduce((acc, d) => acc + d.currentBalance, 0),
            totalInterestPaid: cumulativeInterest,
            debtBreakdown: simDebts.map(d => ({ id: d.id, balance: d.currentBalance }))
        });
    }

    const debtFreeDate = parseLocalDate(addMonths(formatLocalDateString(startDate), month));
    const growing: SimulationResult['growing'] = [];
    const unfinished: SimulationResult['unfinished'] = [];
    const finalMonth = formatLocalDateString(debtFreeDate).slice(0, 7);
    for (const debt of simDebts.filter(debt => owesMoreThanOneCent(debt.currentBalance))) {
        const endingCents = Math.round(debt.currentBalance * 100);
        const startingCents = Math.round(debt.balance * 100);
        const grew = endingCents > startingCents;
        if (grew) growing.push(debt.id);

        let reason: UnfinishedReason;
        if (debt.type === 'bnpl' && bnplPlans.length > 0) {
            const futureCents = bnplCoverageAfterMonth(bnplPlans, debt.id, finalMonth);
            reason = endingCents > futureCents ? 'above-plans' : 'remaining-balance';
        } else if (!debt.receivedPayment) {
            reason = 'no-payment';
        } else if (grew) {
            reason = 'below-interest';
        } else if (endingCents === startingCents) {
            reason = 'unchanged-balance';
        } else {
            reason = 'remaining-balance';
        }
        unfinished.push({ id: debt.id, name: debt.name, reason });
    }

    return {
        payoffMonths: month,
        totalInterest: cumulativeInterest,
        debtFreeDate: (simDebts.length > 0 || excluded.length === 0)
            && simDebts.every(d => !owesMoreThanOneCent(d.currentBalance)) ? debtFreeDate : null,
        timeSeries,
        excluded,
        growing,
        unfinished,
    };
};

// Legacy Wrappers to maintain compatibility with existing components
export const calculatePayoffMonths = (debts: Debt[], monthlyPayment: number, strategy: Strategy = 'avalanche'): number => {
    // Current total min payment
    const totalMin = calculateTotalMinPayment(debts);
    // Extra is whatever is above totalMin
    const extra = Math.max(0, monthlyPayment - totalMin);

    return calculatePayoffSummary(debts, extra, strategy).payoffMonths;
};

export const calculateTotalInterest = (debts: Debt[], monthlyPayment: number, strategy: Strategy = 'avalanche'): number => {
    const totalMin = calculateTotalMinPayment(debts);
    const extra = Math.max(0, monthlyPayment - totalMin);

    return calculatePayoffSummary(debts, extra, strategy).totalInterest;
};

export const calculateInterestSavings = (
    debts: Debt[],
    basePayment: number, // Total monthly payment (min + extra)
    extraPayment: number, // ADDITIONAL extra
    strategy: Strategy = 'avalanche'
) => {
    const totalMin = calculateTotalMinPayment(debts);

    // Baseline: The user is ALREADY paying basePayment
    const currentExtra = Math.max(0, basePayment - totalMin);

    // New: They add extraPayment ON TOP
    const newExtra = currentExtra + extraPayment;

    const baseline = calculatePayoffSummary(debts, currentExtra, strategy);
    const accelerated = calculatePayoffSummary(debts, newExtra, strategy);

    return {
        monthsSaved: baseline.payoffMonths - accelerated.payoffMonths,
        interestSaved: baseline.totalInterest - accelerated.totalInterest,
        newPayoffMonths: accelerated.payoffMonths,
        originalPayoffMonths: baseline.payoffMonths
    };
};

export const formatPayoffTime = (months: number): string => {
    if (months < 12) return `${months} month${months !== 1 ? 's' : ''}`;
    const years = Math.floor(months / 12);
    const rem = months % 12;
    if (rem === 0) return `${years} year${years !== 1 ? 's' : ''}`;
    return `${years} year${years !== 1 ? 's' : ''}, ${rem} month${rem !== 1 ? 's' : ''}`;
};

/**
 * Check for Student Loans that have graduated
 * Returns a list of debts that need to be updated to 'repayment' status
 */
export const checkStudentLoansForGraduation = (debts: Debt[]): Debt[] => {
    const today = new Date();
    // Normalize today to start of day for comparison
    today.setHours(0, 0, 0, 0);

    return debts.filter(debt => {
        if (debt.type !== 'student_loan') return false;

        // Only check loans that are currently "in_school" (or grace, if we want to auto-graduate grace too)
        if (debt.studentLoanDetails?.status !== 'in_school') return false;

        const gradDateStr = debt.studentLoanDetails.graduationDate;
        if (!gradDateStr) return false;

        // BL-O58: same pairing as above — a dead UTC `gradDate` beside the local
        // parse that superseded it. `parseLocalDate` already returns midnight local,
        // so the explicit setHours was a no-op too.
        const localGradDate = parseLocalDate(gradDateStr);

        // If graduation date is in the past (or today), trigger update
        return localGradDate <= today;
    }).map(debt => ({
        ...debt,
        studentLoanDetails: {
            ...debt.studentLoanDetails!,
            status: 'repayment'
        }
    }));
};
