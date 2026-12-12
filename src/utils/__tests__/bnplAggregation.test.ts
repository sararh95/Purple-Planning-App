import { describe, it, expect } from 'vitest';
import { aggregateBnplPlans, decideBnplProviderRefresh } from '../../../functions/src/bnplAggregation';

/**
 * The server half of the BNPL numbers, pinned directly.
 *
 * `aggregateBnplPlans` decides a provider's `balance` and `minPayment` from its
 * plans, and `onBNPLPlanWrite` / `refreshBnplMinimumsForUser` feed it only the
 * plans matching `status == 'active'`. That pair is the whole contract, and the
 * emulator cascade suite (`npm run test:functions`) is the only other place it
 * is exercised — which means it is unverifiable anywhere the functions emulator
 * cannot boot. These tests need neither emulator nor network.
 *
 * Dates are STRING comparisons on YYYY-MM-DD, matching the function and the
 * client's `bnplStatus.ts`. `now` is injected, so nothing here depends on the
 * day the suite happens to run — the mistake that turned two of these
 * assertions red once already.
 */

const AUG_20 = new Date('2026-08-20T19:00:00Z'); // noon Pacific, independent of host TZ

const plan = (remainingBalance: number, installments: any[]) => ({ remainingBalance, installments });
const inst = (dueDate: string, amount: number, status = 'pending') => ({ dueDate, amount, status });

describe('aggregateBnplPlans', () => {
    it('excludes the December 15 installment at November 30 5:30 PM Pacific (BL-O188)', () => {
        const r = aggregateBnplPlans(
            [plan(40, [inst('2026-12-15', 40)])],
            new Date('2026-12-01T01:30:00Z')
        );
        expect(r.amountDueNow).toBe(0);
    });

    it.each([
        // Fixed instants around Pacific midnight; the host may already be on the next day/month/year.
        ['day: before midnight', '2026-11-16T07:59:59Z', '2026-11-15', '2026-12-01', 0, 0],
        ['day: at midnight', '2026-11-16T08:00:00Z', '2026-11-15', '2026-12-01', 0, 40],
        ['month: before midnight', '2026-12-01T07:59:59Z', '2026-11-30', '2026-12-15', 0, 0],
        ['month: at midnight', '2026-12-01T08:00:00Z', '2026-11-30', '2026-12-15', 40, 40],
        ['year: December 31 5:30 PM', '2027-01-01T01:30:00Z', '2026-12-31', '2027-01-15', 0, 0],
        ['year: at midnight', '2027-01-01T08:00:00Z', '2026-12-31', '2027-01-15', 40, 40],
        ['DST start: before midnight', '2026-03-09T06:59:59Z', '2026-03-08', '2026-04-01', 0, 0],
        ['DST start: at midnight', '2026-03-09T07:00:00Z', '2026-03-08', '2026-04-01', 0, 40],
        ['DST end: before midnight', '2026-11-02T07:59:59Z', '2026-11-01', '2026-12-01', 0, 0],
        ['DST end: at midnight', '2026-11-02T08:00:00Z', '2026-11-01', '2026-12-01', 0, 40],
        ['leap month: before midnight', '2028-03-01T07:59:59Z', '2028-02-29', '2028-03-01', 0, 0],
        ['leap month: at midnight', '2028-03-01T08:00:00Z', '2028-02-29', '2028-03-01', 40, 40],
    ])('uses the Pacific calendar for %s (BL-O188)', (_label, now, dueToday, futureDue, futureMinimum, overdue) => {
        const r = aggregateBnplPlans([plan(120, [
            inst('2025-12-28', 40), // arrears survive every rollover (BL-O112)
            inst(dueToday, 40),
            inst(futureDue, 40),
        ])], new Date(now));
        expect(r).toEqual({ totalBalance: 120, amountDueNow: 80 + Number(futureMinimum), overdueAmount: 40 + Number(overdue) });
    });

    it('counts what is due on or before the end of this month, arrears included', () => {
        const r = aggregateBnplPlans(
            [plan(300, [
                inst('2026-07-28', 100),   // MISSED in July — still owed (BL-O112)
                inst('2026-08-25', 100),   // due later this month
                inst('2026-09-08', 100)    // next month
            ])],
            AUG_20
        );
        expect(r.totalBalance).toBe(300);
        expect(r.amountDueNow).toBe(200);
        expect(r.overdueAmount).toBe(100);
    });

    it('ignores installments that are already paid', () => {
        const r = aggregateBnplPlans(
            [plan(100, [inst('2026-07-28', 100, 'paid'), inst('2026-08-25', 100)])],
            AUG_20
        );
        expect(r.amountDueNow).toBe(100);
        expect(r.overdueAmount).toBe(0);
    });

    /**
     * Spec C4. A refund cancels the pending installments and takes the plan's
     * status out of `active`, so BOTH halves of the guard have to hold:
     */
    it('ignores installments a refund cancelled', () => {
        // Half one: even if a refunded plan were somehow handed to this
        // function, its cancelled rows contribute nothing. Only `pending`
        // counts — never "not paid".
        const r = aggregateBnplPlans(
            [plan(0, [
                inst('2026-07-28', 100, 'paid'),
                inst('2026-08-11', 100, 'cancelled'),  // was overdue before the refund
                inst('2026-08-25', 100, 'cancelled'),
                inst('2026-09-08', 100, 'cancelled')
            ])],
            AUG_20
        );
        expect(r).toEqual({ totalBalance: 0, amountDueNow: 0, overdueAmount: 0 });
    });

    it('leaves a refunded plan out of the totals entirely', () => {
        // Half two: the callers pass only `status == 'active'` plans, so a
        // refunded one never reaches the sum. This is what makes the refund a
        // single client write — the provider balance, the minimum and
        // Safe-to-Spend all fall out of it with nothing extra to keep in step.
        const active = plan(200, [inst('2026-08-25', 200)]);
        const refunded = plan(150, [inst('2026-08-25', 150)]);

        const both = aggregateBnplPlans([active, refunded], AUG_20);
        const filtered = aggregateBnplPlans([active], AUG_20);

        expect(both.totalBalance).toBe(350);
        expect(filtered.totalBalance).toBe(200);
        expect(filtered.amountDueNow).toBe(200);
    });

    /**
     * Spec C5, and the reason there is no `rescheduled` STATUS.
     *
     * `DEBT_SPEC` C3 sketches `rescheduled` as an installment state. It cannot
     * be one: this function counts rows whose status is `pending`, so moving an
     * installment out of `pending` would stop it counting toward the provider's
     * minimum — a moved payment is still owed, and that is `BL-O112` again in a
     * new costume. A rescheduled installment stays `pending`; the move is
     * recorded in `originalDueDate`, which nothing here reads.
     */
    it('still counts an installment that was rescheduled', () => {
        const moved = { dueDate: '2026-08-28', amount: 90, status: 'pending', originalDueDate: '2026-08-05' };
        const r = aggregateBnplPlans([plan(90, [moved])], AUG_20);
        expect(r.amountDueNow).toBe(90);
        expect(r.overdueAmount).toBe(0);   // it is no longer late — it moved
        expect(r.totalBalance).toBe(90);
    });

    it('reads a rescheduled installment at its NEW date, not its old one', () => {
        // Pushed out of the month: still owed, still `pending`, but not owed NOW.
        const pushed = { dueDate: '2026-09-10', amount: 90, status: 'pending', originalDueDate: '2026-08-05' };
        const r = aggregateBnplPlans([plan(90, [pushed])], AUG_20);
        expect(r.amountDueNow).toBe(0);
        expect(r.overdueAmount).toBe(0);
        // The provider's balance is unchanged by a date move — only the timing.
        expect(r.totalBalance).toBe(90);
    });

    it('skips an installment whose due date is not a date', () => {
        const r = aggregateBnplPlans(
            [plan(50, [inst('', 50), inst('not-a-date', 50), { amount: 50, status: 'pending' }])],
            AUG_20
        );
        expect(r.amountDueNow).toBe(0);
        expect(r.overdueAmount).toBe(0);
    });

    it('survives plans with no installments array', () => {
        const r = aggregateBnplPlans([{ remainingBalance: 40 }, null, undefined], AUG_20);
        expect(r.totalBalance).toBe(40);
        expect(r.amountDueNow).toBe(0);
    });

    it('treats the last day of the month as inside the window', () => {
        // `<= monthEndStr`, so 31 Aug counts in August. An off-by-one here would
        // silently drop the final installment of every month.
        const r = aggregateBnplPlans([plan(60, [inst('2026-08-31', 60)])], AUG_20);
        expect(r.amountDueNow).toBe(60);
    });
});

/**
 * BL-O141: which providers the plan documents may write. Both server paths
 * call this one function, so the three kinds are pinned here; the emulator
 * cascade suite (scenario 13) drives the same kinds through the real paths.
 */
describe('decideBnplProviderRefresh', () => {
    const embedded = (status: string) => ({ id: 'old', status, remainingBalance: 300, installments: [inst('2026-08-25', 100)] });
    const document = (status: string, remainingBalance: number) => ({ status, ...plan(remainingBalance, [inst('2026-08-25', remainingBalance)]) });
    const oldStyle = { type: 'bnpl', balance: 300, minPayment: 100, bnplPlans: [embedded('active')] };

    it('leaves a provider with no plan documents alone, embedded plans or not', () => {
        expect(decideBnplProviderRefresh(oldStyle, [], AUG_20)).toEqual({ kind: 'no_plan_documents', write: null });
        expect(decideBnplProviderRefresh({ balance: 40, minPayment: 10 }, [], AUG_20)).toEqual({ kind: 'no_plan_documents', write: null });
    });

    it('leaves a mixed provider alone, whatever its documents say', () => {
        expect(decideBnplProviderRefresh(oldStyle, [document('active', 200)], AUG_20)).toEqual({ kind: 'mixed', write: null });
        expect(decideBnplProviderRefresh(oldStyle, [document('completed', 0)], AUG_20)).toEqual({ kind: 'mixed', write: null });
        // The trigger, on the delete of that provider's only document.
        expect(decideBnplProviderRefresh(oldStyle, [], AUG_20, true)).toEqual({ kind: 'mixed', write: null });
    });

    it('aggregates the active documents of a plan-documents-only provider', () => {
        const r = decideBnplProviderRefresh({ bnplPlans: [] }, [document('active', 200), document('refunded', 80)], AUG_20);
        expect(r).toEqual({ kind: 'plan_documents_only', write: { balance: 200, minPayment: 200 } });
    });

    it('does not count a finished embedded plan as active', () => {
        const r = decideBnplProviderRefresh({ bnplPlans: [embedded('completed')] }, [document('active', 150)], AUG_20);
        expect(r).toEqual({ kind: 'plan_documents_only', write: { balance: 150, minPayment: 150 } });
    });

    it('goes to 0 when every document is finished, or the last one was just deleted', () => {
        expect(decideBnplProviderRefresh({}, [document('completed', 0)], AUG_20).write).toEqual({ balance: 0, minPayment: 0 });
        expect(decideBnplProviderRefresh({ bnplPlans: [] }, [], AUG_20, true).write).toEqual({ balance: 0, minPayment: 0 });
    });
});
