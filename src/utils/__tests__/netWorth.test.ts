import { describe, it, expect } from 'vitest';
import { computeNetWorth, isLiabilityAccount, LIABILITY_ACCOUNT_TYPES } from '../netWorth';

/**
 * Guards BL-O54 — three screens computed net worth three different ways.
 *
 * The two regressions worth naming, because a test asserting one still passes
 * against the other:
 *
 *   1. BNPL counted on both sides (Dashboard).
 *   2. Debts that mirror a liability account counted a second time
 *      (Planning, NetWorthChart).
 *
 * The second is the one the QA sweep missed: it only appears when a liability
 * ACCOUNT exists, because that is what auto-creates the paired debt. Seeding
 * debts on their own — which is what the sweep did — hides it completely.
 */

const account = (type: string, balance: number) => ({ type, balance });
const debt = (balance: number, linkedAccountId?: string) => ({ balance, linkedAccountId });

describe('isLiabilityAccount', () => {
    it.each([...LIABILITY_ACCOUNT_TYPES])('treats %s as a liability', (type) => {
        expect(isLiabilityAccount({ type, balance: -100 })).toBe(true);
    });

    it.each(['checking', 'savings', 'investment'])('treats %s as an asset', (type) => {
        expect(isLiabilityAccount({ type, balance: 100 })).toBe(false);
    });

    it('does not throw on missing or malformed accounts', () => {
        expect(isLiabilityAccount(null)).toBe(false);
        expect(isLiabilityAccount(undefined)).toBe(false);
        expect(isLiabilityAccount({})).toBe(false);
    });
});

describe('computeNetWorth', () => {
    it('counts card credit as an asset while preserving other debt liabilities', () => {
        expect(computeNetWorth([account('checking', 900)], [debt(-50), debt(200)]))
            .toEqual({ assets: 950, liabilities: 200, netWorth: 750 });
    });

    it('counts a legacy card credit once through its signed account', () => {
        expect(computeNetWorth([account('checking', 900), account('credit_card', 50)], [debt(-50, 'card')]))
            .toEqual({ assets: 950, liabilities: 0, netWorth: 950 });
    });
    it('sums plain assets', () => {
        const r = computeNetWorth([account('checking', 2500), account('savings', 1500)], []);
        expect(r).toEqual({ assets: 4000, liabilities: 0, netWorth: 4000 });
    });

    it('counts a BNPL account once, not twice', () => {
        // The Dashboard regression: bnpl was absent from the asset EXCLUSION
        // list but present in the liability list, so -500 was subtracted twice
        // and net worth read -1000.
        const r = computeNetWorth([account('checking', 0), account('bnpl', -500)], []);
        expect(r.assets).toBe(0);
        expect(r.liabilities).toBe(500);
        expect(r.netWorth).toBe(-500);
    });

    it('counts a liability account and its auto-created debt once', () => {
        // THE ONE THE QA SWEEP MISSED. Creating a liability account auto-creates
        // a debt carrying linkedAccountId, so both records describe one card.
        // Planning and NetWorthChart summed every debt and reported -2000.
        const r = computeNetWorth(
            [account('credit_card', -1000)],
            [debt(1000, 'acct-1')]
        );
        expect(r.liabilities).toBe(1000);
        expect(r.netWorth).toBe(-1000);
    });

    it('still counts a debt that has no linked account', () => {
        const r = computeNetWorth([account('checking', 500)], [debt(1200)]);
        expect(r.liabilities).toBe(1200);
        expect(r.netWorth).toBe(-700);
    });

    it('handles linked and unlinked debts together', () => {
        const r = computeNetWorth(
            [account('checking', 3000), account('credit_card', -800)],
            [debt(800, 'acct-cc'), debt(5000)]
        );
        expect(r.assets).toBe(3000);
        expect(r.liabilities).toBe(5800); // 800 from the account + 5000 unlinked
        expect(r.netWorth).toBe(-2800);
    });

    it('is sign-agnostic for liability accounts', () => {
        // Balances are stored negative, but nothing should break if one is
        // positive — |balance| is what feeds the subtraction either way.
        const negative = computeNetWorth([account('loan', -7400)], []);
        const positive = computeNetWorth([account('loan', 7400)], []);
        expect(negative).toEqual(positive);
        expect(negative.netWorth).toBe(-7400);
    });

    it('returns zeroes for empty input', () => {
        expect(computeNetWorth()).toEqual({ assets: 0, liabilities: 0, netWorth: 0 });
        expect(computeNetWorth([], [])).toEqual({ assets: 0, liabilities: 0, netWorth: 0 });
    });

    it('survives null balances and unknown types', () => {
        const r = computeNetWorth(
            [{ type: 'checking' }, { type: undefined, balance: 100 }],
            [{ balance: null }]
        );
        expect(r.netWorth).toBe(100);
    });

    it('agrees with the realistic mixed portfolio a user actually has', () => {
        // checking 2500, savings 1500, a card (-1800 + mirrored debt),
        // a BNPL account (-300 + mirrored debt), one external loan 7400.
        const r = computeNetWorth(
            [
                account('checking', 2500),
                account('savings', 1500),
                account('credit_card', -1800),
                account('bnpl', -300)
            ],
            [debt(1800, 'acct-cc'), debt(300, 'acct-bnpl'), debt(7400)]
        );
        expect(r.assets).toBe(4000);
        expect(r.liabilities).toBe(9500); // 1800 + 300 + 7400
        expect(r.netWorth).toBe(-5500);
    });
});
