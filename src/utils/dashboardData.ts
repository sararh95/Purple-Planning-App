import { normaliseCategory, transactionMatchesBudget, spendContribution } from '../../functions/src/budgetMatching';
import { isLegacyMonthCarry } from './budgetLogic';

/** Monthly budgets override current-month legacy defaults, once per category. */
export const dashboardBudgets = (budgets: any[], transactions: any[], month: string, currentMonth: string) => {
    const selected = new Map<string, any>();
    for (const budget of budgets) {
        if (budget.month !== month && (budget.month || month !== currentMonth)) continue;
        const key = normaliseCategory(budget.category);
        const existing = selected.get(key);
        if (!existing || (budget.month && !existing.month)) selected.set(key, budget);
    }
    return [...selected.values()].map(budget => ({
        ...budget,
        spent: transactions.reduce((sum, row) => !isLegacyMonthCarry(row) && row.date?.slice(0, 7) === month && transactionMatchesBudget(row, budget)
            ? sum + Math.round(spendContribution(row) * 100) : sum, 0) / 100,
    }));
};
export const dashboardCashFlow = (transactions: any[], anchor: Date) => {
    const now = anchor;
    return Array.from({ length: 6 }, (_, i) => {
        const date = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1);
        const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        const rows = transactions.filter(t => t.date.slice(0, 7) === monthKey);
        const income = rows.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
        const expenses = rows.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
        return { monthKey, month: date.toLocaleString('default', { month: 'short', year: 'numeric' }), income, expenses, netSavings: income - expenses };
    });
};

export const shiftDashboardMonth = (date: Date, delta: number) => {
    return new Date(date.getFullYear(), date.getMonth() + delta, 1);
};
