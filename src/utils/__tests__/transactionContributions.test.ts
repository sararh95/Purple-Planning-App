import { describe, it, expect } from 'vitest';
import { chargeContribution, debtContribution } from '../../../functions/src/transactionContributions';

/**
 * The two rules that decide whether a debt's balance moves, and which way.
 *
 * `debtContribution` is a payment TOWARD a debt; `chargeContribution` is a
 * purchase charged TO one. They are mirror images and both were previously
 * reachable only through the emulator cascade suite — which is to say, not
 * reachable at all anywhere the functions emulator cannot boot.
 *
 * `debtContribution` is the rule that cost a student loan its own value
 * (`BL-O107`): it used to be `transaction.amount` with no type check, so the
 * income row `addLoanAllocation` writes each month was read as a repayment.
 */

describe('debtContribution — paying a debt down', () => {
    it('reduces principal only while the full expense includes interest', () => {
        expect(debtContribution({ type: 'expense', amount: 150, principalAmount: 100 } as any)).toBe(100);
        expect(debtContribution({ type: 'expense', amount: 50, principalAmount: 0 } as any)).toBe(0);
    });
    it('counts an expense, because only paying is paying', () => {
        expect(debtContribution({ type: 'expense', amount: 250 })).toBe(250);
    });

    it('ignores income — BL-O107 in one assertion', () => {
        // A student-loan disbursement arrives as income carrying linkedDebtId,
        // because the Deferred Funds widget matches on exactly that pair. The
        // link is right; reading it as a repayment wrote the loan down by its
        // own value.
        expect(debtContribution({ type: 'income', amount: 12000 })).toBe(0);
    });

    it('ignores transfers and anything unrecognised', () => {
        expect(debtContribution({ type: 'transfer', amount: 100 })).toBe(0);
        expect(debtContribution({ type: 'something-new', amount: 100 })).toBe(0);
    });

    it('treats missing pieces as no contribution rather than NaN', () => {
        expect(debtContribution(null)).toBe(0);
        expect(debtContribution(undefined)).toBe(0);
        expect(debtContribution({ type: 'expense' })).toBe(0);
        expect(debtContribution({ amount: 50 })).toBe(0);
    });
});

describe('chargeContribution — charging TO a liability', () => {
    it('raises the balance for a purchase', () => {
        // Spec B8: a $60 dinner on the Amex means the Amex owes $60 more.
        expect(chargeContribution({ type: 'expense', amount: 60 })).toBe(60);
    });

    it('lowers the balance for a refund credited back to the card', () => {
        // The half `debtContribution`'s note deferred to "the explicit
        // charge/refund model" rather than guessing what an income row meant.
        expect(chargeContribution({ type: 'income', amount: 60 })).toBe(-60);
    });

    it('is the exact inverse of a purchase for the same amount', () => {
        const charge = chargeContribution({ type: 'expense', amount: 42.5 });
        const refund = chargeContribution({ type: 'income', amount: 42.5 });
        expect(charge + refund).toBe(0);
    });

    it('ignores transfers — a card payment is not a charge to the card', () => {
        expect(chargeContribution({ type: 'transfer', amount: 500 })).toBe(0);
    });

    it('treats missing pieces as no movement rather than NaN', () => {
        expect(chargeContribution(null)).toBe(0);
        expect(chargeContribution(undefined)).toBe(0);
        expect(chargeContribution({ type: 'expense' })).toBe(0);
        expect(chargeContribution({ amount: 50 })).toBe(0);
    });
});

describe('the two rules together', () => {
    it('point in opposite directions for the same expense', () => {
        // Paying $100 off the card and charging $100 to it are the same amount
        // and the opposite movement. A transaction carries one link or the
        // other, never both, and this is why that matters.
        const t = { type: 'expense', amount: 100 };
        expect(debtContribution(t)).toBe(100);   // subtracted from the balance
        expect(chargeContribution(t)).toBe(100); // added to the balance
    });
});
