import { describe, it, expect } from 'vitest';
import { computeNetWorth } from '../netWorth';

// Balances are in dollars. Accounts carry ids so a debt's linkedAccountId can match them.
const card = (id: string, balance: number) => ({ id, type: 'credit_card', balance });
const acct = (id: string, type: string, balance: number) => ({ id, type, balance });
const debt = (balance: number | null, linkedAccountId?: string | null) => ({ balance, linkedAccountId });
const cents = (n: number) => Math.round(n * 100);
const run = (accounts: any[], debts: any[]) => {
    const r = computeNetWorth(accounts, debts);
    return { assets: cents(r.assets), liabilities: cents(r.liabilities), netWorth: cents(r.netWorth) };
};
const want = (assets: number, liabilities: number, netWorth: number) =>
    ({ assets: cents(assets), liabilities: cents(liabilities), netWorth: cents(netWorth) });

describe('computeNetWorth: old card pair (a debt linked to an existing credit_card account)', () => {
    it('(1) drifted pair uses the debt: debt 600 / mirror -500', () => {
        expect(run([card('m', -500)], [debt(600, 'm')])).toEqual(want(0, 600, -600));
    });

    it('(2) credit pair uses the debt: debt -100 / mirror +50', () => {
        expect(run([card('m', 50)], [debt(-100, 'm')])).toEqual(want(100, 0, 100));
    });

    it('(3) paid-off drift shows no false asset: debt 0 / mirror +100', () => {
        expect(run([card('m', 100)], [debt(0, 'm')])).toEqual(want(0, 0, 0));
    });

    it('(7) mixed: checking 3000, pair 800 / -700, unlinked debt 5000', () => {
        expect(run([acct('c', 'checking', 3000), card('m', -700)], [debt(800, 'm'), debt(5000, null)]))
            .toEqual(want(3000, 5800, -2800));
    });

    it('(7b) the same mix with the lists in the other order', () => {
        expect(run([card('m', -700), acct('c', 'checking', 3000)], [debt(5000, null), debt(800, 'm')]))
            .toEqual(want(3000, 5800, -2800));
    });

    it('(8) two debts on one mirror: both count, the mirror is skipped once', () => {
        expect(run([card('m', -500)], [debt(600, 'm'), debt(-100, 'm')])).toEqual(want(100, 600, -500));
    });

    it('(8b) the same two debts in the other order', () => {
        expect(run([card('m', -500)], [debt(-100, 'm'), debt(600, 'm')])).toEqual(want(100, 600, -500));
    });

    it('a positive debt with a positive mirror: debt 100 / mirror +50', () => {
        expect(run([card('m', 50)], [debt(100, 'm')])).toEqual(want(0, 100, -100));
    });

    it('a debt with a null balance counts 0 and the mirror is still skipped', () => {
        expect(run([card('m', -300)], [debt(null, 'm')])).toEqual(want(0, 0, 0));
    });

    it('two separate pairs', () => {
        expect(run([card('a', -50), card('b', -10)], [debt(100, 'a'), debt(-20, 'b')])).toEqual(want(20, 100, -80));
    });

    it('a pair beside a normal card account with no debt', () => {
        expect(run([card('m', -500), card('x', -300)], [debt(600, 'm')])).toEqual(want(0, 900, -900));
    });

    it('zero balances', () => {
        expect(run([card('m', 0)], [debt(0, 'm')])).toEqual(want(0, 0, 0));
    });
});

describe('computeNetWorth: today\'s rule stays for everything that is not an old card pair', () => {
    it('(4) debt 300 linked to a checking account 800: debt skipped, checking counts', () => {
        expect(run([acct('c', 'checking', 800)], [debt(300, 'c')])).toEqual(want(800, 0, 800));
    });

    it('(5) debt 600 linked to a missing account: skipped, counts nothing', () => {
        expect(run([acct('k', 'checking', 1000)], [debt(600, 'gone')])).toEqual(want(1000, 0, 1000));
    });

    it('(6) unlinked debt 200 plus a normal card account -300', () => {
        expect(run([card('x', -300)], [debt(200, null)])).toEqual(want(0, 500, -500));
    });

    it('debt linked to a loan account: skipped, the loan counts as a liability', () => {
        expect(run([acct('l', 'loan', -400)], [debt(300, 'l')])).toEqual(want(0, 400, -400));
    });

    it('debt linked to a bnpl account: skipped, the account counts as a liability', () => {
        expect(run([acct('b', 'bnpl', -250)], [debt(300, 'b')])).toEqual(want(0, 250, -250));
    });

    it('debt linked to a savings account: skipped, savings counts as an asset', () => {
        expect(run([acct('s', 'savings', 50)], [debt(300, 's')])).toEqual(want(50, 0, 50));
    });

    it('a card account with a positive balance and no debt is an asset', () => {
        expect(run([card('x', 70)], [])).toEqual(want(70, 0, 70));
    });

    it('an unlinked negative debt is an asset', () => {
        expect(run([], [debt(-40, null)])).toEqual(want(40, 0, 40));
    });

    it('empty input gives zeros', () => {
        expect(run([], [])).toEqual(want(0, 0, 0));
    });
});

describe('computeNetWorth: an account without an id is never a mirror', () => {
    it('card without an id and a debt linked to "m": today\'s rule', () => {
        expect(run([{ type: 'credit_card', balance: -500 }], [debt(600, 'm')])).toEqual(want(0, 500, -500));
    });

    it('card with id "" and an unlinked debt (link ""): both count', () => {
        expect(run([card('', -300)], [debt(200, '')])).toEqual(want(0, 500, -500));
    });

    it('card without an id and an unlinked debt: both count', () => {
        expect(run([{ type: 'credit_card', balance: -300 }], [{ balance: 200 }])).toEqual(want(0, 500, -500));
    });
});
