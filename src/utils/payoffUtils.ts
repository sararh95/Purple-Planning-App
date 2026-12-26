import { Debt, ProjectedInstallment } from '../types';
import { formatLocalDateString, dateInMonth } from './dateUtils';

export interface PayoffViability {
    /** False when the payment never reduces the balance, so no plan can exist. */
    viable: boolean;
    /** The payment actually applied — `max(target, minPayment)`. */
    payment: number;
    /** Interest charged in the first month at the current balance and rate. */
    monthlyInterest: number;
    /** The smallest payment that would start to reduce the balance. */
    minViablePayment: number;
}

/**
 * Whether a payment can ever clear this debt, and the numbers behind the answer.
 *
 * BL-O117. `generatePayoffPlan` returns `[]` in this case, which is
 * mathematically right — there is no finite plan — but an empty array is
 * ambiguous: `DebtCard` also gets `[]` when it simply is not showing a plan, and
 * it renders the plan block only `if (payoffPlan.length > 0)`. So the one case
 * where the user most needs to be told something ("at this payment, this debt is
 * never paid off") rendered as an ordinary card with no plan section at all —
 * silence, exactly where a warning belonged.
 *
 * Callers that only want the schedule keep using `generatePayoffPlan` unchanged.
 * Callers that need to explain themselves ask this instead; the plan generator
 * uses it too, so the two cannot drift apart.
 */
export function assessPayoff(debt: Debt, monthlyPayment: number): PayoffViability {
    const payment = Math.max(monthlyPayment, debt.minPayment);
    const monthlyRate = (debt.rate / 100) / 12;
    const monthlyInterest = debt.balance * monthlyRate;

    return {
        // An outstanding balance only falls when payment exceeds interest.
        // At 0% a positive payment is still required.
        viable: debt.balance <= 0.01 || payment > monthlyInterest,
        payment,
        monthlyInterest,
        minViablePayment: monthlyInterest
    };
}

/** BL-O368: an average month, rounded up to a whole cent so that the listed payments add up to the debt. */
export function averageMonthlyPayment(perPayment: number, frequency: 'weekly' | 'bi-weekly'): number {
    return Math.ceil(Math.round(perPayment * (frequency === 'weekly' ? 52 : 26) / 12 * 10000) / 100) / 100;
}

/**
 * Generate a payoff plan for a debt based on monthly payment amount.
 * Returns an array of projected installments until the debt is paid off.
 *
 * Returns `[]` when the payment can never clear the debt. Use `assessPayoff` if
 * you need to tell the user WHY the plan is empty (BL-O117).
 */
export function generatePayoffPlan(
    debt: Debt,
    monthlyPayment: number,
    startDate: Date = new Date()
): ProjectedInstallment[] {
    const installments: ProjectedInstallment[] = [];

    const { viable, payment } = assessPayoff(debt, monthlyPayment);
    const monthlyRate = (debt.rate / 100) / 12;

    if (!viable) {
        // Payment too low to ever pay off debt
        return [];
    }

    // If payment only covers interest (or barely more), it'll take forever
    // Still generate the plan but it will be capped at maxMonths

    let balance = debt.balance;
    let month = 0;
    const maxMonths = 360; // 30 year cap
    const dueDay = debt.dueDate || 15; // Default to 15th if no due date set

    while (balance > 0.01 && month < maxMonths) {
        // Calculate next due date
        // BL-O61: the day was capped at 28 unconditionally, presumably to dodge
        // short months — but that moved every real due date on the 29th-31st
        // back by up to three days, on every instalment of the plan. Clamp to
        // the actual month instead.
        const dueDate = dateInMonth(startDate.getFullYear(), startDate.getMonth() + month + 1, dueDay);

        // Calculate interest for this period
        const interest = balance * monthlyRate;

        // Calculate principal portion
        const actualPayment = Math.min(payment, balance + interest);
        const principal = actualPayment - interest;

        // Update balance
        balance = Math.max(0, balance - principal);

        installments.push({
            id: `proj-${debt.id}-${month}`,
            dueDate: formatLocalDateString(dueDate),
            amount: Math.round(actualPayment * 100) / 100,
            principal: Math.round(principal * 100) / 100,
            interest: Math.round(interest * 100) / 100,
            remainingBalance: Math.round(balance * 100) / 100
        });

        month++;
    }

    return installments;
}

/**
 * Calculate how many months until debt is paid off
 */
export function getMonthsToPayoff(debt: Debt, monthlyPayment: number): number {
    const plan = generatePayoffPlan(debt, monthlyPayment);
    return plan.length;
}

/**
 * Calculate total interest paid over the life of the debt
 */
export function getTotalInterest(debt: Debt, monthlyPayment: number): number {
    const plan = generatePayoffPlan(debt, monthlyPayment);
    return plan.reduce((sum, inst) => sum + inst.interest, 0);
}

/**
 * Get the debt-free date
 */
export function getDebtFreeDate(debt: Debt, monthlyPayment: number): Date | null {
    const plan = generatePayoffPlan(debt, monthlyPayment);
    if (plan.length === 0) return null;
    return new Date(plan[plan.length - 1].dueDate);
}
