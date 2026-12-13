import type { Debt, Transaction } from '../types';

/** H3: Purchases count when charged. Only a payment linked to an existing
 * credit card is split into spending and principal. Missing principal means
 * the full payment is principal, as on the server.
 */
export function cardPaymentBreakdown(row: Transaction, debts: readonly Debt[]) {
    if (row.type !== 'expense' || !row.linkedDebtId
        || !debts.some(debt => debt.id === row.linkedDebtId && debt.type === 'credit_card')) return undefined;

    const amountCents = Math.round(row.amount * 100);
    const principalCents = Math.max(0, Math.min(amountCents, Math.round((row.principalAmount ?? row.amount) * 100)));
    return { spendingCents: amountCents - principalCents, principalCents };
}

export function spendingTotals(rows: readonly Transaction[], debts: readonly Debt[]) {
    let spending = 0;
    let debtPayments = 0;
    for (const row of rows) {
        if (row.type !== 'expense') continue;
        const payment = cardPaymentBreakdown(row, debts);
        spending += payment?.spendingCents ?? Math.round(row.amount * 100);
        debtPayments += payment?.principalCents ?? 0;
    }
    return { spending: spending / 100, debtPayments: debtPayments / 100 };
}
