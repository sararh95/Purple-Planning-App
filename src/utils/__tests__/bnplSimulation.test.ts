import { describe, it, expect } from 'vitest';
import { Debt } from '../../types';
import { bnplDemandForMonth, calculatePayoffSummary, SimBnplPlan } from '../debtCalculations';

/**
 * Spec `E1` — the payoff simulator reads a BNPL plan as the fixed schedule it
 * is, instead of as a revolving balance paying a level minimum.
 *
 * `DEBT_SPEC` Part 1.4 item 9 called this out as making every debt-free date
 * wrong. The severe half is not the curve shape — it is that a plan starting
 * next month reports `minPayment: 0` (the field means "due before the end of
 * THIS calendar month"), which dropped straight into the simulator's
 * missing-data guard and became `max(50, balance * 1%)` a month, forever.
 */

const provider = (over: Partial<Debt> = {}): Debt => ({
    id: 'klarna', name: 'Klarna', balance: 400, rate: 0, minPayment: 0,
    type: 'bnpl', ...over
} as Debt);

const plan = (installments: any[], over: Partial<SimBnplPlan> = {}): SimBnplPlan => ({
    id: 'p1', debtId: 'klarna', merchant: 'Nike', totalAmount: 400,
    remainingBalance: 400, frequency: 'monthly', startDate: '2026-09-01',
    status: 'active', installments, ...over
} as SimBnplPlan);

const inst = (dueDate: string, amount: number, status = 'pending') => ({
    id: dueDate, dueDate, amount, status
});

describe('bnplDemandForMonth', () => {
    const plans = [plan([
        inst('2026-09-01', 100), inst('2026-10-01', 100),
        inst('2026-11-01', 100), inst('2026-12-01', 100)
    ])];

    it('asks for exactly what that month schedules', () => {
        expect(bnplDemandForMonth(plans, 'klarna', '2026-10').due).toBe(100);
    });

    it('asks for nothing in a month with no installment', () => {
        // The whole point: a real $0, not a gap for a fallback to fill.
        expect(bnplDemandForMonth(plans, 'klarna', '2027-05').due).toBe(0);
    });

    it('reports whether anything is still scheduled ahead', () => {
        expect(bnplDemandForMonth(plans, 'klarna', '2026-10').hasFutureSchedule).toBe(true);
        expect(bnplDemandForMonth(plans, 'klarna', '2026-12').hasFutureSchedule).toBe(false);
    });

    it('sweeps the whole backlog into the first month only', () => {
        const behind = [plan([inst('2026-07-01', 100), inst('2026-09-01', 100)])];
        // Sweeping: July's missed payment is owed too, on top of September's.
        expect(bnplDemandForMonth(behind, 'klarna', '2026-09', true).due).toBe(200);
        // Not sweeping: only what that month itself schedules.
        expect(bnplDemandForMonth(behind, 'klarna', '2026-09').due).toBe(100);
    });

    /**
     * The bug a browser look caught, and the unit tests did not.
     *
     * The simulation's first month is NEXT month — `addMonths(today, 1)`. An
     * installment due later in the CURRENT month is therefore in neither
     * bucket: not "within the simulated month", and not past-due either. The
     * first version dropped it entirely, and the plan only finished because the
     * stale-balance guard swept up the remainder a month late.
     */
    it('does not drop an installment due later in the current month', () => {
        const straddling = [plan([
            inst('2026-08-15', 100),   // arrears, if today is the 24th
            inst('2026-08-29', 100),   // still to come, but BEFORE the sim window
            inst('2026-09-12', 100)    // inside the first simulated month
        ])];
        // First simulated month is September; all three are owed by its end.
        expect(bnplDemandForMonth(straddling, 'klarna', '2026-09', true).due).toBe(300);
        expect(bnplDemandForMonth(straddling, 'klarna', '2026-09', true).hasFutureSchedule).toBe(false);
    });

    it('ignores what is already settled', () => {
        const mixed = [plan([
            inst('2026-09-01', 100, 'paid'),
            inst('2026-09-15', 100, 'cancelled'),   // refunded, spec C4
            inst('2026-09-20', 100)
        ])];
        expect(bnplDemandForMonth(mixed, 'klarna', '2026-09').due).toBe(100);
    });

    it('ignores other providers\' plans', () => {
        const two = [
            plan([inst('2026-09-01', 100)]),
            plan([inst('2026-09-01', 999)], { id: 'p2', debtId: 'afterpay' })
        ];
        expect(bnplDemandForMonth(two, 'klarna', '2026-09').due).toBe(100);
    });

    it('survives malformed input rather than throwing', () => {
        expect(bnplDemandForMonth(null, 'klarna', '2026-09').due).toBe(0);
        expect(bnplDemandForMonth([plan(undefined as never)], 'klarna', '2026-09').due).toBe(0);
        expect(bnplDemandForMonth([plan([inst('nope', 50)])], 'klarna', '2026-09').due).toBe(0);
    });
});

describe('calculatePayoffSummary — BNPL as a fixed schedule', () => {
    /**
     * The headline defect, reproduced.
     *
     * `minPayment: 0` is what `aggregateBnplPlans` legitimately writes for a
     * provider whose next installment is in a later month. Before E1 that hit
     * `requiredMin === 0 && balance > 0` and became $50/month.
     */
    it('does not invent a $50 minimum for a plan that starts later', () => {
        const debts = [provider({ balance: 400, minPayment: 0 })];

        const withoutPlans = calculatePayoffSummary(debts, 0);
        // Missing schedules no longer invent a payoff by assuming $50/month.
        expect(withoutPlans.payoffMonths).toBe(600);
        expect(withoutPlans.debtFreeDate).toBeNull();

        const future = new Date();
        future.setMonth(future.getMonth() + 1);
        const ym = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}`;
        const withPlans = calculatePayoffSummary(debts, 0, 'avalanche', 0, [
            plan([inst(`${ym}-05`, 200), inst(`${ym}-20`, 200)])
        ]);
        // Both installments fall in the same month, so the schedule clears it in
        // one — a quarter of the invented answer.
        expect(withPlans.payoffMonths).toBe(1);
    });

    it('follows the schedule month by month rather than levelling it', () => {
        const debts = [provider({ balance: 400, minPayment: 400 })];
        const start = new Date();
        const monthOf = (offset: number) => {
            const d = new Date(start.getFullYear(), start.getMonth() + offset, 1);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        };
        // $100 a month for four months, starting next month.
        const r = calculatePayoffSummary(debts, 0, 'avalanche', 0, [
            plan([
                inst(`${monthOf(1)}-10`, 100), inst(`${monthOf(2)}-10`, 100),
                inst(`${monthOf(3)}-10`, 100), inst(`${monthOf(4)}-10`, 100)
            ])
        ]);
        // Four scheduled payments, four months — NOT one month, which is what a
        // flat `minPayment: 400` would have produced.
        expect(r.payoffMonths).toBe(4);
        expect(r.totalInterest).toBe(0);
    });

    it('reports an incomplete forecast when a balance has no pending schedule', () => {
        const debts = [provider({ balance: 400, minPayment: 0 })];
        const spent = [plan([inst('2020-01-01', 100, 'paid')])];
        const r = calculatePayoffSummary(debts, 0, 'avalanche', 0, spent);
        expect(r.payoffMonths).toBe(600);
        expect(r.debtFreeDate).toBeNull();
        expect(r.timeSeries.at(-1)?.totalBalance).toBe(400);
    });

    it('leaves non-BNPL debts completely alone', () => {
        const card: Debt = { id: 'amex', name: 'Amex', balance: 1000, rate: 0, minPayment: 100, type: 'credit_card' } as Debt;
        const withPlans = calculatePayoffSummary([card], 0, 'avalanche', 0, [plan([inst('2026-09-01', 999)])]);
        const withoutPlans = calculatePayoffSummary([card], 0);
        expect(withPlans.payoffMonths).toBe(withoutPlans.payoffMonths);
        expect(withPlans.payoffMonths).toBe(10);
    });
});
