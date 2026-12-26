import type { BNPLPlan, Debt, Goal } from '../types';
import { formatCurrency } from './currency';

/**
 * The question a delete asks first — bug hunt card D1, `BL-O182`.
 *
 * DEBT_SPEC A7: "Deleting anything states its blast radius before it happens."
 * Each message says what goes and what stays, and matches what the delete
 * command really does: `deleteBNPLPlan` removes one plan document;
 * `deleteDebt` removes a provider's plans, the debt, and its linked account.
 * Neither removes a transaction, so payments and charges stay.
 */
export interface DeleteQuestion { title: string; message: string; confirmText: string }

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const staysLine = (count: number, word: string) => count === 0
    ? `No ${word} is removed.`
    : `Its ${plural(count, word)} ${count === 1 ? 'stays' : 'stay'} in your history.`;
/** null: no linked account. '': linked, but the browser cannot see its name. */
const linkedLine = (linkedAccountName: string | null) => linkedAccountName === null ? ''
    : linkedAccountName ? ` Its linked account ${linkedAccountName} goes too.` : ' Its linked account goes too.';
/** BL-O449: said for a card, on both ways to delete one. */
export const CARD_PAYMENTS_LINE = 'Its past payments still do not count as spending, except for interest.';
const FINAL = 'This cannot be undone.';

export function planDeleteQuestion(plan: Pick<BNPLPlan, 'merchant' | 'installments' | 'remainingBalance'>, providerName: string, payments: number): DeleteQuestion {
    const count = Array.isArray(plan.installments) ? plan.installments.length : 0;
    const owed = (plan.remainingBalance || 0) > 0 ? `, including ${formatCurrency(plan.remainingBalance)} still owed` : '';
    return {
        title: `Delete ${plan.merchant}?`,
        message: `Delete the ${plan.merchant} plan from ${providerName}? Its ${plural(count, 'installment')} go with it${owed}. ${staysLine(payments, 'payment')} ${FINAL}`,
        confirmText: 'Delete plan'
    };
}

export function providerDeleteQuestion(providerName: string, planNames: string[], payments: number, linkedAccountName: string | null): DeleteQuestion {
    const plans = planNames.length
        ? `Delete ${providerName} and its ${plural(planNames.length, 'plan')} (${planNames.join(', ')})? The plans and their installments go with it.`
        : `Delete ${providerName}? It has no plans.`;
    return {
        title: `Delete ${providerName}?`,
        message: `${plans}${linkedLine(linkedAccountName)} ${staysLine(payments, 'payment')} ${FINAL}`,
        confirmText: 'Delete provider'
    };
}

/** A goal only marks cash that is already in an account, so no balance and no transaction goes with it. */
export function goalDeleteQuestion(goal: Pick<Goal, 'name' | 'savedAmount'>): DeleteQuestion {
    const reserved = (goal.savedAmount || 0) > 0 ? ` The ${formatCurrency(goal.savedAmount)} set aside for it is no longer reserved.` : '';
    return {
        title: `Delete ${goal.name}?`,
        message: `Delete ${goal.name}? Its target, date and monthly plan go with it.${reserved} No account balance and no transaction changes. ${FINAL}`,
        confirmText: 'Delete goal'
    };
}

export function debtDeleteQuestion(debt: Pick<Debt, 'name' | 'balance'>, transactions: number, linkedAccountName: string | null, cardPayments = 0): DeleteQuestion {
    const balance = debt.balance || 0;
    const owed = balance < 0 ? `${formatCurrency(-balance)} credit` : `${formatCurrency(balance)} owed`;
    return {
        title: `Delete ${debt.name}?`,
        message: `Delete ${debt.name} (${owed})?${linkedLine(linkedAccountName)} ${staysLine(transactions, 'transaction')}${cardPayments > 0 ? ` ${CARD_PAYMENTS_LINE}` : ''} ${FINAL}`,
        confirmText: 'Delete debt'
    };
}
