import React, { useMemo } from 'react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import { Link } from 'react-router-dom';

interface SpendingBreakdownProps {
    transactions: any[];
}

const SpendingBreakdown: React.FC<SpendingBreakdownProps> = ({ transactions }) => {
    const { chartData, totalSpent } = useMemo(() => {
        // The parent supplies the selected period, including historical dates.
        const currentMonthExpenses = transactions.filter(t => t.type === 'expense');

        // Group by category
        const categoryMap = new Map<string, number>();
        currentMonthExpenses.forEach(t => {
            const current = categoryMap.get(t.category) || 0;
            categoryMap.set(t.category, current + t.amount);
        });

        // Convert to array and sort by amount
        const data = Array.from(categoryMap.entries())
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value);

        const total = data.reduce((sum, item) => sum + item.value, 0);

        const chartData = data.slice(0, 5);
        if (data.length > 5) chartData.push({ name: 'Other', value: data.slice(5).reduce((sum, item) => sum + item.value, 0) });
        return { chartData, totalSpent: total };
    }, [transactions]);

    const COLORS = ['#8b5cf6', '#f97316', '#3b82f6', '#10b981', '#f59e0b'];

    const CustomTooltip = ({ active, payload }: any) => {
        if (active && payload && payload.length) {
            const percentage = ((payload[0].value / totalSpent) * 100).toFixed(1);
            return (
                <div className="bg-[var(--color-background-surface)]/95 backdrop-blur-md border border-[var(--color-surface-border)] rounded-xl shadow-2xl p-3">
                    <p className="text-xs font-bold text-[var(--color-text-main)] mb-1">{payload[0].name}</p>
                    <p className="text-xs font-bold text-purple-500">${payload[0].value.toLocaleString()}</p>
                    <p className="text-[10px] text-[var(--color-text-muted)]">{percentage}% of total</p>
                </div>
            );
        }
        return null;
    };

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <div className="flex justify-between items-center mb-4">
                <div>
                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Spending Breakdown</h3>
                    <p className="text-[10px] text-[var(--color-text-muted)] uppercase tracking-wider mt-1">Selected Period</p>
                </div>
                <Link to="/expenses" className="material-symbols-outlined text-[var(--color-text-muted)] hover:text-primary cursor-pointer transition-colors">
                    arrow_forward
                </Link>
            </div>

            <div className="flex items-center justify-between gap-6">
                {/* Chart */}
                <div className="flex-shrink-0">
                    <ResponsiveContainer width={160} height={160}>
                        <PieChart>
                            <Pie
                                data={chartData}
                                cx="50%"
                                cy="50%"
                                innerRadius={50}
                                outerRadius={70}
                                paddingAngle={2}
                                dataKey="value"
                            >
                                {chartData.map((entry, index) => (
                                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                ))}
                            </Pie>
                            <Tooltip content={<CustomTooltip />} />
                        </PieChart>
                    </ResponsiveContainer>
                    {/* Center label */}
                    <div className="relative -mt-[120px] flex flex-col items-center justify-center pointer-events-none">
                        <span className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase">Total</span>
                        <span className="text-lg font-black text-[var(--color-text-main)]">${totalSpent.toLocaleString()}</span>
                    </div>
                </div>

                {/* Legend */}
                <div className="flex-1 space-y-3">
                    {chartData.map((entry, index) => {
                        const percentage = ((entry.value / totalSpent) * 100).toFixed(0);
                        return (
                            <div key={entry.name} className="flex items-center justify-between">
                                <div className="flex items-center gap-2 flex-1">
                                    <div
                                        className="size-3 rounded-full shrink-0"
                                        style={{ backgroundColor: COLORS[index % COLORS.length] }}
                                    ></div>
                                    <span className="text-xs font-medium text-[var(--color-text-main)] truncate">{entry.name}</span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <span className="text-xs font-bold text-[var(--color-text-muted)]">{percentage}%</span>
                                    <span className="text-xs font-bold text-[var(--color-text-main)]">${entry.value.toLocaleString()}</span>
                                </div>
                            </div>
                        );
                    })}
                    {chartData.length === 0 && (
                        <p className="text-xs text-[var(--color-text-muted)] text-center py-4">No expenses in this period</p>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SpendingBreakdown;
