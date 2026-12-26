import type { Debt, Transaction } from '../types';

/** What the sums need to know of a debt. A deleted card leaves only this (BL-O449). */
export type SpendingDebt = Pick<Debt, 'id' | 'type'>;

/** Live debts, plus deleted cards. A live debt wins over a note with its id. */
export function debtsForSpending(debts: readonly SpendingDebt[], deletedCards: readonly SpendingDebt[]): SpendingDebt[] {
    const live = new Set(debts.map(debt => debt.id));
    return [...debts, ...deletedCards.filter(card => !live.has(card.id))];
}

/** H3: Purchases count when charged. Only a payment linked to a
 * credit card, live or deleted, is split into spending and principal. Missing principal means
 * the full payment is principal, as on the server.
 */
export function cardPaymentBreakdown(row: Transaction, debts: readonly SpendingDebt[]) {
    if (row.type !== 'expense' || !row.linkedDebtId
        || !debts.some(debt => debt.id === row.linkedDebtId && debt.type === 'credit_card')) return undefined;

    const amountCents = Math.round(row.amount * 100);
    const principalCents = Math.max(0, Math.min(amountCents, Math.round((row.principalAmount ?? row.amount) * 100)));
    return { spendingCents: amountCents - principalCents, principalCents };
}

export function spendingTotals(rows: readonly Transaction[], debts: readonly SpendingDebt[]) {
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
