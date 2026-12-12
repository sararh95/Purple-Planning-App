import React from 'react';
import { computeNetWorth } from '../utils/netWorth';

interface NetWorthChartProps {
    accounts: any[];
    debts: any[];
}

const NetWorthChart: React.FC<NetWorthChartProps> = ({ accounts, debts }) => {
    const { assets, liabilities, netWorth } = computeNetWorth(accounts, debts);
    const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <div className="flex justify-between items-start gap-4 mb-6">
                <div>
                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Net Worth</h3>
                    <p className="text-xs text-[var(--color-text-muted)] mt-1">Current account and debt balances</p>
                </div>
                <div className="text-2xl font-black text-[var(--color-text-main)]">{money(netWorth)}</div>
            </div>
            <dl className="grid grid-cols-2 gap-4 mb-6">
                <div><dt className="text-xs text-[var(--color-text-muted)]">Assets</dt><dd className="font-bold text-[var(--color-text-main)]">{money(assets)}</dd></div>
                <div><dt className="text-xs text-[var(--color-text-muted)]">Liabilities</dt><dd className="font-bold text-[var(--color-text-main)]">{money(liabilities)}</dd></div>
            </dl>
            <p className="text-sm text-[var(--color-text-muted)]">Net-worth history is unavailable. A change comparison needs recorded historical balances.</p>
        </div>
    );
};

export default NetWorthChart;