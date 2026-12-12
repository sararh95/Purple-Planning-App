import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { paymentStatusFor } from '../paymentStatus';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import type { Debt, Transaction } from '../../types';
import DebtCard from '../../components/DebtCard';
import { calculatePayoffSummary } from '../debtCalculations';
import { vi } from 'vitest';

const weekly: Debt = { id: 'weekly', name: 'Weekly loan', type: 'loan', balance: 2000, minPayment: 50, rate: 0, frequency: 'weekly', startDate: '2026-09-01' };
const paid: Transaction = { id: 'payment', linkedDebtId: weekly.id, date: '2026-09-02', amount: 75, type: 'expense', category: 'Debt', description: 'Weekly payment' };
function calendar(debt: Debt, transactions: Transaction[] = []) {
    let result: ReturnType<typeof useCalendarEvents>;
    function Probe() { result = useCalendarEvents({ debts: [debt], transactions, subscriptions: [], budgets: [], bnplPlans: [], currentDate: new Date(2026, 8, 1) }); return null; }
    renderToStaticMarkup(<Probe />); return result!;
}

describe('recurring debt obligations', () => {
    it('forecasts actual occurrences and does not add saved projections to the calendar', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 1));
        try {
            const result = calculatePayoffSummary([weekly], 0);
            expect(result.timeSeries[1].totalBalance).toBe(1750);
            expect(calendar({ ...weekly, projectedInstallments: [{ id: 'old', dueDate: '2026-09-01', amount: 250, status: 'pending' }] as any }).eventsByDay.get(1)).toHaveLength(1);
        } finally { vi.useRealTimers(); }
    });
    it('shows the month total and first unpaid occurrence on the payment card', () => {
        const html = renderToStaticMarkup(<DebtCard debt={weekly} strategy="avalanche" selectedMonth={new Date(2026, 8, 1)} />);
        expect(html).toContain('$250');
        expect(html).toContain('Due Sep 1');
    });
    it('counts five weekly minimums and subtracts a partial payment once', () => {
        expect(paymentStatusFor(weekly, [paid], '2026-09')).toMatchObject({ expected: 250, paid: 75, remaining: 175, state: 'partial' });
    });
    it('allocates paid money to earliest occurrences instead of marking the whole month paid', () => {
        const result = calendar(weekly, [paid]);
        expect(result.monthlyStats).toMatchObject({ totalExpected: 250, totalPaid: 75, remaining: 175 });
        const rows = result.monthlyStats.breakdown.filter(row => row.type === 'debt');
        expect(rows.map(row => [row.dueDate, row.amount, row.paidAmount, row.isPaid])).toEqual([
            ['2026-09-01', 50, 50, true], ['2026-09-08', 50, 25, false], ['2026-09-15', 50, 0, false], ['2026-09-22', 50, 0, false], ['2026-09-29', 50, 0, false]
        ]);
        expect(result.eventsByDay.get(1)?.find(row => row.eventType === 'bill')?.isPaid).toBe(true);
        expect(result.eventsByDay.get(8)?.find(row => row.eventType === 'bill')?.isPaid).toBe(false);
    });
    it('keeps a monthly target separate from the minimum of each occurrence', () => {
        expect(paymentStatusFor({ ...weekly, targetPayment: 300 }, [], '2026-09').expected).toBe(300);
        expect(paymentStatusFor({ ...weekly, targetPayment: 100 }, [], '2026-09').expected).toBe(250);
        expect(calendar({ ...weekly, targetPayment: 300 }).monthlyStats.totalExpected).toBe(300);
    });
    it('uses a continuous biweekly anchor across month boundaries and no dues before the first date', () => {
        const debt = { ...weekly, frequency: 'bi-weekly' as const, startDate: '2026-08-25' };
        expect(calendar(debt).monthlyStats.breakdown.map(row => row.dueDate)).toEqual(['2026-09-08', '2026-09-22']);
        expect(paymentStatusFor({ ...debt, startDate: '2026-10-01' }, [], '2026-09').expected).toBe(0);
    });
});
