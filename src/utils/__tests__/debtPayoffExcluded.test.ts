import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BNPLInstallment, Debt } from '../../types';
import {
    calculateDailyInterest, calculateInterestSavings, calculatePayoffMonths, calculatePayoffSummary,
    calculateTotalDebt, calculateTotalInterest, calculateTotalMinPayment,
} from '../debtCalculations';
import type { SimBnplPlan, SimulationResult } from '../debtCalculations';
import { formatLocalDateString } from '../dateUtils';

const debt = (id: string, balance: number, rate: number, minPayment: number, fields: Partial<Debt> = {}): Debt => ({
    id, name: id, balance, rate, minPayment, type: 'credit_card', ...fields,
});
const student = (status: NonNullable<Debt['studentLoanDetails']>['status'], graduationDate?: string): Partial<Debt> => ({
    type: 'student_loan',
    studentLoanDetails: { status, graduationDate, disbursementDate: '2024-01-31' },
});
const repayment = debt('repayment', 1000, 10, 200, { ...student('repayment'), name: 'Repayment loan' });
const campus = debt('campus', 5000, 5, 0, { ...student('in_school'), name: 'Campus loan' });
const deferred = (loan: Debt) => ({ id: loan.id, name: loan.name, reason: 'deferred' });
const unpaid = (loan: Debt, reason: string) => ({ id: loan.id, name: loan.name, reason });
const costly = debt('costly', 10000, 30, 100);
const provider = debt('provider', 400, 0, 0, { type: 'bnpl' });
const installment = (dueDate: string, amount: number, status: BNPLInstallment['status'] = 'pending'): BNPLInstallment => ({
    id: dueDate, amount, dueDate, status,
});
const plan = (installments: BNPLInstallment[], debtId = provider.id): SimBnplPlan => ({
    id: 'plan', debtId, installments, merchant: 'Example store', status: 'active',
    frequency: 'monthly', startDate: '2026-01-01', totalAmount: 400, remainingBalance: 400,
});
const both = (debts: Debt[], boost = 0, windfall = 0, plans: SimBnplPlan[] = []) => [
    calculatePayoffSummary(debts, 0, 'avalanche', 0, plans),
    calculatePayoffSummary(debts, boost, 'avalanche', windfall, plans, true),
];
const date = (result: SimulationResult) => result.debtFreeDate && formatLocalDateString(result.debtFreeDate);
const cents = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThan(0.005);
const atCap = (result: SimulationResult, balance?: number) => {
    expect(result.payoffMonths).toBe(600);
    expect(result.debtFreeDate).toBeNull();
    expect(result.timeSeries).toHaveLength(601);
    expect(result.timeSeries[600]).toMatchObject({ month: 600, date: '2076-01-31', totalInterestPaid: result.totalInterest });
    if (balance !== undefined) cents(result.timeSeries[600].totalBalance, balance);
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 31, 12));
});
afterEach(() => vi.useRealTimers());

describe('forecast debt eligibility and cap reasons', () => {
    it.each([
        ['current in-school loan', campus],
        ['dated in-school loan with a positive minimum', { ...campus, ...student('in_school', '2028-01-31'), minPayment: 300 }],
        ['grace loan', debt('grace', 3000, 5, 0, { ...student('grace'), name: 'Grace loan' })],
    ] as const)('excludes a %s from both forecasts before calculating interest', (_name, loan) => {
        const alone = calculatePayoffSummary([repayment], 0);
        for (const result of both([repayment, loan])) {
            expect(date(result)).toBe('2026-07-31');
            expect(result.payoffMonths).toBe(6);
            expect(result.timeSeries).toEqual(alone.timeSeries);
            cents(result.totalInterest, alone.totalInterest);
            expect(result).toMatchObject({ excluded: [deferred(loan)], growing: [], unfinished: [] });
        }
    });

    it('preserves input order for deferred loans and uses all balances for today', () => {
        const grace = debt('grace', 3000, 5, 0, student('grace'));
        const school = { ...campus, rate: 20 };
        const debts = [grace, repayment, school];
        for (const result of both(debts)) {
            expect(result.timeSeries[0].debtBreakdown).toEqual([{ id: repayment.id, balance: 1000 }]);
            expect(result).toMatchObject({ excluded: [deferred(grace), deferred(school)] });
        }
        expect(calculateTotalDebt(debts)).toBe(9000);
        expect(calculateDailyInterest(debts)).toBeCloseTo(1250 / 365, 12);
    });

    const zeroSnapshot = [{ month: 0, date: '2026-01-31', totalBalance: 0, totalInterestPaid: 0, debtBreakdown: [] }];

    it('returns a null date when all balances are deferred even with money to spend', () => {
        const loan = { ...campus, ...student('in_school', '2028-01-31'), minPayment: 300 };
        for (const result of both([loan], 500, 10000)) {
            expect(result).toEqual({
                payoffMonths: 0, debtFreeDate: null, totalInterest: 0, timeSeries: zeroSnapshot,
                excluded: [deferred(loan)], growing: [], unfinished: [],
            });
        }
    });

    it('preserves the current instant and empty series for empty input', () => {
        for (const result of both([])) {
            expect(result).toMatchObject({ payoffMonths: 0, debtFreeDate: new Date(2026, 0, 31, 12), totalInterest: 0, timeSeries: [] });
            expect(result).toMatchObject({ excluded: [], growing: [], unfinished: [] });
        }
    });

    it.each([
        ['zero', debt('zero', 0, 0, 0, student('in_school'))],
        ['credit', debt('credit', -50, 24, 20)],
    ] as const)('preserves midnight and a zero snapshot for a %s balance', (_name, row) => {
        for (const result of both([row])) {
            expect(result).toMatchObject({ payoffMonths: 0, debtFreeDate: new Date(2026, 0, 31), totalInterest: 0, timeSeries: zeroSnapshot });
            expect(result).toMatchObject({ excluded: [], growing: [], unfinished: [] });
        }
    });

    const zeroMin = debt('zero-minimum', 200, 0, 0);

    it('keeps a zero-minimum card in both forecasts and reports no applied payment', () => {
        for (const result of both([zeroMin])) {
            atCap(result, 200);
            expect(result.timeSeries[0].debtBreakdown).toEqual([{ id: zeroMin.id, balance: 200 }]);
            expect(result).toMatchObject({ excluded: [], growing: [], unfinished: [unpaid(zeroMin, 'no-payment')] });
        }
    });

    it.each([
        { input: 'target', target: 100, boost: 0, windfall: 0, months: 2, endDate: '2026-03-31' },
        { input: 'boost', target: 0, boost: 100, windfall: 0, months: 2, endDate: '2026-03-31' },
        { input: 'windfall', target: 0, boost: 0, windfall: 200, months: 1, endDate: '2026-02-28' },
    ])('lets a $input clear an included zero-minimum card in this plan only', ({ target, boost, windfall, months, endDate }) => {
        const [minimum, accelerated] = both([{ ...zeroMin, targetPayment: target }], boost, windfall);
        atCap(minimum, 200);
        expect(accelerated.timeSeries[0]).toEqual(minimum.timeSeries[0]);
        expect(accelerated.payoffMonths).toBe(months);
        expect(date(accelerated)).toBe(endDate);
        expect(accelerated.timeSeries.at(-1)?.totalBalance).toBe(0);
        expect(minimum).toMatchObject({ unfinished: [unpaid(zeroMin, 'no-payment')] });
        expect(accelerated).toMatchObject({ growing: [], unfinished: [] });
    });

    it('reports no payment for an invalid weekly start with a positive configured minimum', () => {
        const invalid = debt('invalid', 200, 10, 50, { frequency: 'weekly', startDate: '2026-02-30' });
        for (const result of both([invalid])) {
            atCap(result);
            expect(result.timeSeries[600].totalBalance).toBeGreaterThan(200);
            expect(result).toMatchObject({ growing: [invalid.id], unfinished: [unpaid(invalid, 'no-payment')] });
        }
    });

    it('records which debts the boost actually reaches and keeps input order', () => {
        const [, result] = both([zeroMin, costly], 100);
        atCap(result);
        expect(result.timeSeries[600].debtBreakdown[0]).toEqual({ id: zeroMin.id, balance: 200 });
        expect(result).toMatchObject({
            growing: [costly.id], unfinished: [unpaid(zeroMin, 'no-payment'), unpaid(costly, 'below-interest')],
        });
    });

    it.each([0, 100, 500])('reports full-run growth with a $%i boost', boost => {
        const [minimum, accelerated] = both([costly], boost);
        atCap(minimum);
        expect(minimum.timeSeries[600].totalBalance).toBeGreaterThan(costly.balance);
        expect(minimum).toMatchObject({ growing: [costly.id], unfinished: [unpaid(costly, 'below-interest')] });
        if (boost === 500) {
            expect(accelerated.payoffMonths).toBe(22);
            expect(date(accelerated)).toBe('2027-11-30');
            expect(accelerated).toMatchObject({ growing: [], unfinished: [] });
        } else {
            atCap(accelerated);
            expect(accelerated.timeSeries[600].totalBalance).toBeGreaterThan(costly.balance);
            expect(accelerated).toMatchObject({ growing: [costly.id], unfinished: [unpaid(costly, 'below-interest')] });
        }
    });

    it('diagnoses growth even when an initial windfall lowers the first-month balance', () => {
        const [, result] = both([costly], 0, 200);
        atCap(result);
        cents(result.timeSeries[1].totalBalance, 9950);
        expect(result.timeSeries[600].totalBalance).toBeGreaterThan(costly.balance);
        expect(result).toMatchObject({ growing: [costly.id], unfinished: [unpaid(costly, 'below-interest')] });
    });

    it('reports an unchanged balance when payments cover interest throughout the run', () => {
        const interestOnly = { ...costly, minPayment: 250 };
        for (const result of both([interestOnly])) {
            atCap(result, 10000);
            expect(result).toMatchObject({ growing: [], unfinished: [unpaid(interestOnly, 'unchanged-balance')] });
        }
    });

    it('reports a remaining balance when the debt shrinks but finishes a dollar short', () => {
        const slow = debt('slow', 601, 0, 1);
        for (const result of both([slow])) {
            atCap(result, 1);
            expect(result).toMatchObject({ growing: [], unfinished: [unpaid(slow, 'remaining-balance')] });
        }
    });

    it.each([
        ['no matching provider', [plan([installment('2076-02-01', 400)], 'other')], 400, 'above-plans'],
        ['only settled installments', [plan([installment('2076-02-01', 200, 'paid'), installment('2076-03-01', 200, 'cancelled')])], 400, 'above-plans'],
        ['an exhausted short schedule', [plan([installment('2026-04-01', 250)])], 150, 'above-plans'],
        ['zero fallback minimum', [], 400, 'no-payment'],
        ['fully covered after the cap', [plan([installment('2076-02-01', 400)])], 400, 'remaining-balance'],
        ['partly covered after the cap', [plan([installment('2076-02-01', 399.99)])], 400, 'above-plans'],
        ['malformed future installment', [plan([installment('2076-02', 400)])], 400, 'above-plans'],
        ['cap-month payment plus later coverage', [plan([installment('2076-01-31', 250), installment('2076-02-01', 150)])], 150, 'remaining-balance'],
        ['cap-month payment with no later coverage', [plan([installment('2076-01-31', 250)])], 150, 'above-plans'],
    ] as const)('classifies BNPL with %s from its pending schedule', (_name, plans, balance, reason) => {
        for (const result of both([provider], 0, 0, [...plans])) {
            atCap(result, balance);
            expect(result.timeSeries[1].totalBalance).toBe(400);
            expect(result).toMatchObject({ growing: [], unfinished: [unpaid(provider, reason)] });
        }
    });

    it('drops the warning when a windfall covers the remainder of a BNPL balance', () => {
        const [minimum, accelerated] = both([provider], 0, 150, [plan([installment('2026-04-01', 250)])]);
        atCap(minimum, 150);
        expect(minimum).toMatchObject({ unfinished: [unpaid(provider, 'above-plans')] });
        expect(date(accelerated)).toBe('2026-04-30');
        expect(accelerated.timeSeries[1].totalBalance).toBe(250);
        expect(accelerated.timeSeries.at(-1)?.totalBalance).toBe(0);
        expect(accelerated).toMatchObject({ growing: [], unfinished: [] });
    });
});

describe('unchanged forecast and wrapper values from BASE', () => {
    const ordinary = [
        debt('large', 1950, 28, 55), debt('small', 200, 8, 20),
        debt('repayment', 1100, 12, 35, { ...student('repayment'), targetPayment: 75 }),
        debt('medium', 430, 22, 30),
    ];
    const expectMonthOne = (result: SimulationResult, amounts: readonly number[]) => {
        const breakdown = result.timeSeries[1].debtBreakdown;
        expect(breakdown.map(row => row.id)).toEqual(ordinary.map(row => row.id));
        breakdown.forEach((row, index) => cents(row.balance, amounts[index]));
    };

    it.each([
        ['snowball', 15, '2027-04-30', 504.990536, [1940.5, 0, 865.216667, 0], 19, 705.250089, 13, 217.070789],
        ['avalanche', 11, '2026-12-31', 283.822845, [1180.5, 181.333333, 1036, 407.883333], 16, 467.768715, 11, 132.237577],
        ['hybrid', 15, '2027-04-30', 473.599904, [1769.716667, 0, 1036, 0], 19, 705.250089, 13, 217.070789],
    ] as const)('preserves %s allocation, totals and wrapper values', (strategy, months, endDate, interest, monthOne, wrapperMonths, wrapperInterest, newMonths, savings) => {
        expect(calculateTotalDebt(ordinary)).toBe(3680);
        expect(calculateTotalMinPayment(ordinary)).toBe(140);
        expect(calculateDailyInterest(ordinary)).toBeCloseTo(2.1605479452054794, 12);

        const minimum = calculatePayoffSummary(ordinary, 0, strategy);
        expect(minimum.payoffMonths).toBe(77);
        expect(date(minimum)).toBe('2032-06-30');
        cents(minimum.totalInterest, 2545.714800658355);
        expectMonthOne(minimum, [1940.5, 181.333333, 1076, 407.883333]);

        const accelerated = calculatePayoffSummary(ordinary, 160, strategy, 600, [], true);
        expect(accelerated.payoffMonths).toBe(months);
        expect(date(accelerated)).toBe(endDate);
        cents(accelerated.totalInterest, interest);
        expectMonthOne(accelerated, monthOne);

        expect(calculatePayoffMonths(ordinary, 300, strategy)).toBe(wrapperMonths);
        cents(calculateTotalInterest(ordinary, 300, strategy), wrapperInterest);
        const wrapper = calculateInterestSavings(ordinary, 300, 100, strategy);
        expect(wrapper).toMatchObject({ monthsSaved: wrapperMonths - newMonths, originalPayoffMonths: wrapperMonths, newPayoffMonths: newMonths });
        cents(wrapper.interestSaved, savings);
    });

    it('preserves raw capped differences in the legacy wrappers', () => {
        expect(calculatePayoffMonths([costly], 100)).toBe(600);
        cents(calculateTotalInterest([costly], 100), 16310674588.611032);
        const savings = calculateInterestSavings([costly], 100, 100);
        expect(savings).toMatchObject({ monthsSaved: 0, originalPayoffMonths: 600, newPayoffMonths: 600 });
        cents(savings.interestSaved, 10873683059.074001);
    });

    it.each([[2026, '2026-02-28'], [2028, '2028-02-29']] as const)('clamps Jan 31 to the last day of February in %i', (year, endDate) => {
        vi.setSystemTime(new Date(year, 0, 31, 12));
        for (const result of both([debt('one-payment', 100, 0, 100)])) {
            expect(result.payoffMonths).toBe(1);
            expect(date(result)).toBe(endDate);
        }
    });

    it('completes on the last simulated month when the final payment clears the debt', () => {
        for (const result of both([debt('full-600', 600, 0, 1)])) {
            expect(result.payoffMonths).toBe(600);
            expect(date(result)).toBe('2076-01-31');
            expect(result.timeSeries).toHaveLength(601);
            expect(result.timeSeries[600].totalBalance).toBe(0);
        }
    });

    it.each(['weekly', 'bi-weekly'] as const)('keeps a %s schedule that starts after the first month', frequency => {
        for (const result of both([debt('later', 100, 0, 50, { frequency, startDate: '2026-03-01' })])) {
            expect(result.payoffMonths).toBe(2);
            expect(date(result)).toBe('2026-03-31');
            expect(result.timeSeries.map(point => point.totalBalance)).toEqual([100, 100, 0]);
        }
    });

    it('preserves variable biweekly dues even when the first month grows', () => {
        const row = debt('variable', 1200, 30, 14.5, { frequency: 'bi-weekly', startDate: '2026-02-01' });
        for (const result of both([row])) {
            expect(result.payoffMonths).toBe(120);
            expect(date(result)).toBe('2036-01-31');
            cents(result.timeSeries[1].totalBalance, 1201);
            cents(result.timeSeries[2].totalBalance, 1187.525);
        }
    });

    it('does not warn about first-month growth if the variable schedule pays off', () => {
        const row = debt('variable', 1200, 30, 14.5, { frequency: 'bi-weekly', startDate: '2026-02-01' });
        for (const result of both([row])) expect(result).toMatchObject({ growing: [], unfinished: [] });
    });

    it.each([
        ['backlog and current month', [plan([installment('2025-12-31', 100), installment('2026-01-26', 100), installment('2026-04-01', 200)])], [400, 200, 200, 0], '2026-04-15'],
        ['covered later schedule', [plan([installment('2026-03-01', 250), installment('2026-04-01', 150)])], [400, 400, 150, 0], '2026-04-15'],
        ['positive fallback minimum', [], [400, 300, 200, 100, 0], '2026-05-15'],
    ] as const)('preserves BNPL monthly balances with %s', (_name, plans, balances, endDate) => {
        vi.setSystemTime(new Date(2026, 0, 15, 12));
        for (const result of both([{ ...provider, minPayment: 100 }], 0, 0, [...plans])) {
            expect(date(result)).toBe(endDate);
            expect(result.timeSeries.map(point => point.totalBalance)).toEqual(balances);
        }
    });
});

describe('whole-cent payoff threshold at the cap', () => {
    it('a debt with exactly one cent left at month 600 counts as paid', () => {
        const oneCentLeft = debt('one-cent-left', 6000.01, 0, 10);
        for (const result of both([oneCentLeft])) {
            expect(result.unfinished).toEqual([]);
            expect(result.debtFreeDate).not.toBeNull();
        }
    });

    it('a debt with two cents left at month 600 is named as unpaid', () => {
        const twoCentsLeft = debt('two-cents-left', 6000.02, 0, 10);
        for (const result of both([twoCentsLeft])) {
            expect(result.unfinished).toEqual([unpaid(twoCentsLeft, 'remaining-balance')]);
            expect(result.debtFreeDate).toBeNull();
        }
    });

    it('a real fractional-cent balance still owes', () => {
        const fractionDebt = debt('fraction', 10.40, 12, 5);
        const result = calculatePayoffSummary([fractionDebt], 5.49, 'avalanche', 0, [], true);
        expect(result.payoffMonths).toBe(2);
    });
});
