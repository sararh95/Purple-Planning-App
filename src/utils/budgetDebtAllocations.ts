import type { BNPLPlan, Budget, Debt, Transaction } from '../types';
import { normaliseCategory } from '../../functions/src/budgetMatching';
import { paymentStatusFor } from './paymentStatus';

/** Manual categories replace the matching derived allowance, never add to it. */
export function budgetDebtAllocations(debts: Debt[], transactions: Transaction[], plans: BNPLPlan[], month: string, budgets: Budget[]) {
    const manual = new Set(budgets.filter(row => row.type === 'debt').map(row => normaliseCategory(row.category)));
    return debts.filter(debt => !manual.has(normaliseCategory(debt.name))).map(debt => {
        const payment = paymentStatusFor(debt, transactions, month);
        let limit = payment.expected; let spent = payment.paid;
        const breakdown: { label: string; amount: number; subtext?: string }[] = [];
        if (debt.type === 'bnpl') {
            const current = plans.filter(plan => plan.debtId === debt.id);
            const selected = current.length ? current : debt.bnplPlans || [];
            // Any V2 history is authoritative, including completed/refunded plans.
            if (selected.length) {
                limit = 0; spent = 0;
                for (const plan of selected) {
                    if (plan.status !== 'active' && plan.status !== 'completed') continue;
                    for (const installment of plan.installments) {
                        if (installment.dueDate.slice(0, 7) !== month || installment.status === 'cancelled') continue;
                        limit += installment.amount;
                        if (installment.status === 'paid') spent += installment.amount;
                        breakdown.push({ label: plan.merchant, amount: installment.amount,
                            subtext: `Due ${installment.dueDate} • ${installment.status === 'paid' ? 'Paid' : 'Pending'}` });
                    }
                }
            }
        }
        return { budget: { id: debt.id, category: debt.name, month, type: 'debt' as const,
            limit: Math.round(Math.max(0, limit) * 100) / 100, spent: Math.round(spent * 100) / 100 }, originalDebt: debt, breakdown };
    });
}
