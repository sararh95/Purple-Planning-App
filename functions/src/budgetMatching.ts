/**
 * THE single rule for what counts toward `budget.spent`.
 *
 * BL-O42 / BL-O39 / BL-O69: there were THREE implementations with three rule
 * sets, so the Budget page and the Dashboard could disagree, and the nightly
 * reconcile did not heal drift — it manufactured it at 03:10 every night by
 * overwriting the trigger's figure with a differently-computed one.
 *
 *   trigger    exact, CASE-SENSITIVE category; expenses only
 *   reconcile  category OR description, both lowercased; income subtracted
 *   client     category exact; income subtracted; month-scoped
 *
 * The rule below is the client's, because that is what the Budget page has been
 * showing all along — so the stored field now agrees with the number the user
 * already sees, rather than the reverse. Three deliberate choices:
 *
 * 1. CASE-INSENSITIVE. "Groceries" and "groceries" are one budget, not two.
 *    The app already compares this way when picking a subscription's category.
 *
 * 2. NO DESCRIPTION MATCHING. The reconcile matched `description` too, which
 *    DOUBLE-COUNTS: a transaction categorised "Entertainment" and described
 *    "Netflix" landed in both budgets, so the sum of `spent` exceeded what was
 *    actually spent. It was there to make per-subscription budgets work, but
 *    that is already handled upstream — AddExpenseModal's "Smart Category
 *    Matching" sets the category TO the subscription name when a budget for it
 *    exists. Matching on category alone is therefore sufficient and honest.
 *
 * 3. INCOME SUBTRACTS. A refund in a category reduces what was spent there.
 *    This means `spent` can legitimately go NEGATIVE when a refund exceeds the
 *    month's spending, which is why budgetSchema.spent has no `.min(0)` — see
 *    BL-O59, where that constraint made such a budget impossible to edit.
 */

export interface BudgetLike {
    category?: string;
    month?: string | null;
}

export interface TransactionLike {
    category?: string;
    amount?: number;
    type?: string;
    date?: string;
}

/** Normalises a category for comparison. */
export const normaliseCategory = (value: unknown): string =>
    String(value ?? "").toLowerCase().trim();

/**
 * The month a transaction belongs to, as YYYY-MM.
 *
 * BL-O37: this used to be `new Date(t.date)` then `.getFullYear()`/`.getMonth()`,
 * which reads the container's timezone. On a UTC server that is correct by luck;
 * anywhere west of UTC a transaction dated the 1st lands in the previous month.
 * The string already carries the answer — split it.
 */
export const monthKeyOf = (date: string): string => (date ?? "").slice(0, 7);

/** Does this budget apply to this month? Global budgets (no month) always do. */
export const budgetAppliesToMonth = (budget: BudgetLike, monthKey: string): boolean =>
    !budget.month || budget.month === monthKey;

/** Does this transaction count toward this budget at all? */
export const transactionMatchesBudget = (tx: TransactionLike, budget: BudgetLike): boolean => {
    if (!budget.category) return false;
    if (tx.type !== "expense" && tx.type !== "income") return false;
    return normaliseCategory(tx.category) === normaliseCategory(budget.category);
};

/** Signed contribution of one transaction: expenses add, income subtracts. */
export const spendContribution = (tx: TransactionLike): number => {
    const amount = tx.amount || 0;
    if (tx.type === "expense") return amount;
    if (tx.type === "income") return -amount;
    return 0;
};

/** Recomputes `spent` for one budget from scratch. Used by the reconcile. */
export const computeSpent = (transactions: TransactionLike[], budget: BudgetLike, monthKey: string): number => {
    if (!budgetAppliesToMonth(budget, monthKey)) return 0;
    return transactions.reduce(
        (sum, tx) => (transactionMatchesBudget(tx, budget) ? sum + spendContribution(tx) : sum),
        0
    );
};
