import React, { useMemo } from 'react';
import { TrendingUp, TrendingDown } from 'lucide-react';

interface FinancialHealthScoreProps {
    monthlyIncome: number;
    monthlyExpenses: number;
    totalDebt: number;
    budgetsOnTrack: number;
    totalBudgets: number;
    netWorthChange: number | null;
}

const FinancialHealthScore: React.FC<FinancialHealthScoreProps> = ({
    monthlyIncome,
    monthlyExpenses,
    totalDebt,
    budgetsOnTrack,
    totalBudgets,
    netWorthChange
}) => {
    const healthScore = useMemo(() => {
        if (monthlyIncome === 0) return 0;

        // Calculate components
        const debtToIncomeRatio = (totalDebt / (monthlyIncome * 12)) * 100;
        const savingsRate = ((monthlyIncome - monthlyExpenses) / monthlyIncome) * 100;
        const budgetAdherence = totalBudgets > 0 ? (budgetsOnTrack / totalBudgets) * 100 : 50;
        const netWorthTrend = netWorthChange == null ? 50 : netWorthChange > 0 ? 100 : netWorthChange < 0 ? 0 : 50;

        // Weighted score calculation
        const score = (
            (100 - Math.min(debtToIncomeRatio, 100)) * 0.3 +  // 30% weight
            Math.max(0, savingsRate) * 0.3 +                   // 30% weight
            budgetAdherence * 0.2 +                            // 20% weight
            netWorthTrend * 0.2                                // 20% weight
        );

        return Math.round(Math.max(0, Math.min(100, score)));
    }, [monthlyIncome, monthlyExpenses, totalDebt, budgetsOnTrack, totalBudgets, netWorthChange]);

    const getScoreColor = (score: number) => {
        if (score >= 80) return { bg: 'from-emerald-500 to-green-400', text: 'text-emerald-500', label: 'Excellent' };
        if (score >= 60) return { bg: 'from-yellow-500 to-amber-400', text: 'text-yellow-500', label: 'Good' };
        if (score >= 40) return { bg: 'from-orange-500 to-yellow-500', text: 'text-orange-500', label: 'Fair' };
        return { bg: 'from-red-500 to-orange-500', text: 'text-red-500', label: 'Needs Work' };
    };

    const scoreColor = getScoreColor(healthScore);
    const circumference = 2 * Math.PI * 45; // radius = 45
    const strokeDashoffset = circumference - (healthScore / 100) * circumference;

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden">
            {/* Background decoration */}
            <div className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-br from-primary/5 to-transparent rounded-full blur-2xl"></div>

            <div className="relative">
                <div className="flex flex-col items-center justify-center mb-4">
                    {/* Circular Progress */}
                    <div className="relative size-32 mb-3">
                        <svg className="transform -rotate-90 size-32">
                            {/* Background circle */}
                            <circle
                                cx="64"
                                cy="64"
                                r="45"
                                stroke="currentColor"
                                strokeWidth="8"
                                fill="none"
                                className="text-[var(--color-surface-border)]"
                            />
                            {/* Progress circle */}
                            <circle
                                cx="64"
                                cy="64"
                                r="45"
                                stroke="url(#healthGradient)"
                                strokeWidth="8"
                                fill="none"
                                strokeDasharray={circumference}
                                strokeDashoffset={strokeDashoffset}
                                strokeLinecap="round"
                                className="transition-all duration-1000 ease-out"
                            />
                            <defs>
                                <linearGradient id="healthGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                                    <stop offset="0%" className={`${scoreColor.bg.split(' ')[0].replace('from-', 'text-')}`} stopColor="currentColor" />
                                    <stop offset="100%" className={`${scoreColor.bg.split(' ')[1].replace('to-', 'text-')}`} stopColor="currentColor" />
                                </linearGradient>
                            </defs>
                        </svg>
                        {/* Score text */}
                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                            <span className={`text-3xl font-black ${scoreColor.text}`}>{healthScore}</span>
                            <span className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Score</span>
                        </div>
                    </div>

                    {/* Status label */}
                    <div className={`px-3 py-1 rounded-full ${scoreColor.bg.replace('from-', 'bg-').replace(' to-', '/20 border border-').split(' ')[0]}/20 border ${scoreColor.text.replace('text-', 'border-')}`}>
                        <span className={`text-xs font-bold ${scoreColor.text}`}>{scoreColor.label}</span>
                    </div>
                </div>

                {/* Breakdown */}
                <div className="space-y-2 pt-4 border-t border-[var(--color-surface-border)]">
                    <div className="flex items-center justify-between text-[10px]">
                        <span className="text-[var(--color-text-muted)] font-medium">Debt Management</span>
                        <span className={`font-bold ${monthlyIncome > 0 && totalDebt / (monthlyIncome * 12) < 0.3 ? 'text-emerald-500' : 'text-orange-500'}`}>
                            {monthlyIncome > 0 ? Math.round((totalDebt / (monthlyIncome * 12)) * 100) : 0}%
                        </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px]">
                        <span className="text-[var(--color-text-muted)] font-medium">Savings Rate</span>
                        <span className={`font-bold ${monthlyIncome > 0 && ((monthlyIncome - monthlyExpenses) / monthlyIncome) > 0.2 ? 'text-emerald-500' : 'text-orange-500'}`}>
                            {monthlyIncome > 0 ? Math.round(((monthlyIncome - monthlyExpenses) / monthlyIncome) * 100) : 0}%
                        </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px]">
                        <span className="text-[var(--color-text-muted)] font-medium">Budget Adherence</span>
                        <span className={`font-bold ${totalBudgets > 0 && budgetsOnTrack / totalBudgets > 0.7 ? 'text-emerald-500' : 'text-orange-500'}`}>
                            {totalBudgets > 0 ? Math.round((budgetsOnTrack / totalBudgets) * 100) : 0}%
                        </span>
                    </div>
                    <div className="flex items-center justify-between text-[10px]">
                        <span className="text-[var(--color-text-muted)] font-medium">Net Worth Trend</span>
                        <span className={`font-bold flex items-center gap-1 ${netWorthChange == null || netWorthChange === 0 ? 'text-[var(--color-text-muted)]' : netWorthChange > 0 ? 'text-emerald-500' : 'text-red-500'}`}>
                            {netWorthChange != null && netWorthChange !== 0 && (netWorthChange > 0 ? <TrendingUp size={10} /> : <TrendingDown size={10} />)}
                            {netWorthChange == null ? 'History unavailable' : netWorthChange === 0 ? 'Unchanged' : netWorthChange > 0 ? 'Growing' : 'Declining'}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default FinancialHealthScore;
