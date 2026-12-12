import React, { useMemo, useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { computeNetWorth } from '../utils/netWorth';
import { useFinance } from '../context/FinanceContext';
import { getTodayLocalDateString, formatLocalDateString } from '../utils/dateUtils';
import { dashboardBudgets, shiftDashboardMonth } from '../utils/dashboardData';
import { upcomingDebtBills } from '../utils/upcomingDebtBills';
import { upcomingSubscriptionBills } from '../utils/subscriptionMatching';
import { useSettings } from '../hooks/useSettings';
import { useCalendarEvents } from '../hooks/useCalendarEvents';
import { calculateTrend } from '../utils/analytics';
import { spendingTotals } from '../utils/spendingTotals';
import { formatCurrency } from '../utils';

import FinancialHealthScore from '../components/FinancialHealthScore';
import QuickStatsGrid from '../components/QuickStatsGrid';
import CompactCalendar from '../components/CompactCalendar';
import CashFlowChart from '../components/CashFlowChart';
import SpendingBreakdown from '../components/SpendingBreakdown';
import NetWorthChart from '../components/NetWorthChart';
import BudgetComparison from '../components/BudgetComparison';
import ManageAccountsModal from '../components/ManageAccountsModal';
import MonthlyObligationsCard from '../components/MonthlyObligationsCard';
import { InsightsFeed } from '../components/insights/InsightsFeed';
import DeferredFundsWidget from '../components/dashboard/DeferredFundsWidget';
import SafeToSpendWidget from '../components/dashboard/SafeToSpendWidget';
import { MoreVertical, Filter, Check, Settings, Wallet, CreditCard, Landmark, ChevronLeft, ChevronRight } from 'lucide-react';

const DashboardScreen: React.FC = () => {
    const navigate = useNavigate();
    const { transactions, goals, budgets, accounts, subscriptions, debts, loading, allBNPLPlans, bnplPlansIncludingHistory } = useFinance();
    const { settings } = useSettings();
    const userName = settings.userName || 'there';

    const [isAccountsModalOpen, setIsAccountsModalOpen] = useState(false);
    const [selectedDate, setSelectedDate] = useState<Date | null>(null); // Don't filter by specific day
    const [selectedMonth, setSelectedMonth] = useState<Date | null>(new Date()); // Default to current month

    // New State for Accounts Widget
    const [accountFilter, setAccountFilter] = useState<'all' | 'cash' | 'credit' | 'loans'>('all');
    // BL-O25: an abandoned "accounts menu" lived here — `showAccountsMenu` state,
    // a `menuRef`, and a click-outside useEffect. Larger than the ledger recorded:
    // the ref was never attached to any element, so `menuRef.current` was always
    // null and the handler could never fire, yet it still registered a
    // document-wide mousedown listener that ran on every click of the dashboard.
    // The state was never read either. Removed whole — the accounts widget's real
    // control is `accountFilter` above, which is untouched.

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const handleDateSelect = (date: Date) => {
        setSelectedDate(date);
        if (import.meta.env.DEV) console.log('Selected date:', date.toLocaleDateString());
        setSelectedMonth(new Date(date.getFullYear(), date.getMonth(), 1));
    };

    const handleMonthChange = (date: Date) => {
        setSelectedMonth(date);
        setSelectedDate(null); // Clear date filter when changing months
    };

    // Filter transactions based on selected date OR month
    const filteredTransactions = useMemo(() => {
        if (selectedDate) {
            // Filter by specific date
            return transactions.filter(t => {
                const [y, m, d] = t.date.split('-').map(Number);
                return d === selectedDate.getDate() &&
                    (m - 1) === selectedDate.getMonth() &&
                    y === selectedDate.getFullYear();
            });
        } else if (selectedMonth) {
            // Filter by month
            return transactions.filter(t => {
                const [y, m] = t.date.split('-').map(Number);
                return (m - 1) === selectedMonth.getMonth() && y === selectedMonth.getFullYear();
            });
        }

        // No filter - show all transactions
        return transactions;
    }, [transactions, selectedDate, selectedMonth]);

    // Derived Statistics - use filtered transactions
    const totalIncome = useMemo(() => filteredTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0), [filteredTransactions]);
    const { spending: totalExpenses, debtPayments } = useMemo(() => spendingTotals(filteredTransactions, debts), [filteredTransactions, debts]);
    const netSavings = totalIncome - totalExpenses;

    // Display copies only: chart components sum their amount fields. Original
    // rows still feed balances, budgets, obligations, calendar and all writes.
    const cashFlowTransactions = useMemo(() => transactions.map(t => t.type === 'expense'
        ? { ...t, amount: spendingTotals([t], debts).spending } : t), [transactions, debts]);
    const breakdownTransactions = useMemo(() => filteredTransactions.map(t => ({ ...t, amount: spendingTotals([t], debts).spending }))
        .filter(t => t.amount !== 0), [filteredTransactions, debts]);

    // Trend Calculations (Month over Month)
    const trends = useMemo(() => {
        const now = new Date();
        const currentMonth = selectedDate?.getMonth() ?? (selectedMonth?.getMonth() ?? now.getMonth());
        const currentYear = selectedDate?.getFullYear() ?? (selectedMonth?.getFullYear() ?? now.getFullYear());

        const prevDate = new Date(currentYear, currentMonth - 1, 1);
        const prevMonth = prevDate.getMonth();
        const prevYear = prevDate.getFullYear();

        const prevMonthTrans = transactions.filter(t => {
            const [y, m] = t.date.split('-').map(Number);
            return (m - 1) === prevMonth && y === prevYear;
        });

        const prevIncome = prevMonthTrans.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
        const prevExpenses = spendingTotals(prevMonthTrans, debts).spending;
        const prevSavings = prevIncome - prevExpenses;

        // Debt Trend (Total Liability Change - requires snapshots, but we'll approximate with net change)
        const debtTrend = 0;

        return {
            income: calculateTrend(totalIncome, prevIncome),
            expenses: calculateTrend(totalExpenses, prevExpenses),
            savings: calculateTrend(netSavings, prevSavings),
            debt: debtTrend
        };
    }, [transactions, selectedDate, selectedMonth, totalIncome, totalExpenses, netSavings, debts]);

    // BL-O54: one shared rule (src/utils/netWorth.ts). This screen used to leave
    // `bnpl` out of the asset EXCLUSION list while counting it as a liability,
    // so a BNPL account was subtracted twice. The `!d.linkedAccountId` guard
    // that lived here was right, and now lives in the helper for everyone.
    const { assets: totalAssets, liabilities: totalLiabilities, netWorth } = useMemo(
        () => computeNetWorth(accounts, debts),
        [accounts, debts]
    );

    const targetDate = selectedDate || selectedMonth || new Date();
    const monthKey = formatLocalDateString(targetDate).slice(0, 7);
    const currentMonthKey = getTodayLocalDateString().slice(0, 7);
    const filteredBudgets = useMemo(() => dashboardBudgets(budgets, filteredTransactions, monthKey, currentMonthKey), [budgets, filteredTransactions, monthKey, currentMonthKey]);
    // Calendar Specific Data (Always Full Month Context)
    const calendarTransactions = useMemo(() => {
        const targetDate = selectedDate || selectedMonth || new Date();
        const month = targetDate.getMonth();
        const year = targetDate.getFullYear();
        return transactions.filter(t => {
            const [y, m] = t.date.split('-').map(Number);
            return (m - 1) === month && y === year;
        });
    }, [transactions, selectedDate, selectedMonth]);

    const calendarBudgets = useMemo(() => dashboardBudgets(budgets, calendarTransactions, monthKey, currentMonthKey), [budgets, calendarTransactions, monthKey, currentMonthKey]);

    const { eventsByDay, monthlyStats } = useCalendarEvents({
        transactions,
        subscriptions,
        debts,
        budgets: calendarBudgets, // Use calendarBudgets which has 'spent' calculated
        currentDate: targetDate,
        // BL-O185: every plan record, not active ones only. A finished plan's
        // installments stay in their month; the hook leaves refunded plans out.
        bnplPlans: bnplPlansIncludingHistory
    });

    const budgetsOnTrack = useMemo(() => filteredBudgets.filter(b => b.spent <= b.limit).length, [filteredBudgets]);

    // Merge accounts with credit cards derived from Debt Manager
    const mergedAccounts = useMemo(() => {
        // Get non-credit/loan accounts from Accounts store
        const nonCreditAccounts = accounts.filter(a => a.type !== 'credit_card' && a.type !== 'loan' && a.type !== 'bnpl');

        // Derive credit card accounts from Debts (Debt Manager is source of truth for credit cards)
        // Derive all liability accounts from Debts (Debt Manager is source of truth)
        const creditFromDebts = debts
            .map(d => {
                let icon = 'payments';
                let color = 'text-orange-500';
                let secondaryInfo = '';
                let progress = 0;

                if (d.type === 'credit_card') {
                    icon = 'credit_card';
                    color = 'text-purple-500';
                    secondaryInfo = `${d.rate}% APR`;
                    if (d.creditLimit && d.creditLimit > 0) {
                        progress = (d.balance / d.creditLimit) * 100;
                    }
                } else if (d.type === 'bnpl') {
                    icon = 'shopping_bag';
                    color = 'text-pink-500';
                    // BL-O124: counted `d.bnplPlans` — the legacy embedded array,
                    // empty for every provider on the subcollection — so this
                    // read "0 Active Plans" however many the provider had.
                    // `allBNPLPlans` is the collection-group subscription and is
                    // already filtered to status == 'active'.
                    const activePlans = allBNPLPlans.filter(p => p.debtId === d.id).length;
                    secondaryInfo = `${activePlans} Active Plan${activePlans === 1 ? '' : 's'}`;
                } else if (d.type === 'mortgage') {
                    icon = 'home';
                    color = 'text-blue-500';
                    secondaryInfo = d.rate ? `${d.rate}% Rate` : '';
                } else {
                    secondaryInfo = d.rate ? `${d.rate}% APR` : '';
                }

                return {
                    id: `debt-${d.id}`,
                    name: d.name,
                    type: d.type || 'loan',
                    balance: -d.balance, // Show as negative (liability)
                    apr: d.rate,
                    icon,
                    color,
                    limit: d.creditLimit,
                    secondaryInfo,
                    progress
                };
            });

        return [...nonCreditAccounts, ...creditFromDebts];
    }, [accounts, debts]);

    const displayedAccounts = useMemo(() => {
        if (accountFilter === 'all') return mergedAccounts;
        return mergedAccounts.filter(acc => {
            if (accountFilter === 'cash') return ['checking', 'savings', 'investment'].includes(acc.type);
            if (accountFilter === 'credit') return ['credit_card', 'bnpl'].includes(acc.type);
            if (accountFilter === 'loans') return ['loan', 'mortgage'].includes(acc.type);
            return true;
        });
    }, [mergedAccounts, accountFilter]);

    // Group accounts for visual separation
    const groupedAccounts = useMemo(() => {
        const groups = {
            'Cash & Investments': [] as any[],
            'Credit Cards': [] as any[],
            'BNPL Plans': [] as any[],
            'Loans & Mortgages': [] as any[]
        };
        displayedAccounts.forEach(acc => {
            if (['checking', 'savings', 'investment'].includes(acc.type)) groups['Cash & Investments'].push(acc);
            else if (acc.type === 'credit_card') groups['Credit Cards'].push(acc);
            else if (acc.type === 'bnpl') groups['BNPL Plans'].push(acc);
            else groups['Loans & Mortgages'].push(acc);
        });
        return groups;
    }, [displayedAccounts]);

    // Show loading skeleton while data loads
    if (loading) {
        return (
            <>
                <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                    <div className="flex-1">
                        <div className="h-7 w-48 bg-[var(--color-surface-border)] rounded animate-pulse"></div>
                        <div className="h-4 w-64 bg-[var(--color-surface-border)] rounded animate-pulse mt-2"></div>
                    </div>
                </header>
                <main className="flex-1 overflow-y-auto p-4 md:p-8 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                    <div className="max-w-[1600px] mx-auto w-full flex flex-col gap-6">
                        {/* Loading skeleton cards */}
                        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                            <div className="xl:col-span-3 h-48 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl animate-pulse"></div>
                            <div className="xl:col-span-9 h-48 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl animate-pulse"></div>
                        </div>
                        <div className="h-64 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl animate-pulse"></div>
                    </div>
                </main>
            </>
        );
    }

    return (
        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                <div className="flex-1">
                    <h2 className="text-2xl font-bold text-[var(--color-text-main)]">Welcome back, {userName}</h2>
                    <p className="text-sm text-[var(--color-text-muted)] mb-3">Here's your financial overview</p>

                    {/* Month Navigation Control */}
                    <div className="flex items-center gap-3">
                        <div className="flex items-center bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg p-1 shadow-sm">
                            <button
                                onClick={() => {
                                    const newDate = shiftDashboardMonth(targetDate, -1);
                                    handleMonthChange(newDate);
                                }}
                                className="p-1 hover:bg-[var(--color-surface-border)] rounded-md transition-colors group"
                            >
                                <ChevronLeft size={18} className="text-[var(--color-text-muted)] group-hover:text-primary transition-colors" />
                            </button>
                            <span className="px-3 text-sm font-bold text-[var(--color-text-main)] min-w-[120px] text-center">
                                {(selectedDate || selectedMonth || new Date()).toLocaleString('default', { month: 'long', year: 'numeric' })}
                            </span>
                            <button
                                onClick={() => {
                                    const newDate = shiftDashboardMonth(targetDate, 1);
                                    handleMonthChange(newDate);
                                }}
                                className="p-1 hover:bg-[var(--color-surface-border)] rounded-md transition-colors group"
                            >
                                <ChevronRight size={18} className="text-[var(--color-text-muted)] group-hover:text-primary transition-colors" />
                            </button>
                        </div>

                        {selectedDate && (
                            <div className="flex items-center gap-2 px-3 py-1.5 bg-primary/10 text-primary rounded-lg border border-primary/20 animate-in fade-in slide-in-from-left-2">
                                <span className="text-xs font-bold">
                                    Displaying: {selectedDate.toLocaleDateString(undefined, { day: 'numeric' })}
                                </span>
                                <button
                                    aria-label="Clear selected day" onClick={() => setSelectedDate(null)}
                                    className="hover:bg-primary/20 rounded-full p-0.5"
                                >
                                    <span className="material-symbols-outlined text-[14px]">close</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>
                <div className="flex items-center gap-4 mt-4 md:mt-0">
                    <button
                        onClick={() => setIsAccountsModalOpen(true)}
                        className="px-4 py-2 bg-white dark:bg-white/10 hover:bg-gray-50 dark:hover:bg-white/20 text-gray-700 dark:text-white border border-gray-200 dark:border-white/10 rounded-lg text-xs font-bold transition-colors flex items-center gap-2"
                    >
                        <Wallet size={16} /> Manage Accounts
                    </button>
                    <Link to="/goals" className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-2">
                        <span className="material-symbols-outlined text-[16px]">add</span> New Goal
                    </Link>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-8 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                <div className="max-w-[1600px] mx-auto w-full flex flex-col gap-6">

                    {/* AI Insights Feed */}
                    <InsightsFeed />

                    {/* Row 1: Financial Health Score + Quick Stats */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                        {/* Financial Health Score */}
                        <div className="xl:col-span-3">
                            <FinancialHealthScore
                                monthlyIncome={totalIncome}
                                monthlyExpenses={totalExpenses}
                                totalDebt={totalLiabilities}
                                budgetsOnTrack={budgetsOnTrack}
                                totalBudgets={filteredBudgets.length}
                                netWorthChange={null} // Net Worth history not tracked yet
                            />
                        </div>

                        {/* Quick Stats Grid */}
                        <div className="xl:col-span-9">
                            <QuickStatsGrid
                                monthlyIncome={totalIncome}
                                monthlyExpenses={totalExpenses}
                                netSavings={netSavings}
                                totalDebt={totalLiabilities}
                                incomeChange={selectedDate ? null : trends.income}
                                expensesChange={selectedDate ? null : trends.expenses}
                                savingsChange={selectedDate ? null : trends.savings}
                                debtChange={null}
                            />
                            <div aria-label="Debt payments" className="mt-3 px-5 py-3 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                                <p className="flex justify-between gap-3 text-sm"><span>Debt payments</span><strong>{formatCurrency(debtPayments)}</strong></p>
                                <p className="text-xs text-[var(--color-text-muted)]">Credit card principal in this period; interest is included in Expenses.</p>
                            </div>
                        </div>
                    </div>

                    {/* Row 2: Cash Flow Trend Chart (Full Width) */}
                    <div className="w-full">
                        <CashFlowChart transactions={cashFlowTransactions} anchorDate={targetDate} />
                    </div>

                    {/* Row 3: Spending Breakdown + Net Worth Chart */}
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                        <SpendingBreakdown transactions={breakdownTransactions} />
                        <NetWorthChart accounts={accounts} debts={debts} />
                    </div>

                    {/* Row 4: Budget Comparison + Calendar */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                        {/* Budget vs Actual Chart */}
                        <div className="xl:col-span-3">
                            <BudgetComparison budgets={filteredBudgets} periodLabel={targetDate.toLocaleString('en-US', { month: 'long', year: 'numeric' })} />
                        </div>
                        <div className="xl:col-span-9">
                            <CompactCalendar
                                eventsByDay={eventsByDay}
                                currentDate={targetDate}
                                selectedDate={selectedDate}
                                onDateSelect={handleDateSelect}
                                onMonthChange={handleMonthChange}
                            />
                        </div>
                    </div>

                    {/* Row 5: Remaining Widgets (4 columns) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">

                        {/* Safe-to-Spend Widget (New Core Feature) */}
                        <SafeToSpendWidget />

                        {/* Monthly Obligations Tracker */}
                        <MonthlyObligationsCard
                            stats={monthlyStats}
                            currentDate={targetDate}
                        />

                        {/* Deferred Funds (Replaces Goals) */}
                        <DeferredFundsWidget />

                        {/* Upcoming Bills (Subs + Debts) */}
                        <div className="p-6 rounded-2xl bg-gradient-to-br from-purple-500/10 to-pink-500/10 border border-purple-500/20">
                            <div className="flex justify-between items-center mb-4">
                                <h3 className="font-bold text-base text-[var(--color-text-main)]">Upcoming Bills</h3>
                                <Link to="/subscriptions" className="material-symbols-outlined text-purple-500 hover:text-purple-600 cursor-pointer">arrow_forward</Link>
                            </div>
                            <p className="text-xs text-[var(--color-text-muted)] mb-3">Next 30 days and overdue</p>
                            <div className="space-y-3">
                                {/* Cancelled subscriptions are not upcoming bills. `endDate` used
                                    to be respected only by the auto-log, so a service you had
                                    cancelled kept appearing here as money due. */}
                                {[...upcomingSubscriptionBills(subscriptions, transactions, new Date()),
                                    ...upcomingDebtBills(debts, transactions, bnplPlansIncludingHistory, new Date())]
                                    .filter(item => item.daysUntil <= 30)
                                    .sort((a, b) => a.daysUntil - b.daysUntil)
                                    .map(item => {
                                        let renewalText = '';
                                        if (item.daysUntil === 0) renewalText = 'Today';
                                        else if (item.daysUntil === 1) renewalText = 'Tomorrow';
                                        else if (item.daysUntil < 0) renewalText = 'Overdue';
                                        else renewalText = `In ${item.daysUntil} days`;

                                        const isSub = item.type === 'sub';
                                        const subItem = item as any;

                                        return (
                                            <div key={`${item.type}-${item.id}`} className="group flex items-center gap-3 p-2 rounded-xl hover:bg-[var(--color-surface-border)]/20 -mx-2 transition-colors">
                                                <div className="size-10 rounded-full flex items-center justify-center shrink-0" style={{ backgroundColor: isSub ? subItem.logoBg : 'rgba(168, 85, 247, 0.1)' }}>
                                                    {isSub ? (
                                                        <span className="font-bold text-sm" style={{ color: subItem.logoColor }}>{subItem.logoText}</span>
                                                    ) : (
                                                        <span className="material-symbols-outlined text-purple-500 text-[20px]">credit_card</span>
                                                    )}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-xs font-bold text-[var(--color-text-main)] truncate">{item.name}</p>
                                                    <p className="text-[10px] text-[var(--color-text-muted)] flex items-center gap-1">
                                                        {renewalText}
                                                        {!isSub && <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-[var(--color-surface-border)] text-[var(--color-text-muted)]">Debt</span>}
                                                    </p>
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <p className="text-xs font-bold text-[var(--color-text-main)]">${isSub ? subItem.cost : (item as any).minPayment}</p>
                                                </div>
                                            </div>
                                        );
                                    })}
                            </div>
                        </div>

                    </div>
                </div>
            </main>

            {/* Manage Accounts Modal */}
            {isAccountsModalOpen && (
                <ManageAccountsModal isOpen={isAccountsModalOpen} onClose={() => setIsAccountsModalOpen(false)} />
            )}
        </>
    );
};

export default DashboardScreen;
