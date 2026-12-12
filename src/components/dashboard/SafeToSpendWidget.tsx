import React from 'react';
import { useFinance } from '../../context/FinanceContext';
import { Wallet, AlertTriangle } from 'lucide-react';
import { formatCurrency } from '../../utils/currency';

const SafeToSpendWidget: React.FC = () => {
    const { cashAvailabilityBreakdown: stats } = useFinance();
    return <section aria-label="Safe To Spend" className={`p-6 rounded-3xl border ${stats.available < 0
        ? 'bg-red-50 dark:bg-red-900/10 border-red-200 dark:border-red-800'
        : 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800'}`}>
        <div className="flex justify-between items-start mb-4">
            <div><h3 className="text-sm font-bold uppercase tracking-wider">Safe To Spend</h3>
                <p className="text-xs opacity-70 mt-1">Current bank cash after reservations</p></div>
            <Wallet size={20} />
        </div>
        <p className={`text-4xl font-black tracking-tight mb-4 ${stats.available < 0 ? 'text-red-600' : 'text-emerald-600'}`}>{formatCurrency(stats.available)}</p>
        {stats.available < 0 && <p className="flex gap-2 text-xs text-red-600 mb-4"><AlertTriangle size={14} />Cash does not cover these reservations.</p>}
        <dl className="space-y-2 border-t border-black/5 dark:border-white/10 pt-4 text-sm">
            {[
                ['Checking and savings', stats.cash], ['Reserved for goals', -stats.reservedGoals],
                ['Unpaid bills this month', -stats.unpaidBills], ['Unpaid debt payments', -stats.unpaidDebts]
            ].map(([label, amount]) => <div key={String(label)} className="flex justify-between gap-3"><dt>{label}</dt><dd className="font-medium">{formatCurrency(Number(amount))}</dd></div>)}
        </dl>
        <p className="text-xs opacity-70 mt-4">Recorded spending is already reflected in cash. Card credit and investments are excluded. Goal contributions earmark cash; they do not spend it.</p>
    </section>;
};
export default SafeToSpendWidget;
