import type { Debt, Transaction } from '../types';

/** H3 / BL-O152: display only. Purchases count when bought; card principal is
 * shown separately. Loans/BNPL and missing links remain full spending because
 * their purchases were never recorded. Never use the legacy name guess here.
 * Missing principal means the full payment is principal, as on the server.
 */
export function spendingTotals(rows: readonly Transaction[], debts: readonly Debt[]) {
    let spending = 0;
    let debtPayments = 0;
    for (const row of rows) {
        if (row.type !== 'expense') continue;
        const amount = Math.round(row.amount * 100);
        const isCardPayment = !!row.linkedDebtId && debts.some(debt => debt.id === row.linkedDebtId && debt.type === 'credit_card');
        const principal = isCardPayment ? Math.max(0, Math.min(amount, Math.round((row.principalAmount ?? row.amount) * 100))) : 0;
        spending += amount - principal;
        debtPayments += principal;
    }
    return { spending: spending / 100, debtPayments: debtPayments / 100 };
}
