import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import SpendingBreakdown from '../../components/SpendingBreakdown';
import NetWorthChart from '../../components/NetWorthChart';
import QuickStatsGrid from '../../components/QuickStatsGrid';
import FinancialHealthScore from '../../components/FinancialHealthScore';
import BudgetComparison from '../../components/BudgetComparison';

const spending = (amount: number, category: string, date = '2026-08-10') => ({ amount, category, date, type: 'expense' });
const renderSpending = (transactions: any[]) => renderToStaticMarkup(<MemoryRouter><SpendingBreakdown transactions={transactions} /></MemoryRouter>);

describe('dashboard financial displays', () => {
    it('includes every category in the spending total and exposes the smaller categories', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 7, 15));
        try {
            const html = renderSpending([600, 500, 400, 300, 200, 100].map((amount, i) => spending(amount, `Category ${i}`)));
            expect(html).toContain('2,100');
            expect(html).toContain('Other');
        } finally { vi.useRealTimers(); }
    });
    it('renders the historical transactions supplied by the selected period', () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 15));
        try { expect(renderSpending([spending(80, 'Historical food')])).toContain('80'); }
        finally { vi.useRealTimers(); }
    });
    it('shows actual current net worth and admits that historical comparison is unavailable', () => {
        const html = renderToStaticMarkup(<NetWorthChart accounts={[{ type: 'checking', balance: 12000 }]} debts={[{ balance: 2000 }]} />);
        expect(html).toContain('10,000');
        expect(html).toMatch(/history.*unavailable/i);
        expect(html).not.toContain('Last 6 Months');
    });
    it('does not invent a different financial history when the same totals render again', () => {
        const props = { monthlyIncome: 1000, monthlyExpenses: 200, netSavings: 800, totalDebt: 500, incomeChange: 0, expensesChange: 0, savingsChange: 0, debtChange: 0 };
        const random = vi.spyOn(Math, 'random');
        try {
            random.mockReturnValue(0.2);
            const first = renderToStaticMarkup(<QuickStatsGrid {...props} />);
            random.mockReturnValue(0.8).mockReturnValueOnce(0.1);
            expect(renderToStaticMarkup(<QuickStatsGrid {...props} />)).toBe(first);
        } finally { random.mockRestore(); }
    });
});
it('does not claim a debt percentage change when historical balances are unavailable', () => {
    const html = renderToStaticMarkup(<QuickStatsGrid monthlyIncome={1000} monthlyExpenses={200} netSavings={800} totalDebt={500} incomeChange={0} expensesChange={0} savingsChange={0} debtChange={null} />);
    expect(html).toContain('History unavailable');
    expect(html).not.toContain('NaN');
});
it('distinguishes unchanged net worth from missing history', () => {
    const props = { monthlyIncome: 1000, monthlyExpenses: 100, totalDebt: 100, budgetsOnTrack: 1, totalBudgets: 1 };
    expect(renderToStaticMarkup(<FinancialHealthScore {...props} netWorthChange={0} />)).toContain('Unchanged');
    expect(renderToStaticMarkup(<FinancialHealthScore {...props} netWorthChange={null as any} />)).toContain('History unavailable');
});
it('labels the selected historical budget month', () => {
    const Component = BudgetComparison as React.ComponentType<any>;
    const html = renderToStaticMarkup(<MemoryRouter><Component budgets={[]} periodLabel="August 2026" /></MemoryRouter>);
    expect(html).toContain('August 2026');
    expect(html).not.toContain('This Month');
});
