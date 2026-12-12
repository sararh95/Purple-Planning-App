import { describe, it, expect, vi } from 'vitest';
import {
    sortDebtsByStrategy,
    calculateTotalDebt,
    calculateTotalMinPayment,
    calculateDailyInterest,
    extraPaymentInsight,
    analyzeDebtRisk,
    calculatePayoffSummary,
    calculateAccruedInterest,
    formatPayoffTime,
    checkStudentLoansForGraduation
} from '../debtCalculations';
import { Debt } from '../../types';

const debt = (over: Partial<Debt>): Debt => ({
    id: Math.random().toString(36).slice(2),
    name: 'Test Debt',
    balance: 1000,
    rate: 0,
    minPayment: 100,
    type: 'credit_card',
    ...over
} as Debt);

describe('sortDebtsByStrategy', () => {
    const small = debt({ id: 'small', balance: 100, rate: 5 });
    const mid = debt({ id: 'mid', balance: 500, rate: 25 });
    const big = debt({ id: 'big', balance: 5000, rate: 15 });
    const debts = [big, small, mid];

    it('snowball sorts by smallest balance', () => {
        expect(sortDebtsByStrategy(debts, 'snowball').map(d => d.id))
            .toEqual(['small', 'mid', 'big']);
    });

    it('avalanche sorts by highest APR', () => {
        expect(sortDebtsByStrategy(debts, 'avalanche').map(d => d.id))
            .toEqual(['mid', 'big', 'small']);
    });

    it('hybrid takes the 2 smallest balances first, then highest APR', () => {
        const tiny = debt({ id: 'tiny', balance: 50, rate: 2 });
        expect(sortDebtsByStrategy([...debts, tiny], 'hybrid').map(d => d.id))
            .toEqual(['tiny', 'small', 'mid', 'big']);
    });

    it('does not mutate the input array', () => {
        const before = debts.map(d => d.id);
        sortDebtsByStrategy(debts, 'snowball');
        expect(debts.map(d => d.id)).toEqual(before);
    });

    describe('H16 BL-O189: only debts that owe get payoff priority', () => {
        it.each(['avalanche', 'snowball', 'hybrid'] as const)(
            '%s puts Visa before Store Card in credit without hiding either', strategy => {
                const store = debt({ id: 'store', name: 'Store Card', balance: -56.25, rate: 26.99 });
                const visa = debt({ id: 'visa', name: 'Visa', balance: 640, rate: 22.99 });
                expect(sortDebtsByStrategy([store, visa], strategy)).toEqual([visa, store]);
            }
        );

        it.each([
            ['avalanche', ['mid', 'big', 'small', 'tiny']],
            ['snowball', ['tiny', 'small', 'mid', 'big']],
            ['hybrid', ['tiny', 'small', 'mid', 'big']],
        ] as const)('%s keeps positive-debt order and appends zero/credit debts', (strategy, ids) => {
            const credit = debt({ id: 'credit', balance: -56.25, rate: 99 });
            const zero = debt({ id: 'zero', balance: 0, rate: 100 });
            const tiny = debt({ id: 'tiny', balance: 50, rate: 2 });
            const input = [credit, big, zero, small, mid, tiny];
            const before = input.map(row => ({ ...row }));
            const sorted = sortDebtsByStrategy(input, strategy);
            expect(sorted.map(row => row.id)).toEqual([...ids, 'credit', 'zero']);
            expect(input).toEqual(before);
            for (const row of sorted) expect(row).toBe(input.find(original => original.id === row.id));
        });

        it.each(['avalanche', 'snowball', 'hybrid'] as const)(
            '%s handles missing balance and rate without changing the records', strategy => {
                const unknownBalance = debt({ id: 'unknown', balance: undefined, rate: 99 });
                const unknownRate = debt({ id: 'no-rate', balance: 200, rate: undefined });
                const sorted = sortDebtsByStrategy([unknownBalance, unknownRate, small], strategy);
                expect(sorted).toHaveLength(3);
                expect(sorted.at(-1)).toBe(unknownBalance);
                expect(unknownBalance.balance).toBeUndefined();
                expect(unknownRate.rate).toBeUndefined();
            }
        );

        it.each(['avalanche', 'snowball', 'hybrid'] as const)(
            '%s leaves the simulator pay order and payoff plan for positive debts unchanged', strategy => {
                vi.useFakeTimers();
                vi.setSystemTime(new Date(2026, 10, 5, 12));
                try {
                    const positive = [big, small, mid];
                    const mixed = [debt({ balance: -56.25, rate: 26.99 }), ...positive, debt({ balance: 0 })];
                    expect(sortDebtsByStrategy(mixed.filter(row => row.balance > 0), strategy))
                        .toEqual(sortDebtsByStrategy(positive, strategy));
                    expect(calculatePayoffSummary(mixed, 100, strategy))
                        .toEqual(calculatePayoffSummary(positive, 100, strategy));
                } finally {
                    vi.useRealTimers();
                }
            }
        );
    });
});

describe('basic aggregates', () => {
    it('uses targets only for the accelerated plan and never offsets debt with card credit', () => {
        const rows = [debt({ balance: 1000, minPayment: 50, targetPayment: 100 }), debt({ balance: -200 })];
        expect(calculatePayoffSummary(rows, 0).payoffMonths).toBe(20);
        expect(calculatePayoffSummary(rows, 0, 'avalanche', 0, [], true).payoffMonths).toBe(10);
        expect(calculatePayoffSummary(rows, 0).timeSeries[0].totalBalance).toBe(1000);
    });
    it('does not offset other debts or accrue interest or minimum dues on card credit', () => {
        const debts = [debt({ balance: -50, rate: 24 }), debt({ balance: 200, rate: 0, minPayment: 20 })];
        expect(calculateTotalDebt(debts)).toBe(200);
        expect(calculateTotalMinPayment(debts)).toBe(20);
        expect(calculateDailyInterest(debts)).toBe(0);
    });
    it('totals balances and minimum payments', () => {
        const debts = [debt({ balance: 100, minPayment: 10 }), debt({ balance: 250, minPayment: 25 })];
        expect(calculateTotalDebt(debts)).toBe(350);
        expect(calculateTotalMinPayment(debts)).toBe(35);
    });

    it('computes daily interest from APR', () => {
        // 3650 at 10% APR → 365/year → exactly 1.00/day
        expect(calculateDailyInterest([debt({ balance: 3650, rate: 10 })])).toBeCloseTo(1.0, 10);
    });
});

// H1, BL-O147: the Expenses Smart Insight said an extra $100 on a $2,005 card at
// 20% saves $32.96 this month. That is the whole month's interest on the whole
// balance. $100 less owed saves 100 * 20% / 12 = $1.67 in a month.
describe('extraPaymentInsight (Smart Insight on Expenses)', () => {
    const card = debt({ id: 'visa', name: 'Mock Visa', balance: 2005, rate: 20 });

    it('saves a month of interest on the $100, not on the whole balance', () => {
        const insight = extraPaymentInsight(card);
        expect(insight.dailyInterest).toBeCloseTo(2005 * 0.20 / 365, 10); // $1.10/day
        expect(insight.monthlySaving).toBeCloseTo(100 * 0.20 / 12, 10);  // $1.67
        expect(insight.monthlySaving.toFixed(2)).toBe('1.67');
    });

    it('uses the balance when less than $100 is owed', () => {
        expect(extraPaymentInsight(debt({ balance: 60, rate: 24 })).monthlySaving).toBeCloseTo(60 * 0.24 / 12, 10);
    });

    it('saves nothing on a card in credit or at 0%', () => {
        expect(extraPaymentInsight(debt({ balance: -50, rate: 24 }))).toEqual({ dailyInterest: 0, monthlySaving: 0 });
        expect(extraPaymentInsight(debt({ balance: 2005, rate: 0 }))).toEqual({ dailyInterest: 0, monthlySaving: 0 });
    });
});

describe('analyzeDebtRisk', () => {
    it('flags toxic when debt rate beats investing by >1%', () => {
        expect(analyzeDebtRisk(24, 7).status).toBe('toxic');
    });
    it('flags leverage when investing beats debt by >1%', () => {
        expect(analyzeDebtRisk(3, 7).status).toBe('leverage');
    });
    it('neutral inside the ±1% band', () => {
        expect(analyzeDebtRisk(7.5, 7).status).toBe('neutral');
    });
});

describe('calculatePayoffSummary — simulation engine', () => {
    it('pays a 0% debt off in exactly balance/minPayment months with zero interest', () => {
        const r = calculatePayoffSummary([debt({ balance: 1000, rate: 0, minPayment: 100 })], 0);
        expect(r.payoffMonths).toBe(10);
        expect(r.totalInterest).toBe(0);
        expect(r.debtFreeDate).not.toBeNull();
        // Time series: initial snapshot + one per month
        expect(r.timeSeries).toHaveLength(11);
        expect(r.timeSeries[10].totalBalance).toBeCloseTo(0, 6);
    });

    it('accrues first-month interest at APR/12', () => {
        // 1200 at 12% APR → 1% monthly → first month interest exactly 12
        const r = calculatePayoffSummary([debt({ balance: 1200, rate: 12, minPayment: 1300 })], 0);
        expect(r.payoffMonths).toBe(1);
        expect(r.totalInterest).toBeCloseTo(12, 6);
    });

    it('extra payment shortens payoff and reduces interest', () => {
        const debts = () => [debt({ balance: 5000, rate: 20, minPayment: 100 })];
        const base = calculatePayoffSummary(debts(), 0);
        const boosted = calculatePayoffSummary(debts(), 200);
        expect(boosted.payoffMonths).toBeLessThan(base.payoffMonths);
        expect(boosted.totalInterest).toBeLessThan(base.totalInterest);
    });

    it('a one-time windfall in month 1 accelerates payoff', () => {
        const debts = () => [debt({ balance: 1000, rate: 0, minPayment: 100 })];
        const r = calculatePayoffSummary(debts(), 0, 'avalanche', 500);
        expect(r.payoffMonths).toBe(5); // 500 windfall + 100/mo
    });

    it('waterfalls surplus to the strategy target first', () => {
        const high = debt({ id: 'high', balance: 1000, rate: 30, minPayment: 25 });
        const low = debt({ id: 'low', balance: 1000, rate: 5, minPayment: 25 });
        const r = calculatePayoffSummary([low, high], 100, 'avalanche');
        // After month 1 the high-APR debt must have a lower balance than the low-APR one
        const m1 = r.timeSeries[1].debtBreakdown;
        const highBal = m1.find(d => d.id === 'high')!.balance;
        const lowBal = m1.find(d => d.id === 'low')!.balance;
        expect(highBal).toBeLessThan(lowBal);
    });

    it('deferred student loan with no graduation date never pays and hits the 600-month cap', () => {
        const loan = debt({
            type: 'student_loan',
            balance: 10000,
            rate: 5,
            minPayment: 0,
            studentLoanDetails: { status: 'in_school' }
        } as Partial<Debt>);
        const r = calculatePayoffSummary([loan], 0);
        expect(r.payoffMonths).toBe(600);
        expect(r.debtFreeDate).toBeNull(); // never becomes debt-free
    });

    it('deferred student loan wakes up at graduation and then pays', () => {
        const gradYear = new Date().getFullYear() + 1;
        const loan = debt({
            type: 'student_loan',
            balance: 1000,
            rate: 0,
            minPayment: 500,
            studentLoanDetails: { status: 'in_school', graduationDate: `${gradYear}-01-15` }
        } as Partial<Debt>);
        const r = calculatePayoffSummary([loan], 0);
        expect(r.payoffMonths).toBeGreaterThan(1); // deferred for a while
        expect(r.payoffMonths).toBeLessThan(600); // but does pay off
        expect(r.debtFreeDate).not.toBeNull();
    });

    it('does not invent payments when the minimum is zero', () => {
        const r = calculatePayoffSummary([debt({ balance: 200, rate: 0, minPayment: 0 })], 0);
        expect(r.payoffMonths).toBe(600);
        expect(r.timeSeries.at(-1)?.totalBalance).toBe(200);
    });

    it('returns an empty result for no debts', () => {
        const r = calculatePayoffSummary([], 100);
        expect(r.payoffMonths).toBe(0);
        expect(r.totalInterest).toBe(0);
    });
});

describe('calculateAccruedInterest (BL-O4)', () => {
    it('accrues balance * daily rate * days', () => {
        // 36.5% APR → exactly 0.1% per day → 1000 * 0.001 * 10 = 10
        const r = calculateAccruedInterest(1000, 36.5, '2026-01-01', '2026-01-11');
        expect(r.days).toBe(10);
        expect(r.interest).toBeCloseTo(10, 10);
    });

    it('same-day check accrues nothing', () => {
        expect(calculateAccruedInterest(1000, 10, '2026-07-08', '2026-07-08').interest).toBe(0);
    });

    it('never accrues backwards (future from-date)', () => {
        const r = calculateAccruedInterest(1000, 10, '2026-12-31', '2026-07-08');
        expect(r.days).toBe(0);
        expect(r.interest).toBe(0);
    });

    it('counts exact days across a DST transition month', () => {
        // US spring-forward happens in March; a 23-hour day must not drop a day
        expect(calculateAccruedInterest(1000, 10, '2026-03-01', '2026-04-01').days).toBe(31);
    });
});

describe('formatPayoffTime', () => {
    it('formats months, years, and mixes', () => {
        expect(formatPayoffTime(1)).toBe('1 month');
        expect(formatPayoffTime(11)).toBe('11 months');
        expect(formatPayoffTime(12)).toBe('1 year');
        expect(formatPayoffTime(24)).toBe('2 years');
        expect(formatPayoffTime(14)).toBe('1 year, 2 months');
    });
});

describe('checkStudentLoansForGraduation', () => {
    it('graduates in_school loans whose date has passed', () => {
        const past = debt({
            type: 'student_loan',
            studentLoanDetails: { status: 'in_school', graduationDate: '2020-05-15' }
        } as Partial<Debt>);
        const future = debt({
            type: 'student_loan',
            studentLoanDetails: { status: 'in_school', graduationDate: `${new Date().getFullYear() + 2}-05-15` }
        } as Partial<Debt>);
        const result = checkStudentLoansForGraduation([past, future]);
        expect(result).toHaveLength(1);
        expect(result[0].studentLoanDetails!.status).toBe('repayment');
    });

    it('ignores non-student loans and loans already in repayment', () => {
        const cc = debt({ type: 'credit_card' });
        const repaying = debt({
            type: 'student_loan',
            studentLoanDetails: { status: 'repayment', graduationDate: '2020-05-15' }
        } as Partial<Debt>);
        expect(checkStudentLoansForGraduation([cc, repaying])).toHaveLength(0);
    });
});

it.each([
    [2026, 0, 31, 2026, 1, 28],
    [2028, 0, 31, 2028, 1, 29],
    [2026, 7, 31, 2026, 8, 30],
])('clamps a one-month payoff from %i/%i/%i to the actual final month', (year, month, day, endYear, endMonth, endDay) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(year, month, day, 12));
    try {
        const result = calculatePayoffSummary([debt({ balance: 100, rate: 0, minPayment: 100 })], 0);
        expect(result.payoffMonths).toBe(1);
        expect(result.debtFreeDate).not.toBeNull();
        expect([
            result.debtFreeDate!.getFullYear(),
            result.debtFreeDate!.getMonth(),
            result.debtFreeDate!.getDate(),
        ]).toEqual([endYear, endMonth, endDay]);
        expect(result.timeSeries.at(-1)!.totalBalance).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});
