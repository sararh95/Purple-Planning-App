import type { Transaction } from '../types';

type AllocatableLoan = { id: string; balance: number; studentLoanDetails?: { originalPrincipal?: number; originationFee?: number } };

export function allocationMonths(start: string, end: string) {
    const valid = /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!valid.test(start) || !valid.test(end)) return 0;
    const [sy, sm] = start.split('-').map(Number);
    const [ey, em] = end.split('-').map(Number);
    return Math.max(0, (ey - sy) * 12 + em - sm + 1);
}

/** Income rows are the money scheduled, including legacy rows and Income edits.
 * Allocation records are history only; round each income amount to whole cents. */
export function loanAllocationPlan(loan: AllocatableLoan, transactions: readonly Transaction[], start: string, end: string, requested?: number) {
    const cents = (value: number) => Math.round(value * 100);
    const principal = loan.studentLoanDetails?.originalPrincipal ?? loan.balance;
    const disbursementCents = Math.max(0, cents(principal) - cents(loan.studentLoanDetails?.originationFee ?? 0));
    let allocatedCents = 0;
    for (const row of transactions.filter(row => row.linkedDebtId === loan.id
        && row.type === 'income' && row.category === 'Student Loan Income')) {
        const total = cents(row.amount);
        // An unreadable income row must not make more money available.
        allocatedCents += Number.isSafeInteger(total) && total >= 0 ? total : Infinity;
    }
    const remainingCents = Number.isSafeInteger(disbursementCents)
        ? Math.max(0, disbursementCents - allocatedCents) : 0;
    const monthsCount = allocationMonths(start, end);
    const amountCents = requested === undefined ? remainingCents : cents(requested);
    let error = '';
    if (!Number.isFinite(allocatedCents)) error = 'An earlier allocation needs review before you can allocate more.';
    else if (remainingCents === 0) error = 'This loan has no money left to allocate.';
    else if (monthsCount < 1 || monthsCount > 12) error = 'Choose a valid period of 1 to 12 months.';
    else if (!Number.isSafeInteger(amountCents) || amountCents <= 0
        || (requested !== undefined && Math.abs(requested * 100 - amountCents) > 0.000001)) error = 'Enter an amount greater than zero, in dollars and cents.';
    else if (amountCents > remainingCents) error = 'That amount is more than this loan has left to allocate.';
    const monthlyCents = error ? 0 : Math.floor(amountCents / monthsCount);
    const lastCents = error ? 0 : amountCents - monthlyCents * (monthsCount - 1);
    return {
        disbursement: disbursementCents / 100, allocated: allocatedCents / 100, remaining: remainingCents / 100,
        amount: error ? 0 : amountCents / 100, monthsCount, error,
        monthlyAmount: monthlyCents / 100, lastMonthAmount: lastCents / 100,
        amounts: error ? [] : Array.from({ length: monthsCount }, (_, i) => (i === monthsCount - 1 ? lastCents : monthlyCents) / 100),
    };
}
