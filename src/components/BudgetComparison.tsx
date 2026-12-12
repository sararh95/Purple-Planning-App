import React, { useMemo } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { Link } from 'react-router-dom';

interface BudgetComparisonProps {
    budgets: any[];
    periodLabel?: string;
}

const BudgetComparison: React.FC<BudgetComparisonProps> = ({ budgets, periodLabel = 'Selected month' }) => {
    const chartData = useMemo(() => {
        return budgets.map(budget => {
            const percentage = (budget.spent / budget.limit) * 100;
            const isOverBudget = percentage > 100;

            return {
                category: budget.category,
                spent: budget.spent,
                limit: budget.limit,
                percentage: Math.min(percentage, 100),
                isOverBudget
            };
        });
    }, [budgets]);

    const overallHealth = useMemo(() => {
        const onTrack = budgets.filter(b => b.spent <= b.limit).length;
        return budgets.length > 0 ? Math.round((onTrack / budgets.length) * 100) : 100;
    }, [budgets]);

    const CustomTooltip = ({ active, payload }: any) => {
        if (active && payload && payload.length) {
            const data = payload[0].payload;
            return (
                <div className="bg-[var(--color-background-surface)]/95 backdrop-blur-md border border-[var(--color-surface-border)] rounded-xl shadow-2xl p-3">
                    <p className="text-xs font-bold text-[var(--color-text-main)] mb-2">{data.category}</p>
                    <div className="space-y-1">
                        <div className="flex items-center justify-between gap-4">
                            <span className="text-[10px] text-[var(--color-text-muted)]">Spent</span>
                            <span className="text-xs font-bold text-[var(--color-text-main)]">${data.spent.toLocaleString()}</span>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                            <span className="text-[10px] text-[var(--color-text-muted)]">Budget</span>
                            <span className="text-xs font-bold text-[var(--color-text-muted)]">${data.limit.toLocaleString()}</span>
                        </div>
                        <div className="flex items-center justify-between gap-4 pt-1 border-t border-[var(--color-surface-border)]">
                            <span className="text-[10px] font-bold">Status</span>
                            <span className={`text-xs font-bold ${data.isOverBudget ? 'text-red-500' : 'text-emerald-500'}`}>
                                {data.isOverBudget ? 'Over Budget' : 'On Track'}
                            </span>
                        </div>
                    </div>
                </div>
            );
        }
        return null;
    };

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <div className="flex justify-between items-center mb-6">
                <div>
                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Budget vs Actual</h3>
                    <p className="text-[10px] text-[var(--color-text-muted)] uppercase tracking-wider mt-1">{periodLabel}</p>
                </div>
                <div className="flex items-center gap-2">
                    <div className={`px-3 py-1 rounded-full ${overallHealth >= 70 ? 'bg-emerald-500/10 text-emerald-500' : 'bg-red-500/10 text-red-500'} text-xs font-bold`}>
                        {overallHealth}% On Track
                    </div>
                    <Link to="/budget" className="material-symbols-outlined text-[var(--color-text-muted)] hover:text-primary cursor-pointer transition-colors">
                        arrow_forward
                    </Link>
                </div>
            </div>

            <div className="overflow-y-auto max-h-[300px] pr-2 custom-scrollbar">
                <div style={{ height: Math.max(200, chartData.length * 60) }}>
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={chartData} layout="vertical" margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-surface-border)" opacity={0.3} horizontal={false} />
                            <XAxis
                                type="number"
                                stroke="var(--color-text-muted)"
                                style={{ fontSize: '11px', fontWeight: 600 }}
                                tickLine={false}
                                domain={[0, 100]}
                                tickFormatter={(value) => `${value}%`}
                            />
                            <YAxis
                                type="category"
                                dataKey="category"
                                stroke="var(--color-text-muted)"
                                style={{ fontSize: '11px', fontWeight: 600 }}
                                tickLine={false}
                                width={100}
                            />
                            <Tooltip content={<CustomTooltip />} />
                            <Bar dataKey="percentage" radius={[0, 8, 8, 0]}>
                                {chartData.map((entry, index) => (
                                    <Cell
                                        key={`cell-${index}`}
                                        fill={entry.isOverBudget ? '#ef4444' : '#10b981'}
                                    />
                                ))}
                            </Bar>
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            </div>

            {chartData.length === 0 && (
                <div className="flex items-center justify-center h-[200px]">
                    <p className="text-sm text-[var(--color-text-muted)]">No budgets set up yet</p>
                </div>
            )}
        </div>
    );
};

export default BudgetComparison;
