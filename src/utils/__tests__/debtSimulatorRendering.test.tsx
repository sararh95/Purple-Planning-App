import React from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Tooltip } from 'recharts';
import DebtSimulator, { type PayoffPlanInputs } from '../../components/planning/DebtSimulator';
import type { ComparisonDataPoint } from '../../components/planning/PayoffComparisonChart';
import type { SimBnplPlan } from '../debtCalculations';
import type { Debt } from '../../types';

const finance = vi.hoisted(() => ({
    debts: [{ id: 'slow', name: 'Synthetic slow loan', balance: 1000, rate: 0, minPayment: 1 }] as Debt[],
    projectedSafeToSpend: 0, allBNPLPlans: [] as SimBnplPlan[],
}));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => finance }));

const chart = vi.hoisted(() => ({
    data: vi.fn<(data: ComparisonDataPoint[]) => void>(),
    tooltip: vi.fn<(props: React.ComponentProps<typeof Tooltip>) => void>(),
}));
vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: React.PropsWithChildren) => children,
    LineChart: ({ children, data }: React.PropsWithChildren<{ data: ComparisonDataPoint[] }>) => {
        chart.data(data);
        return children;
    },
    Tooltip: (props: React.ComponentProps<typeof Tooltip>) => { chart.tooltip(props); return null; },
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Legend: () => null,
    Line: () => null,
}));

describe('capped simulator explanation', () => {
    it('filters credits before choosing the two hybrid quick wins', () => {
        const previous = finance.debts;
        finance.debts = [
            { id: 'credit', name: 'Credit marker', balance: -50, rate: 0, minPayment: 0 },
            { id: 'a', name: 'Alpha marker', balance: 100, rate: 1, minPayment: 10 },
            { id: 'b', name: 'Bravo marker', balance: 200, rate: 2, minPayment: 10 },
            { id: 'c', name: 'Charlie marker', balance: 1000, rate: 30, minPayment: 10 },
        ];
        try {
            const html = renderToStaticMarkup(<DebtSimulator initialPlan={{ strategy: 'hybrid', extraPayment: 0, oneTimePayment: 0 }} />);
            const attackPlan = html.split('Attack Plan')[1];
            expect(attackPlan.indexOf('Alpha marker')).toBeLessThan(attackPlan.indexOf('Bravo marker'));
            expect(attackPlan.indexOf('Bravo marker')).toBeLessThan(attackPlan.indexOf('Charlie marker'));
            expect(attackPlan).not.toContain('Credit marker');
        } finally { finance.debts = previous; }
    });
    it('reports the forecast limit without claiming interest grows on a zero-interest loan', () => {
        const html = renderToStaticMarkup(<DebtSimulator initialPlan={{ strategy: 'avalanche', extraPayment: 0, oneTimePayment: 0 }} />);
        expect(html).toContain('Synthetic slow loan still has a balance after 600 months.');
        expect(html).toContain('Savings unavailable');
        expect(html).not.toContain('>Never<');
        expect(html).not.toContain('interest grows faster');
        expect(html).toContain('Simplified monthly-interest estimate');
    });
});

const card = (balance: number, rate: number, minPayment: number, fields: Partial<Debt> = {}): Debt => ({
    id: 'card', name: 'Example card', type: 'credit_card', balance, rate, minPayment, ...fields,
});
const repayment = card(1000, 10, 200, {
    id: 'repayment', name: 'Repayment loan', type: 'student_loan',
    studentLoanDetails: { status: 'repayment', disbursementDate: '2024-01-31' },
});
const campus = card(5000, 20, 300, {
    id: 'campus', name: 'Campus loan', type: 'student_loan',
    studentLoanDetails: { status: 'in_school', graduationDate: '2028-01-31', disbursementDate: '2024-01-31' },
});
const grace = card(3000, 5, 0, {
    id: 'grace', name: 'Grace loan', type: 'student_loan',
    studentLoanDetails: { status: 'grace', disbursementDate: '2024-01-31' },
});
const costly = card(10000, 30, 100);
const render = (debts: Debt[], changes: Partial<PayoffPlanInputs> = {}, plans: SimBnplPlan[] = []) => {
    finance.debts = debts;
    finance.allBNPLPlans = plans;
    const initialPlan = { strategy: 'avalanche', extraPayment: 0, oneTimePayment: 0, ...changes } as const;
    return renderToStaticMarkup(<DebtSimulator initialPlan={initialPlan} />);
};
const points = () => chart.data.mock.lastCall?.[0] ?? [];
const planStatus = (html: string, label: 'Minimum payments only' | 'This plan') =>
    html.split(`<section aria-label="${label}"`)[1]?.split('</section>')[0] ?? '';
const expectReason = (html: string, label: 'Minimum payments only' | 'This plan', reason: string) => {
    expect(planStatus(html, label).split(reason)).toHaveLength(2);
};
const expectUnavailable = (html: string) => {
    expect(html).toContain('Savings unavailable');
    expect(html).not.toMatch(/line-through|sooner|Interest Saved/);
};
const expectNoForecast = (html: string) => {
    expect(chart.data).not.toHaveBeenCalled();
    expect(html).not.toMatch(/Attack Plan|>Focus<|line-through|sooner|Interest Saved|Savings unavailable|600 months|Beyond forecast limit/);
};

describe('forecast card scope, cap reasons and chart', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 0, 31, 12));
        chart.data.mockClear();
        chart.tooltip.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
        finance.debts = [{ id: 'slow', name: 'Synthetic slow loan', balance: 1000, rate: 0, minPayment: 1 }];
        finance.allBNPLPlans = [];
    });

    it('names dated in-school and grace loans once and ranks only included debt for Focus', () => {
        const html = render([repayment, campus, grace]);
        expect(html).toContain('Payoff Date for Debts in This Forecast');
        expect(html).toContain('Jul 2026');
        expect(html.split('Campus loan is left out of this forecast because it is in school or in grace.')).toHaveLength(2);
        expect(html.split('Grace loan is left out of this forecast because it is in school or in grace.')).toHaveLength(2);
        const attack = html.split('Attack Plan')[1];
        expect(attack).toContain('Repayment loan');
        expect(attack).toContain('Focus');
        expect(attack).not.toMatch(/Campus loan|Grace loan/);
        expect(points()[0]).toMatchObject({ month: 0, baselineBalance: 1000, acceleratedBalance: 1000 });
    });

    it('shows named notes and no payoff date or comparison for all-deferred balances', () => {
        const html = render([campus], { extraPayment: 500, oneTimePayment: 10000 });
        expect(html).toContain('Payoff Date for Debts in This Forecast');
        expect(html).toContain('No payoff date for these debts.');
        expect(html).toContain('Campus loan is left out of this forecast because it is in school or in grace.');
        expect(html).not.toMatch(/\b\w{3} 20\d{2}\b/);
        expectNoForecast(html);
    });

    it('keeps the empty-list message and hides all forecast output', () => {
        const html = render([]);
        expect(html).toContain('You are Debt Free!');
        expect(html).toContain('You have no debts to simulate.');
        expect(html).not.toContain('left out');
        expectNoForecast(html);
    });

    it.each([0, -50])('says there are no balances to pay off for a $%i balance', balance => {
        const html = render([{ ...campus, balance }]);
        expect(html).toContain('You have no balances to pay off.');
        expect(html).not.toMatch(/left out|\b\w{3} 20\d{2}\b/);
        expectNoForecast(html);
    });

    it('keeps a zero-minimum card in the Attack Plan and explains both unpaid forecasts', () => {
        const html = render([card(200, 0, 0)]);
        expectReason(html, 'Minimum payments only', 'Example card remains unpaid because no payment reaches it.');
        expectReason(html, 'This plan', 'Example card remains unpaid because no payment reaches it.');
        expect(html.split('Attack Plan')[1]).toContain('Example card');
        expectUnavailable(html);
    });

    it.each([
        ['target', 100, 0, 0, 'Mar 2026'],
        ['boost', 0, 100, 0, 'Mar 2026'],
        ['windfall', 0, 0, 200, 'Feb 2026'],
    ] as const)('labels the completed $%s plan and names the unpaid minimum-only balance', (_name, targetPayment, extraPayment, oneTimePayment, endDate) => {
        const html = render([card(200, 0, 0, { targetPayment })], { extraPayment, oneTimePayment });
        expect(html).toContain(endDate);
        expectUnavailable(html);
        expect(planStatus(html, 'This plan')).toContain(endDate);
        expectReason(html, 'Minimum payments only', 'Example card remains unpaid because no payment reaches it.');
        expect(planStatus(html, 'This plan')).not.toContain('remains unpaid');
        expect(points()[0]).toMatchObject({ baselineBalance: 200, acceleratedBalance: 200 });
    });

    it('shows a growing minimum-only balance, a successful plan date and no false savings', () => {
        const html = render([costly], { extraPayment: 500 });
        expect(html).toContain('Nov 2027');
        expectUnavailable(html);
        expect(planStatus(html, 'This plan')).toContain('Nov 2027');
        expectReason(html, 'Minimum payments only', 'Example card remains unpaid because its minimum is below its interest.');
        expect(planStatus(html, 'Minimum payments only')).not.toMatch(/\b\w{3} 20\d{2}\b/);
    });

    it.each([
        [500, 22, 14329.43],
        [150.05, 345, 30056790.96],
    ] as const)('ends the minimum-only chart at this plan’s payoff month with a $%s boost', (extraPayment, month, balance) => {
        const html = render([costly], { extraPayment });
        expect(points()).toHaveLength(month + 1);
        expect(points()[0]).toMatchObject({ month: 0, baselineBalance: 10000, acceleratedBalance: 10000 });
        expect(points()[1]).toMatchObject({ month: 1, baselineBalance: 10150 });
        expect(points()[month]).toMatchObject({ month, acceleratedBalance: 0 });
        expect(points()[month].baselineBalance).toBeCloseTo(balance, 2);
        expect(html).toContain(`The minimum-only line stops when this plan pays off (month ${month}).`);
    });

    it('keeps both completed dates and the five-month comparison when truncating the minimum-only chart', () => {
        const html = render([card(1000, 0, 100)], { extraPayment: 100 });
        expect(html).toContain('Jun 2026');
        expect(html).toContain('Nov 2026');
        expect(html).toContain('5 months sooner');
        expect(html).toContain('Interest Saved');
        expect(points()).toHaveLength(6);
        expect(points()[5]).toMatchObject({ month: 5, baselineBalance: 500, acceleratedBalance: 0 });
        expect(html).toContain('The minimum-only line stops when this plan pays off (month 5).');
    });

    it.each([0, 100])('shows named growth reasons for both capped forecasts at a $%i boost', extraPayment => {
        const html = render([costly], { extraPayment });
        expectReason(html, 'Minimum payments only', 'Example card remains unpaid because its minimum is below its interest.');
        expectReason(html, 'This plan', 'Example card remains unpaid because its minimum is below its interest.');
        expectUnavailable(html);
    });

    it.each([
        [10000, 0, 120148.90],
        [10000, 100, 120148.90],
        [100000, 0, 1862382.38],
    ] as const)('keeps the actual month-120 balance for $%i with $%i boost and leaves later values missing', (balance, extraPayment, month120) => {
        const html = render([card(balance, 30, 100)], { extraPayment });
        expect(points()).toHaveLength(601);
        expect(points()[120].baselineBalance).toBeCloseTo(month120, 2);
        for (const point of points().slice(121)) {
            expect(point.baselineBalance).toBeUndefined();
            expect(point.acceleratedBalance).toBeGreaterThan(0);
        }
        expect(html).toContain('The minimum-only line shows the first 120 months.');
        expect(chart.tooltip.mock.lastCall?.[0].filterNull).toBe(true);
    });

    it.each([
        [card(10000, 30, 250), 'Example card&#x27;s balance is unchanged after 600 months.'],
        [card(601, 0, 1), 'Example card still has a balance after 600 months.'],
    ] as const)('distinguishes an interest-only balance from one that declines through the cap', (debt, reason) => {
        const html = render([debt]);
        expectReason(html, 'Minimum payments only', reason);
        expectReason(html, 'This plan', reason);
        expect(html).not.toContain('its minimum is below its interest');
    });

    it('names a short BNPL schedule only for the run that leaves it unpaid', () => {
        const provider = card(400, 0, 0, { id: 'provider', type: 'bnpl', name: 'Example provider' });
        const plans: SimBnplPlan[] = [{
            id: 'plan', debtId: 'provider', merchant: 'Example store', totalAmount: 250, remainingBalance: 250,
            frequency: 'monthly', startDate: '2026-04-01', status: 'active',
            installments: [{ id: 'inst', amount: 250, status: 'pending', dueDate: '2026-04-01' }],
        }];
        const html = render([provider], { oneTimePayment: 150 }, plans);
        expectReason(html, 'Minimum payments only', 'Example provider remains unpaid because its balance is above its plans.');
        expect(planStatus(html, 'This plan')).toContain('Apr 2026');
        expect(planStatus(html, 'This plan')).not.toContain('remains unpaid');
    });
});
