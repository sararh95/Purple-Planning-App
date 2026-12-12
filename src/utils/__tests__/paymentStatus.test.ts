import { describe, it, expect } from 'vitest';
import { isDebtPayment, paymentStatusFor } from '../paymentStatus';
import { Transaction } from '../../types';

/**
 * The one rule for "was this debt paid this month" — spec `A5`, `BL-O111`,
 * `BL-O121`.
 *
 * The four implementations this replaces were all booleans over a fuzzy match.
 * These tests pin the two things that changes: amounts are SUMMED so a partial
 * payment is expressible, and an explicit `linkedDebtId` beats any guess.
 */

const AUG = '2026-08';

const tx = (over: Partial<Transaction>): Transaction => ({
    id: Math.random().toString(36).slice(2),
    date: '2026-08-10',
    amount: 100,
    description: 'payment',
    category: 'Debt',
    type: 'expense',
    ...over
} as Transaction);

const amex = { id: 'd1', name: 'Amex', minPayment: 200 };

describe('paymentStatusFor — the state', () => {
    it('does not invent a new obligation for a paid-off debt with no payment this month', () => {
        expect(paymentStatusFor({ ...amex, balance: 0 } as any, [], AUG)).toMatchObject({ state: 'paid', expected: 0, remaining: 0 });
    });
    it('is unpaid when nothing matched', () => {
        const s = paymentStatusFor(amex, [], AUG);
        expect(s).toMatchObject({ state: 'unpaid', paid: 0, expected: 200, remaining: 200 });
    });

    it('is PARTIAL for a payment short of the target — BL-O111', () => {
        // The defect in one assertion. $50 against a $200 minimum used to render
        // "Paid" with a tick and remove the Pay button, so the other $150 could
        // not be logged from the card.
        const s = paymentStatusFor(amex, [tx({ amount: 50, linkedDebtId: 'd1' })], AUG);
        expect(s.state).toBe('partial');
        expect(s.paid).toBe(50);
        expect(s.remaining).toBe(150);
    });

    it('is paid when the payments reach the target', () => {
        const s = paymentStatusFor(amex, [tx({ amount: 200, linkedDebtId: 'd1' })], AUG);
        expect(s).toMatchObject({ state: 'paid', paid: 200, remaining: 0 });
    });

    it('adds several payments up rather than taking the first', () => {
        // The old rules stopped at the first match, so this month read as paid
        // from the moment of the $20.
        const s = paymentStatusFor(amex, [
            tx({ amount: 20, linkedDebtId: 'd1', date: '2026-08-02' }),
            tx({ amount: 80, linkedDebtId: 'd1', date: '2026-08-09' }),
            tx({ amount: 100, linkedDebtId: 'd1', date: '2026-08-20' })
        ], AUG);
        expect(s).toMatchObject({ state: 'paid', paid: 200, remaining: 0 });
    });

    it('is overpaid past the target, and never reports negative remaining', () => {
        const s = paymentStatusFor(amex, [tx({ amount: 260, linkedDebtId: 'd1' })], AUG);
        expect(s.state).toBe('overpaid');
        expect(s.remaining).toBe(0);
    });

    it('prefers targetPayment over minPayment when one is set', () => {
        const s = paymentStatusFor(
            { id: 'd1', name: 'Amex', minPayment: 200, targetPayment: 500 },
            [tx({ amount: 200, linkedDebtId: 'd1' })],
            AUG
        );
        expect(s).toMatchObject({ expected: 500, state: 'partial', remaining: 300 });
    });

    it('treats any payment as settling a debt with no target', () => {
        const s = paymentStatusFor({ id: 'd1', name: 'Amex' }, [tx({ amount: 5, linkedDebtId: 'd1' })], AUG);
        expect(s.state).toBe('paid');
    });
});

describe('paymentStatusFor — matching', () => {
    it('counts a linked payment whatever it is called or costs', () => {
        // The link is the fact. The old heuristics would have missed this on
        // both the name and the amount.
        const s = paymentStatusFor(amex, [
            tx({ amount: 7.5, linkedDebtId: 'd1', description: 'random text' })
        ], AUG);
        expect(s.paid).toBe(7.5);
        expect(s.usedFallback).toBe(false);
    });

    it('ignores another month entirely', () => {
        const s = paymentStatusFor(amex, [
            tx({ amount: 200, linkedDebtId: 'd1', date: '2026-07-31' }),
            tx({ amount: 200, linkedDebtId: 'd1', date: '2026-09-01' })
        ], AUG);
        expect(s.state).toBe('unpaid');
    });

    it('ignores income and transfers — only a payment is a payment', () => {
        const s = paymentStatusFor(amex, [
            tx({ amount: 200, linkedDebtId: 'd1', type: 'income' }),
            tx({ amount: 200, linkedDebtId: 'd1', type: 'transfer' })
        ], AUG);
        expect(s.state).toBe('unpaid');
    });

    it('falls back to name and amount only for UNLINKED records', () => {
        const s = paymentStatusFor(amex, [
            tx({ amount: 199, description: 'Amex autopay' })   // no link, pre-link era
        ], AUG);
        expect(s.paid).toBe(199);
        expect(s.usedFallback).toBe(true);
    });

    it('never steals a payment that names a DIFFERENT debt', () => {
        // The heuristic's worst failure mode: a payment explicitly toward the
        // Visa, whose description happens to mention Amex, must not be counted
        // against the Amex as well.
        const s = paymentStatusFor(amex, [
            tx({ amount: 200, linkedDebtId: 'other', description: 'Amex balance transfer to Visa' })
        ], AUG);
        expect(s.state).toBe('unpaid');
    });

    it('does not count one transaction twice', () => {
        // Matches the link AND the name AND the amount. Still $200.
        const s = paymentStatusFor(amex, [
            tx({ amount: 200, linkedDebtId: 'd1', description: 'Amex payment' })
        ], AUG);
        expect(s.paid).toBe(200);
        expect(s.payments).toHaveLength(1);
    });

    it('does not let a similar amount alone settle the debt — BL-O121', () => {
        // A $205 charge in the same month with an unrelated description is not
        // this card's minimum, however close the number is.
        const s = paymentStatusFor(amex, [tx({ amount: 205, description: 'Netflix annual' })], AUG);
        expect(s.state).toBe('unpaid');
    });

    it('does not let a name alone settle it either', () => {
        const s = paymentStatusFor(amex, [tx({ amount: 12, description: 'Amex fee' })], AUG);
        expect(s.state).toBe('unpaid');
    });

    it('reports the most recent payment date', () => {
        const s = paymentStatusFor(amex, [
            tx({ amount: 100, linkedDebtId: 'd1', date: '2026-08-03' }),
            tx({ amount: 100, linkedDebtId: 'd1', date: '2026-08-21' })
        ], AUG);
        expect(s.paidOnDate).toBe('2026-08-21');
    });

    it('survives missing or malformed input rather than throwing', () => {
        expect(paymentStatusFor(null, [], AUG).state).toBe('unpaid');
        expect(paymentStatusFor(amex, null, AUG).state).toBe('unpaid');
        expect(paymentStatusFor({ id: 'd1' }, [tx({ description: 'x' })], AUG).state).toBe('unpaid');
        expect(paymentStatusFor(amex, [tx({ date: undefined as never })], AUG).state).toBe('unpaid');
    });
});

/**
 * B5, `BL-O139`: a purchase charged TO a card is not a payment toward it.
 *
 * `charge` is the row Add Expense really writes for an expense with Paid From
 * set to a card (`addExpense` in FinanceContext): `type: 'expense'`,
 * `sourceDebtId` set, no `linkedDebtId`. Its description names the card and
 * its amount sits within $10 of the minimum, which is all the name fallback
 * asked for, so the fee read as the month's payment.
 */
describe('isDebtPayment: a charge is not a payment (B5, BL-O139)', () => {
    const card = { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, minPayment: 25, rate: 20 };
    const visa = { id: 'visa', name: 'Visa', type: 'credit_card', balance: 500, minPayment: 25, rate: 20 };
    const charge = (sourceDebtId: string): Transaction => ({
        id: 'fee', date: '2026-08-10', amount: 30, description: 'Amex annual fee', category: 'General',
        type: 'expense', isRecurring: false, linkedDebtId: undefined, sourceAccountId: undefined, sourceDebtId
    });

    it('does not count a charge to the card that names it as paying it', () => {
        expect(isDebtPayment(card, charge('amex'))).toBe(false);
        expect(paymentStatusFor(card, [charge('amex')], AUG)).toMatchObject({ state: 'unpaid', paid: 0, remaining: 25, usedFallback: false });
    });

    it('does not count a charge to ANOTHER card whose text names this one', () => {
        expect(isDebtPayment(card, charge('visa'))).toBe(false);
        expect(paymentStatusFor(card, [charge('visa')], AUG).state).toBe('unpaid');
    });

    it('still counts an old unlinked payment by name and amount', () => {
        expect(isDebtPayment(card, tx({ amount: 25, description: 'Amex autopay' }))).toBe(true);
    });

    it('still counts a linked payment paid from another card, on the linked debt only', () => {
        const payment = tx({ amount: 25, description: 'Payment for Amex', category: 'Amex', linkedDebtId: 'amex', sourceDebtId: 'visa' });
        expect(isDebtPayment(card, payment)).toBe(true);
        expect(isDebtPayment(visa, payment)).toBe(false);
    });
});
