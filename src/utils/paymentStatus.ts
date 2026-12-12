import { Debt, Transaction } from '../types';
import { debtSchedule, type ScheduledDebt } from './debtSchedule';
import { getCurrentMonthId } from './dateUtils';

/**
 * Was this debt paid this month, and how much of it — one rule, used everywhere.
 *
 * Spec `A5`, ledger `BL-O111` and `BL-O121`. There were FOUR implementations and
 * they disagreed:
 *
 * | Where | How it decided "paid" |
 * |---|---|
 * | `useCalendarEvents` (events) | description contains the debt name AND amount within $10 |
 * | `useCalendarEvents` (obligations) | the same rule, over a different transaction list |
 * | `Expenses` → `DebtCard` | `linkedDebtId` match OR category equals the name |
 * | `DebtCard` | ANY transaction that month, in whatever list it was handed |
 *
 * Two defects fall out of that, and the second is the expensive one:
 *
 * 1. **Every rule is a boolean.** A $50 payment against a $200 target rendered
 *    "Paid $50" with a green tick and REMOVED the Pay button, so the remaining
 *    $150 could not be logged from the card (`BL-O111`). The obligations card
 *    then credited the *projected* amount rather than the paid one, overstating
 *    the total paid as well.
 * 2. **They guess when they do not have to.** Most debt payments already carry
 *    `linkedDebtId` — the exact link these heuristics are approximating.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *
 * **The link wins.** A transaction naming this debt counts, whatever it is
 * called and whatever it is for. The name-and-amount heuristic is a documented
 * fallback for records written before the link existed, and never overrides it.
 *
 * **Amounts are summed, not tested for existence.** That is what makes
 * `partial` and `overpaid` expressible at all.
 *
 * One honest limitation, stated rather than hidden: a *partial* payment can only
 * be recognised on a LINKED transaction. The fallback needs the amount to sit
 * near what was expected in order to believe a loose name match at all, so an
 * unlinked $50 against a $200 minimum is not attributed to this debt. It cannot
 * be, safely — that is the same guess that let a $60 charge settle a $65
 * minimum. Linked payments have no such limit.
 *
 * Dates are compared as `YYYY-MM` string prefixes. No parsing, no timezone, and
 * no `new Date('2026-08-01').getMonth()` reading local off a UTC midnight —
 * which is the defect class the whole codebase moved away from.
 */

export type PaymentState = 'unpaid' | 'partial' | 'paid' | 'overpaid';

export interface PaymentStatus {
    state: PaymentState;
    /** Total actually paid toward this debt in the month. */
    paid: number;
    /** What was due — `targetPayment` when set, else `minPayment`. From this month
     *  on, never more than this month's payments plus what is still owed (BL-O186). */
    expected: number;
    /** Still owed this month. Floored at 0; never negative on an overpayment. */
    remaining: number;
    /** The matched transactions, newest first. */
    payments: Transaction[];
    /** The most recent matched payment's date, or undefined. */
    paidOnDate?: string;
    /** True when any match came from the fallback rather than an explicit link. */
    usedFallback: boolean;
}

/** How far an UNLINKED payment may sit from the expected amount and still count. */
const FALLBACK_TOLERANCE = 10;

const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface PaymentStatusDebt extends ScheduledDebt {
    id: string;
    balance?: number | null;
    name?: string | null;
    minPayment?: number | null;
    targetPayment?: number | null;
}

/**
 * Is this transaction a payment toward this debt? Month-independent.
 *
 * Exported because two callers need the same answer for different reasons:
 * `paymentStatusFor` sums a month of them, and the Expenses page lists a debt's
 * recent payments. That list used to be built with its own filter
 * (`linkedDebtId === debt.id || category === debt.name`) — a fifth rule, and a
 * different one again, which meant the payments a card DISPLAYED and the
 * payments it COUNTED were not necessarily the same set.
 *
 * The link is checked first and settles it either way: a transaction naming a
 * DIFFERENT debt is rejected outright rather than falling through to the
 * heuristic, or a balance transfer mentioning both cards would be counted
 * against each of them.
 *
 * A row charged TO a card (`sourceDebtId`) never reaches the name guess either
 * (`BL-O139`). It is a purchase that raises a debt, not a payment that lowers
 * one, and its description often names the card ("Amex annual fee"). The guess
 * is only for old payment rows, which never carry `sourceDebtId`.
 */
export const isDebtPayment = (
    debt: PaymentStatusDebt | null | undefined,
    transaction: Transaction | null | undefined
): boolean => {
    if (!debt?.id || !transaction || transaction.type !== 'expense') return false;
    if (transaction.linkedDebtId === debt.id) return true;
    if (transaction.linkedDebtId) return false;
    if (transaction.sourceDebtId) return false;

    const name = (debt.name || '').trim().toLowerCase();
    if (!name || typeof transaction.description !== 'string') return false;
    if (!transaction.description.toLowerCase().includes(name)) return false;

    const candidates = debt.frequency === 'weekly' || debt.frequency === 'bi-weekly'
        ? [debt.minPayment || 0, debt.targetPayment || 0] : [debt.targetPayment || debt.minPayment || 0];
    return candidates.some(value => value > 0 && Math.abs((transaction.amount || 0) - round2(value)) < FALLBACK_TOLERANCE);
};

/**
 * @param monthKey `YYYY-MM`. Callers hold a Date or a year/month pair; format it
 *   once at the edge rather than teaching this function about Date semantics.
 * @param currentMonth `YYYY-MM` of today. Callers that hold their own "today"
 *   pass it; everyone else gets the local clock.
 *
 * BL-O186: the app asks only for what a debt owes. The schedule says what the
 * plan asks (minimum or target); `balance` says what is owed now. For this
 * month and later ones the ask is capped at what was paid this month plus what
 * is still owed, because `balance` is already lowered by this month's payments:
 * capping at the balance alone would count a part payment twice. A past month
 * is not capped. `balance` is today's figure, and a past month's ask must not
 * move with it.
 */
export const paymentStatusFor = (
    debt: PaymentStatusDebt | null | undefined,
    transactions: readonly Transaction[] | null | undefined,
    monthKey: string,
    currentMonth: string = getCurrentMonthId()
): PaymentStatus => {
    const scheduled = round2(debtSchedule(debt, monthKey).reduce((sum, row) => sum + row.amount, 0));
    const owed = typeof debt?.balance === 'number' && debt.balance > 0 && monthKey >= currentMonth ? debt.balance : Infinity;
    let expected = round2(Math.min(scheduled, owed));
    const empty: PaymentStatus = {
        state: 'unpaid', paid: 0, expected, remaining: expected, payments: [], usedFallback: false
    };
    if (!debt?.id || !Array.isArray(transactions)) return empty;

    const payments = transactions
        .filter(t => typeof t?.date === 'string' && t.date.slice(0, 7) === monthKey)
        .filter(t => isDebtPayment(debt, t))
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (payments.length === 0) return (typeof debt.balance === 'number' && debt.balance <= 0)
        || (expected === 0 && !!debt.startDate && (debt.frequency === 'weekly' || debt.frequency === 'bi-weekly'))
        ? { ...empty, state: 'paid', expected: 0, remaining: 0 } : empty;

    const paid = round2(payments.reduce((sum, t) => sum + (t.amount || 0), 0));
    const usedFallback = payments.some(t => t.linkedDebtId !== debt.id);
    expected = round2(Math.min(scheduled, paid + owed)); // BL-O186: the payment counts once
    // From this month on, a settled balance has no unpaid obligation. Keep actual
    // payments as history without asking for the unused part of an old target.
    if (monthKey >= currentMonth && typeof debt.balance === 'number' && debt.balance <= 0) expected = Math.min(expected, paid);

    let state: PaymentState;
    if (paid <= 0) state = 'unpaid';
    // No target to measure against — any payment settles what we know of.
    else if (expected <= 0) state = 'paid';
    else if (paid > expected + 0.005) state = 'overpaid';
    else if (paid >= expected - 0.005) state = 'paid';
    else state = 'partial';

    return {
        state,
        paid,
        expected,
        remaining: round2(Math.max(0, expected - paid)),
        payments,
        paidOnDate: payments[0]?.date,
        usedFallback
    };
};

/**
 * Allocate the month's actual payments once, in due-date order. The capped
 * `expected` (BL-O186) is shared out in the same order, so a weekly debt that
 * owes less than its month asks for it across its first rows, and later rows
 * drop out.
 */
export function debtOccurrenceStatus(debt: PaymentStatusDebt, transactions: readonly Transaction[], monthKey: string, currentMonth?: string) {
    const status = paymentStatusFor(debt, transactions, monthKey, currentMonth);
    const chronological = [...status.payments].reverse();
    let expectedLeft = Math.round(status.expected * 100);
    let allocated = 0;
    return debtSchedule(debt, monthKey).flatMap(row => {
        const amount = Math.min(Math.round(row.amount * 100), expectedLeft);
        expectedLeft -= amount;
        if (amount <= 0) return [];
        const paid = Math.min(amount, Math.max(0, Math.round(status.paid * 100) - allocated));
        const threshold = allocated + paid;
        allocated += amount;
        let cumulative = 0;
        const payingRow = paid > 0 ? chronological.find(payment => { cumulative += Math.round(payment.amount * 100); return cumulative >= threshold; }) : undefined;
        return [{ ...row, amount: amount / 100, paidAmount: paid / 100, isPaid: paid >= amount, paidOnDate: payingRow?.date }];
    });
}
