import React, { useMemo } from 'react';
import { parseLocalDate } from '../../utils/dateUtils';
import { useFinance } from '../../context/FinanceContext';
import { formatCurrency } from '../../utils';

const DeferredFundsWidget: React.FC = () => {
    const { transactions, loanAllocations } = useFinance();

    // Logic:
    // Deferred Funds = Sum of all FUTURE income transactions linked to student loans.
    // "Future" means date > current month end.

    const deferredAmount = useMemo(() => {
        const now = new Date();
        const currentMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0); // Last day of current month

        return transactions
            .filter(t => {
                const txDate = parseLocalDate(t.date);
                // Check if it's a generated loan transaction
                // (Using category or linkedDebtId check)
                const isLoanIncome = t.category === 'Student Loan Income' ||
                    (t.type === 'income' && t.linkedDebtId && loanAllocations.some(la => la.debtId === t.linkedDebtId));

                return isLoanIncome && txDate > currentMonthEnd;
            })
            .reduce((sum, t) => sum + t.amount, 0);
    }, [transactions, loanAllocations]);

    if (deferredAmount <= 0) return null;

    return (
        <div className="p-6 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-500/20 flex flex-col items-center justify-center text-center relative overflow-hidden group">
            {/* Background Pattern */}
            <div className="absolute top-0 right-0 p-4 opacity-10">
                <span className="material-symbols-outlined text-6xl text-amber-500">lock_clock</span>
            </div>

            <div className="size-12 rounded-full bg-amber-100 dark:bg-amber-500/10 flex items-center justify-center mb-3 z-10">
                <span className="material-symbols-outlined text-amber-600 dark:text-amber-500 text-2xl">lock</span>
            </div>

            <h3 className="text-sm font-bold text-amber-800 dark:text-amber-400 uppercase tracking-wider mb-1 z-10">Deferred Funds</h3>
            <h2 className="text-3xl font-bold text-amber-900 dark:text-amber-100 mb-2 z-10">{formatCurrency(deferredAmount)}</h2>

            <p className="text-xs text-amber-700/70 dark:text-amber-400/70 max-w-[200px] z-10">
                reserved for future months. Not available for spending today.
            </p>
        </div>
    );
};

export default DeferredFundsWidget;
