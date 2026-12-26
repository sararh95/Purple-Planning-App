import type { Transaction } from '../types';
import { normaliseCategory, spendContribution, transactionMatchesBudget } from '../../functions/src/budgetMatching';

/** One bill of the month. `categories`: where the app books its payment, the first choice first. */
export interface BudgetBill {
    categories: string[];
    amount: number;
    paid: number;
    payments: Transaction[];
}

const cents = (amount: number) => Math.round((amount || 0) * 100);

/**
 * BL-O245: a bill that also has a budget counts one time.
 *
 * Every bill keeps its full amount. A budget adds only the part of its limit
 * that is not already one of its bills, so together they are the larger of the
 * two. A payment for a bill is counted with the bill, in whichever budget it
 * was booked, and never again as spending of that budget. What the payments of
 * a bill hold above the bill, newest first, stays spending of their budget.
 */
export function budgetsBesideBills<B extends { category: string; limit: number; spent?: number }>(budgets: B[], bills: BudgetBill[], monthKey: string) {
    const named = new Map(budgets.map(budget => [normaliseCategory(budget.category), budget]));
    const billed = new Map<B, number>();
    for (const bill of bills) {
        const home = bill.categories.map(category => named.get(normaliseCategory(category))).find(Boolean);
        if (home) billed.set(home, (billed.get(home) ?? 0) + cents(bill.amount));
    }
    // An old payment without a link can match two debts by its text. It still gives its money away once.
    const unused = new Map<Transaction, number>();
    const shares = bills.flatMap(bill => {
        let left = cents(bill.paid);
        return bill.payments.filter(row => row.date?.slice(0, 7) === monthKey)
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(row => {
                const open = unused.get(row) ?? Math.max(0, cents(spendContribution(row)));
                const share = Math.min(left, open);
                left -= share;
                unused.set(row, open - share);
                return { row, share };
            });
    });
    return budgets.map(budget => {
        const rest = Math.max(0, cents(budget.limit) - (billed.get(budget) ?? 0));
        const booked = shares.reduce((sum, { row, share }) => transactionMatchesBudget(row, budget) ? sum + share : sum, 0);
        const spent = Math.max(0, cents(budget.spent ?? 0) - booked);
        return { budget, hasBills: (billed.get(budget) ?? 0) > 0, amount: rest / 100, paid: Math.min(rest, spent) / 100 };
    }).filter(row => row.amount > 0);
}
