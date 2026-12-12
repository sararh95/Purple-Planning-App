import type { BNPLPlan, Debt, Transaction } from '../types';
import { formatLocalDateString } from './dateUtils';
import { debtOccurrenceStatus } from './paymentStatus';

const dayNumber = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };

/** Dated unpaid occurrences through the next 30 days, including current arrears. */
export function upcomingDebtBills(debts: Debt[], transactions: Transaction[], plans: BNPLPlan[], today: Date) {
    const todayKey = formatLocalDateString(today); const firstDay = dayNumber(todayKey);
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 30);
    const endKey = formatLocalDateString(end);
    const months: string[] = [];
    for (let date = new Date(today.getFullYear(), today.getMonth(), 1); date <= end; date = new Date(date.getFullYear(), date.getMonth() + 1, 1)) months.push(formatLocalDateString(date).slice(0, 7));
    return debts.flatMap(debt => {
        if (debt.type === 'bnpl') {
            const current = plans.filter(plan => plan.debtId === debt.id);
            const selected = current.length ? current : debt.bnplPlans || [];
            if (selected.length) return selected.filter(plan => plan.status === 'active').flatMap(plan => plan.installments
                .filter(row => row.status === 'pending' && row.dueDate <= endKey && row.amount > 0)
                .map(row => ({ id: `${debt.id}-${plan.id}-${row.id}`, name: `${debt.name}: ${plan.merchant}`, type: 'debt' as const,
                    minPayment: row.amount, daysUntil: dayNumber(row.dueDate) - firstDay })));
        }
        if (debt.balance <= 0) return [];
        // BL-O186: the window can hold this month and next. Together they ask no more than the debt owes.
        let owed = Math.round(debt.balance * 100);
        return months.flatMap(month => debtOccurrenceStatus(debt, transactions, month, todayKey.slice(0, 7))
            .filter(row => row.date && row.date <= endKey && !row.isPaid)
            .map(row => { const due = Math.min(Math.round((row.amount - row.paidAmount) * 100), owed); owed -= due; return { row, due }; })
            .filter(({ due }) => due > 0)
            .map(({ row, due }) => ({ id: `${debt.id}-${month}-${row.key}`, name: debt.name, type: 'debt' as const,
                minPayment: due / 100, daysUntil: dayNumber(row.date!) - firstDay })));
    });
}
