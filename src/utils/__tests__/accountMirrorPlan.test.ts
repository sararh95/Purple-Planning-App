import { describe, it, expect } from 'vitest';
import { planAccountMirrorRepair } from '../../../functions/src/accountMirrorPlan';

/**
 * `DEBT_SPEC` Part 6 stage 4 — what retiring the duplicate saved copies changes.
 *
 * Every credit card used to be saved TWICE: once as an account, once as a debt.
 * Stage 3 stopped new pairs being made; this plans what to do about existing
 * ones. It deletes documents and re-points transactions, so it is pinned here
 * directly rather than being reachable only through an emulator.
 *
 * **The Debt's balance wins on a drifted pair** (Sara's call, 2026-08-25): it is
 * the number shown on the Debt Manager, the payoff calculator and every card
 * screen, while the account's copy is read only by net worth.
 */

const debt = (id: string, balance: number, linkedAccountId?: string, name = id) =>
    ({ id, name, balance, linkedAccountId });
// Liability accounts are stored NEGATIVE — "user enters positive for Owed, so we store as negative".
const acct = (id: string, balance: number, name = id) => ({ id, name, balance, type: 'credit_card' });
const tx = (id: string, sourceAccountId?: string, sourceDebtId?: string) =>
    ({ id, sourceAccountId, sourceDebtId });

describe('planAccountMirrorRepair', () => {
    it('pairs a debt with the account mirroring it', () => {
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1', 'Amex')],
            [acct('a1', -500, 'Amex')],
            []
        );
        expect(plan.pairs).toHaveLength(1);
        expect(plan.pairs[0]).toMatchObject({
            accountId: 'a1', debtId: 'd1', name: 'Amex',
            debtBalance: 500, accountBalance: 500, drift: 0
        });
        expect(plan.hasDrift).toBe(false);
    });

    it('reports drift when the two copies disagree', () => {
        // The whole reason a human is asked before this runs.
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1')],
            [acct('a1', -480)],
            []
        );
        expect(plan.pairs[0].drift).toBe(20);
        expect(plan.hasDrift).toBe(true);
        // The debt's number is the one carried forward.
        expect(plan.pairs[0].debtBalance).toBe(500);
    });

    it('does not call a sub-cent difference drift', () => {
        const plan = planAccountMirrorRepair([debt('d1', 500, 'a1')], [acct('a1', -499.998)], []);
        expect(plan.hasDrift).toBe(false);
    });

    it('leaves debts that were never mirrored alone', () => {
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1'), debt('d2', 300)],
            [acct('a1', -500)],
            []
        );
        expect(plan.pairs.map(p => p.debtId)).toEqual(['d1']);
    });

    it('collects the transactions charged to the account', () => {
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1')],
            [acct('a1', -500)],
            [tx('t1', 'a1'), tx('t2', 'a1'), tx('t3', 'other'), tx('t4')]
        );
        expect(plan.pairs[0].transactionIds).toEqual(['t1', 't2']);
        expect(plan.totalTransactions).toBe(2);
    });

    it('skips a transaction an earlier run already re-pointed', () => {
        // Carries both: sourceDebtId is already set, so it has been migrated.
        // Re-pointing it again would be harmless but re-counting it is noise.
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1')],
            [acct('a1', -500)],
            [tx('t1', 'a1'), tx('t2', 'a1', 'd1')]
        );
        expect(plan.pairs[0].transactionIds).toEqual(['t1']);
    });

    it('flags a debt whose account is already gone rather than pairing it', () => {
        // BL-O120's other half: the debt still names an account that was
        // deleted. Nothing to delete or re-point — the stale link needs clearing.
        const plan = planAccountMirrorRepair([debt('d1', 500, 'missing')], [], []);
        expect(plan.pairs).toHaveLength(0);
        expect(plan.orphanedDebtIds).toEqual(['d1']);
    });

    it('is a no-op the second time', () => {
        // What makes running it twice safe: accounts a previous run retired are
        // skipped, so it cannot try to delete documents that are already gone.
        const debts = [debt('d1', 500, 'a1')];
        const accounts = [acct('a1', -500)];
        const first = planAccountMirrorRepair(debts, accounts, [tx('t1', 'a1')]);
        expect(first.pairs).toHaveLength(1);

        const second = planAccountMirrorRepair(debts, accounts, [tx('t1', 'a1')], ['a1']);
        expect(second.pairs).toHaveLength(0);
        expect(second.totalTransactions).toBe(0);
    });

    it('handles several cards at once', () => {
        const plan = planAccountMirrorRepair(
            [debt('d1', 500, 'a1', 'Amex'), debt('d2', 250, 'a2', 'Visa')],
            [acct('a1', -500), acct('a2', -200)],
            [tx('t1', 'a1'), tx('t2', 'a2'), tx('t3', 'a2')]
        );
        expect(plan.pairs).toHaveLength(2);
        expect(plan.totalTransactions).toBe(3);
        expect(plan.hasDrift).toBe(true);           // Visa disagrees by 50
        expect(plan.pairs[1].drift).toBe(50);
    });

    it('survives missing or malformed input rather than throwing', () => {
        expect(planAccountMirrorRepair(null, null, null).pairs).toHaveLength(0);
        expect(planAccountMirrorRepair(undefined, undefined, undefined).orphanedDebtIds).toEqual([]);
        expect(planAccountMirrorRepair([debt('d1', 500, 'a1')], [acct('a1', -500)], null).totalTransactions).toBe(0);
    });
});
