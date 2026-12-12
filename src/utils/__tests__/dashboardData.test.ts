import { it, expect, vi } from 'vitest';
import { dashboardBudgets, dashboardCashFlow, shiftDashboardMonth } from '../dashboardData';

it('selects one monthly budget and subtracts refunds using canonical category matching', () => {
    const budgets = [
        { id: 'global', category: 'Food', limit: 900 },
        { id: 'aug', category: 'Food', limit: 100, month: '2026-08' },
        { id: 'sep', category: 'Food', limit: 200, month: '2026-09' },
        { id: 'oct', category: 'Food', limit: 300, month: '2026-10' },
    ];
    const rows = [{ type: 'expense', category: ' food ', amount: 50, date: '2026-09-01' }, { type: 'income', category: 'FOOD', amount: 20, date: '2026-09-02' }, { type: 'expense', category: 'Food', amount: 99, date: '2026-08-01' }];
    expect(dashboardBudgets(budgets, rows, '2026-09', '2026-09')).toEqual([{ id: 'sep', category: 'Food', limit: 200, month: '2026-09', spent: 30 }]);
});

it('does not apply current global defaults to an unrelated historical month', () => {
    expect(dashboardBudgets([{ id: 'global', category: 'Food', limit: 900 }], [], '2026-08', '2026-09')).toEqual([]);
});

it('anchors six months of real cash flow to the chosen month across a year boundary', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 8, 15));
    try {
        const result = dashboardCashFlow([{ type: 'expense', amount: 80, date: '2025-12-31' }, { type: 'income', amount: 200, date: '2026-01-01' }, { type: 'expense', amount: 70, date: '2026-02-01' }], new Date(2026, 0, 31));
        expect(result.map(row => row.monthKey)).toEqual(['2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01']);
        expect(result[4].expenses).toBe(80);
        expect(result[5]).toMatchObject({ income: 200, expenses: 0, netSavings: 200 });
    } finally { vi.useRealTimers(); }
});

it('month navigation from January 31 lands on February 1', () => {
    const next = shiftDashboardMonth(new Date(2026, 0, 31), 1);
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2026, 1, 1]);
});
import { calculateTrend } from '../analytics';
it('reports worsening negative savings as a decline rather than growth', () => {
    expect(calculateTrend(-100, -80)).toBe(-25);
    expect(calculateTrend(-60, -80)).toBe(25);
});
it('does not report zero percent change when new income has no nonzero baseline', () => {
    expect(calculateTrend(20, 0)).toBeNull();
    expect(calculateTrend(0, 0)).toBe(0);
});