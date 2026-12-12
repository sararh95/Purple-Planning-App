import React from 'react';
import { TrendingUp, TrendingDown, DollarSign, CreditCard, PiggyBank, AlertCircle } from 'lucide-react';

interface StatCardProps {
    title: string;
    value: string;
    change: number | null;
    icon: 'income' | 'expenses' | 'savings' | 'debt';
    positive?: boolean;
}

const StatCard: React.FC<StatCardProps> = ({ title, value, change, icon, positive = true }) => {
    const icons = {
        income: <DollarSign size={20} />,
        expenses: <CreditCard size={20} />,
        savings: <PiggyBank size={20} />,
        debt: <AlertCircle size={20} />
    };

    const colors = {
        income: 'text-emerald-500 bg-emerald-500/10',
        expenses: 'text-orange-500 bg-orange-500/10',
        savings: 'text-purple-500 bg-purple-500/10',
        debt: 'text-red-500 bg-red-500/10'
    };

    const isPositive = change !== null && (positive ? change >= 0 : change < 0);

    return (
        <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] hover:border-primary/30 transition-all group">
            <div className="flex items-start justify-between mb-3">
                <div className={`p-2.5 rounded-xl ${colors[icon]}`}>
                    {icons[icon]}
                </div>
                <div className={`flex items-center gap-1 text-xs font-bold ${isPositive ? 'text-emerald-500' : 'text-red-500'}`}>
                    {change === null ? <span className="text-[var(--color-text-muted)]">{icon === 'debt' ? 'History unavailable' : 'Comparison unavailable'}</span> : change === 0 ? 'Unchanged' : <>{change > 0 ? <TrendingUp size={14} /> : <TrendingDown size={14} />}{Math.abs(change).toFixed(0)}%</>}
                </div>
            </div>

            <div className="mb-3">
                <p className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider mb-1">{title}</p>
                <h3 className="text-2xl font-black text-[var(--color-text-main)]">{value}</h3>
            </div>

        </div>
    );
};

interface QuickStatsGridProps {
    monthlyIncome: number;
    monthlyExpenses: number;
    netSavings: number;
    totalDebt: number;
    incomeChange: number | null;
    expensesChange: number | null;
    savingsChange: number | null;
    debtChange: number | null;
}

const QuickStatsGrid: React.FC<QuickStatsGridProps> = ({
    monthlyIncome,
    monthlyExpenses,
    netSavings,
    totalDebt,
    incomeChange,
    expensesChange,
    savingsChange,
    debtChange
}) => {

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
            <StatCard
                title="Income in period"
                value={`$${monthlyIncome.toLocaleString()}`}
                change={incomeChange}
                icon="income"
                positive={true}
            />
            <StatCard
                title="Expenses in period"
                value={`$${monthlyExpenses.toLocaleString()}`}
                change={expensesChange}
                icon="expenses"
                positive={false}
            />
            <StatCard
                title="Net Savings"
                value={`${netSavings < 0 ? '-' : ''}$${Math.abs(netSavings).toLocaleString()}`}
                change={savingsChange}
                icon="savings"
                positive={true}
            />
            <StatCard
                title="Total Debt"
                value={`$${totalDebt.toLocaleString()}`}
                change={debtChange}
                icon="debt"
                positive={false}
            />
        </div>
    );
};

export default QuickStatsGrid;
