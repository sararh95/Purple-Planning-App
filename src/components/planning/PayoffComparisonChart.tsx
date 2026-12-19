import React from 'react';
import {
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    Legend
} from 'recharts';

export interface ComparisonDataPoint {
    month: number;
    date: string; // YYYY-MM-DD
    label: string; // e.g. "Jan '25"
    baselineBalance?: number;
    acceleratedBalance?: number;
}

interface PayoffComparisonChartProps {
    data: ComparisonDataPoint[];
}

const PayoffComparisonChart: React.FC<PayoffComparisonChartProps> = ({ data }) => {
    return (
        <div className="h-[400px] w-full">
            <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data} margin={{ top: 20, right: 30, left: 10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(107, 114, 128, 0.1)" />
                    <XAxis
                        dataKey="label"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fill: '#9CA3AF', fontSize: 11 }}
                        tickMargin={10}
                        interval={11} // Show roughly yearly labels if monthly data
                    />
                    <YAxis
                        axisLine={false}
                        tickLine={false}
                        tick={{ fill: '#9CA3AF', fontSize: 11 }}
                        tickFormatter={(value) => `$${value / 1000}k`}
                    />
                    <Tooltip
                        filterNull
                        contentStyle={{
                            backgroundColor: 'var(--color-background-surface)',
                            borderColor: 'var(--color-surface-border)',
                            borderRadius: '12px',
                            boxShadow: '0 4px 12px rgba(0,0,0,0.1)'
                        }}
                        itemStyle={{ fontWeight: 'bold' }}
                        formatter={(value) => [`$${Number(value).toLocaleString()}`, '']}
                        labelStyle={{ color: '#6B7280', marginBottom: '4px' }}
                    />
                    <Legend wrapperStyle={{ paddingTop: '20px' }} />

                    {/* Baseline Line (Slower, lighter color) */}
                    <Line
                        type="monotone"
                        dataKey="baselineBalance"
                        name="Current Path"
                        stroke="#9CA3AF"
                        strokeWidth={2}
                        strokeDasharray="5 5"
                        dot={false}
                        activeDot={{ r: 4 }}
                    />

                    {/* Accelerated Line (Faster, Primary Color) */}
                    <Line
                        type="monotone"
                        dataKey="acceleratedBalance"
                        name="Accelerated Path"
                        stroke="#8b5cf6" // Primary Purple
                        strokeWidth={3}
                        dot={false}
                        activeDot={{ r: 6 }}
                    />
                </LineChart>
            </ResponsiveContainer>
        </div>
    );
};

export default PayoffComparisonChart;
