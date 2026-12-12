import React, { useMemo } from 'react';
import { dashboardCashFlow } from '../utils/dashboardData';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';

interface CashFlowChartProps {
    transactions: any[]; anchorDate?: Date;
}

const CashFlowChart: React.FC<CashFlowChartProps> = ({ transactions, anchorDate = new Date() }) => {
    const chartData = useMemo(() => dashboardCashFlow(transactions, anchorDate), [transactions, anchorDate]);

    const CustomTooltip = ({ active, payload }: any) => {
        if (active && payload && payload.length) {
            return (
                <div className="bg-[var(--color-background-surface)]/95 backdrop-blur-md border border-[var(--color-surface-border)] rounded-xl shadow-2xl p-3">
                    <p className="text-xs font-bold text-[var(--color-text-main)] mb-2">{payload[0].payload.month}</p>
                    <div className="space-y-1">
                        <div className="flex items-center justify-between gap-4">
                            <span className="text-[10px] text-emerald-500 font-medium flex items-center gap-1">
                                <div className="size-2 rounded-full bg-emerald-500"></div>
                                Income
                            </span>
                            <span className="text-xs font-bold text-emerald-500">${payload[0].value.toLocaleString()}</span>
                        </div>
                        <div className="flex items-center justify-between gap-4">
                            <span className="text-[10px] text-orange-500 font-medium flex items-center gap-1">
                                <div className="size-2 rounded-full bg-orange-500"></div>
                                Expenses
                            </span>
                            <span className="text-xs font-bold text-orange-500">${payload[1].value.toLocaleString()}</span>
                        </div>
                        <div className="flex items-center justify-between gap-4 pt-1 border-t border-[var(--color-surface-border)]">
                            <span className="text-[10px] text-purple-500 font-medium flex items-center gap-1">
                                <div className="size-2 rounded-full bg-purple-500"></div>
                                Net
                            </span>
                            <span className={`text-xs font-bold ${payload[2].value >= 0 ? 'text-purple-500' : 'text-red-500'}`}>
                                ${payload[2].value.toLocaleString()}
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
                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Cash Flow Trend</h3>
                    <p className="text-[10px] text-[var(--color-text-muted)] uppercase tracking-wider mt-1">Six months through {anchorDate.toLocaleString('default', { month: 'long', year: 'numeric' })}</p>
                </div>
                <div className="flex gap-4 text-[10px] font-bold">
                    <span className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
                        <div className="size-2 rounded-full bg-emerald-500"></div> Income
                    </span>
                    <span className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
                        <div className="size-2 rounded-full bg-orange-500"></div> Expenses
                    </span>
                    <span className="flex items-center gap-1.5 text-[var(--color-text-muted)]">
                        <div className="size-2 rounded-full bg-purple-500"></div> Net
                    </span>
                </div>
            </div>

            <ResponsiveContainer width="100%" height={250}>
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <defs>
                        <linearGradient id="colorIncome" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="colorExpenses" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#f97316" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
                        </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-surface-border)" opacity={0.3} />
                    <XAxis
                        dataKey="month"
                        stroke="var(--color-text-muted)"
                        style={{ fontSize: '11px', fontWeight: 600 }}
                        tickLine={false}
                    />
                    <YAxis
                        stroke="var(--color-text-muted)"
                        style={{ fontSize: '11px', fontWeight: 600 }}
                        tickLine={false}
                        tickFormatter={(value) => `$${value.toLocaleString()}`}
                    />
                    <Tooltip content={<CustomTooltip />} />
                    <Area
                        type="monotone"
                        dataKey="income"
                        stroke="#10b981"
                        strokeWidth={2}
                        fill="url(#colorIncome)"
                    />
                    <Area
                        type="monotone"
                        dataKey="expenses"
                        stroke="#f97316"
                        strokeWidth={2}
                        fill="url(#colorExpenses)"
                    />
                    <Area
                        type="monotone"
                        dataKey="netSavings"
                        stroke="#8b5cf6"
                        strokeWidth={2}
                        fill="none"
                        strokeDasharray="5 5"
                    />
                </AreaChart>
            </ResponsiveContainer>
        </div>
    );
};

export default CashFlowChart;
