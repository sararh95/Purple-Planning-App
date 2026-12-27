import React, { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { getCurrentMonthId, formatCurrency } from '../utils';
import { getTodayLocalDateString, parseLocalDate, monthKeyOf } from '../utils/dateUtils';
import { shiftMonth } from '../utils/monthShift';
import { isDebtPayment, paymentStatusFor } from '../utils/paymentStatus';
import { dashboardBudgets } from '../utils/dashboardData';
import { spendingTotals } from '../utils/spendingTotals';
import { useFinance } from '../context/FinanceContext';
import { EmptyState } from '../components/ui/EmptyState';
import { useFilteredTransactions } from '../hooks/useFilteredTransactions';
import DebtCard from '../components/DebtCard';
import BNPLProviderCard from '../components/BNPLProviderCard';

import AddExpenseModal from '../components/AddExpenseModal';


import { Transaction, Debt } from '../types';
import {
    sortDebtsByStrategy,
    calculateTotalDebt,
    extraPaymentInsight,
    findHighestAPRDebt
} from '../utils/debtCalculations';
import { formatDateForDisplay } from '../utils/dateUtils';
import { Search, Filter, Download, Sparkles, ChevronDown, Calendar, Edit2, MoreVertical, Trash2, Lock, Wand2 } from 'lucide-react';
import toast from 'react-hot-toast';
import AICategorizationModal from '../components/AICategorizationModal';
import { CategorySuggestion } from '../services/ai/cloudAIService';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';

// BL-O150: the Smart Insight said "card" for every debt. A BNPL provider, an
// "other" debt, or one with no type is just a debt.
const INSIGHT_NOUN: Partial<Record<NonNullable<Debt['type']>, string>> = {
    credit_card: 'card', loan: 'loan', student_loan: 'student loan', mortgage: 'mortgage'
};

const ExpensesScreen: React.FC = () => {
    const { transactions, budgets, debts, spendingDebts, debtStrategy, setDebtStrategy, addExpense, updateTransaction, deleteTransaction, projectedSafeToSpend, deleteDebt, updateDebt, isMonthLocked } = useFinance();
    const [timeRange, setTimeRange] = useState('Monthly');
    const [selectedMonth, setSelectedMonth] = useState(new Date());
    const [showMonthPicker, setShowMonthPicker] = useState(false);
    const [customStartDate, setCustomStartDate] = useState('');
    const [customEndDate, setCustomEndDate] = useState('');
    const [showAddExpenseModal, setShowAddExpenseModal] = useState(false);
    const [expandedSections, setExpandedSections] = useState({
        credit: true,
        bnpl: true,
        loans: true

    });
    const [openTransactionMenuId, setOpenTransactionMenuId] = useState<string | null>(null);

    const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
    const [addExpenseInitialData, setAddExpenseInitialData] = useState<Partial<Transaction> | undefined>(undefined);

    // Debt Management State
    const [isAIModalOpen, setIsAIModalOpen] = useState(false);

    // BNPL scope on this page is paying an installment. Add/Edit/Delete of plans
    // lives on the Debt Manager (BNPLProviderCard's `showPayButton` prop is the
    // switch). BL-O119: `deleteBNPLPlan` was destructured here for a "cleaning up"
    // flow that was never built; the context still exports it for the Debt Manager.

    const [searchTerm, setSearchTerm] = useState('');
    const [transactionLimit, setTransactionLimit] = useState(10);

    // The selected period drives the summaries and categorization candidates.
    const { transactions: expenseTransactions } = useFilteredTransactions(transactions, {
        timeRange,
        selectedMonth,
        customStartDate,
        customEndDate,
        type: 'expense'
    });

    const matchingTransactions = useMemo(() => {
        if (!searchTerm) return expenseTransactions;
        const term = searchTerm.toLowerCase();
        return expenseTransactions.filter(t =>
            t.description.toLowerCase().includes(term) || t.category.toLowerCase().includes(term)
        );
    }, [expenseTransactions, searchTerm]);

    const { spending: totalExpenses, debtPayments } = useMemo(() => spendingTotals(expenseTransactions, spendingDebts), [expenseTransactions, spendingDebts]);

    // Calculate Trend
    const expenseTrend = useMemo(() => {
        const now = new Date();
        // Calculate previous period stats for comparison
        let prevExpenses = 0;

        if (timeRange === 'Monthly') {
            const prevMonthDate = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() - 1, 1);
            prevExpenses = spendingTotals(transactions.filter(t => {
                if (t.type !== 'expense') return false;
                const d = parseLocalDate(t.date);
                return d.getMonth() === prevMonthDate.getMonth() && d.getFullYear() === prevMonthDate.getFullYear();
            }), spendingDebts).spending;
        } else if (timeRange === 'Daily') {
            const yesterday = new Date(now);
            yesterday.setDate(now.getDate() - 1);
            prevExpenses = spendingTotals(transactions.filter(t => {
                if (t.type !== 'expense') return false;
                const d = parseLocalDate(t.date);
                return d.toDateString() === yesterday.toDateString();
            }), spendingDebts).spending;
        }
        // Simplified for other ranges or just show 0 if calculation is complex/not needed

        if (prevExpenses === 0) {
            // If current has value but prev is 0, we can't calculate a meaningful percentage
            // Return null to indicate no comparison data is available
            return totalExpenses > 0 ? null : 0;
        }
        return ((totalExpenses - prevExpenses) / prevExpenses) * 100;
    }, [totalExpenses, timeRange, transactions, selectedMonth, spendingDebts]);

    const uncategorizedTransactions = useMemo(() =>
        expenseTransactions.filter(t => t.category === 'Uncategorized'),
        [expenseTransactions]);

    // Spending Breakdown by Category
    const spendingByCategory = useMemo(() => {
        const map = new Map<string, number>();
        expenseTransactions.forEach(t => {
            const amount = spendingTotals([t], spendingDebts).spending;
            if (amount !== 0) map.set(t.category, (map.get(t.category) || 0) + amount);
        });
        return Array.from(map.entries()).map(([name, amount]) => ({
            name,
            amount,
            percent: totalExpenses > 0 ? (amount / totalExpenses) * 100 : 0
        })).sort((a, b) => b.amount - a.amount);
    }, [expenseTransactions, totalExpenses, spendingDebts]);

    // Debt Calculations
    const totalDebt = calculateTotalDebt(debts);
    // The High APR badge on the Debt total reads every debt, as before.
    const highestAPRDebt = findHighestAPRDebt(debts);
    // BL-O150: the insight names only a debt that owes money. A paid-off card
    // at a high APR read "$0.00/day ... save you $0.00". If none owes, no card.
    const insightDebt = findHighestAPRDebt(debts.filter(debt => debt.balance > 0));
    // BL-O147: the insight names one debt, so its figures are for that debt only.
    const insight = insightDebt ? extraPaymentInsight(insightDebt) : null;
    const insightNoun = (insightDebt?.type && INSIGHT_NOUN[insightDebt.type]) || 'debt';
    const sortedDebts = sortDebtsByStrategy(debts, debtStrategy ?? 'avalanche');

    // Budget Calculations
    const monthlyBudgets = useMemo(() => dashboardBudgets(budgets, transactions, monthKeyOf(selectedMonth), getCurrentMonthId()), [budgets, transactions, selectedMonth]);
    const totalBudgetLimit = monthlyBudgets.reduce((sum, budget) => sum + budget.limit, 0);
    const budgetSpent = monthlyBudgets.reduce((sum, budget) => sum + budget.spent, 0);
    const budgetRemaining = totalBudgetLimit - budgetSpent;
    const budgetProgress = totalBudgetLimit > 0 ? (budgetSpent / totalBudgetLimit) * 100 : 0;

    // Click outside handler for menus
    React.useEffect(() => {
        const handleClickOutside = () => setOpenTransactionMenuId(null);
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    const handleAddExpense = async (expense: { amount: number; category: string; date: string; description: string; isRecurring?: boolean; linkedDebtId?: string; linkedSubscriptionDate?: string; sourceAccountId?: string }) => {
        const result = await addExpense(expense);
        // Only close on success. Closing regardless discarded whatever the user
        // had typed on a refused write, with no way back to it.
        if (result.ok) setShowAddExpenseModal(false);
        return result;
    };

    const handleUpdateExpense = async (id: string, updates: Partial<Transaction>) => {
        const result = await updateTransaction(id, updates);
        // Same rule as handleAddExpense: on a refused write leave the modal open
        // with the user's edits intact, and do not claim it was saved.
        if (!result.ok) return result;
        setEditingTransaction(null);
        setShowAddExpenseModal(false);
        toast.success('Transaction updated successfully');
        return result;
    };

    const openEditModal = (transaction: Transaction) => {
        setEditingTransaction(transaction);
        setShowAddExpenseModal(true);
    };

    const handleCloseModal = () => {
        setShowAddExpenseModal(false);
        setEditingTransaction(null);
        setAddExpenseInitialData(undefined);
    };

    const handlePayDebt = (debt: Debt) => {
        setAddExpenseInitialData({
            amount: paymentStatusFor(debt, transactions, getTodayLocalDateString().slice(0, 7)).remaining,
            category: 'Debt Repayment', // Category might need adjustment
            description: `Payment to ${debt.name} `,
            date: getTodayLocalDateString(),
            type: 'expense',
            linkedDebtId: debt.id
        });
        setShowAddExpenseModal(true);
    };

    // Get merchant icon color based on category
    const getCategoryColor = (category: string) => {
        const colors: Record<string, string> = {
            'Food & Dining': 'bg-purple-500/20 text-purple-500',
            'Groceries': 'bg-emerald-500/20 text-emerald-500',
            'Transportation': 'bg-orange-500/20 text-orange-500',
            'Shopping': 'bg-pink-500/20 text-pink-500',
            'Entertainment': 'bg-blue-500/20 text-blue-500',
            'Housing': 'bg-indigo-500/20 text-indigo-500',
            'Utilities': 'bg-yellow-500/20 text-yellow-500',
        };
        return colors[category] || 'bg-slate-500/20 text-slate-500';
    };

    const handleApplyAutoCategorization = async (suggestions: CategorySuggestion[]) => {
        const results = await Promise.all(suggestions.map(s =>
            updateTransaction(s.transactionId, { category: s.suggestedCategory })
        ));
        const saved = results.filter(result => result.ok).length;
        const refused = results.length - saved;
        const savedTransactions = `${saved} ${saved === 1 ? 'transaction' : 'transactions'}`;

        if (refused === 0) {
            toast.success(`Categorized ${savedTransactions}!`);
        } else {
            const refusedTransactions = `${refused} ${refused === 1 ? 'transaction' : 'transactions'}`;
            if (saved === 0) {
                const categories = refused === 1 ? 'the category' : 'categories';
                toast.error(`No transactions were categorized. Couldn't save ${categories} for ${refusedTransactions}.`);
            } else {
                toast.error(`Categorized ${savedTransactions}. ${refusedTransactions} couldn't be saved.`);
            }
        }
        setIsAIModalOpen(false);
    };

    // Read on every render: a page left open overnight must not keep yesterday.
    const defaultModalDate = (() => {
        const today = getTodayLocalDateString();
        if (monthKeyOf(selectedMonth) >= today.slice(0, 7)) {
            return today;
        }
        // Default to the 1st of the selected month if navigating history
        const year = selectedMonth.getFullYear();
        const month = String(selectedMonth.getMonth() + 1).padStart(2, '0');
        return `${year}-${month}-01`;
    })();

    return (
        <>
            {/* Sticky Header */}
            <header className="sticky top-0 z-20 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border-b border-[var(--color-surface-border)]">
                {/* Title Row */}
                <div className="flex flex-col md:flex-row md:items-center justify-between px-6 lg:px-8 py-4">
                    <div>
                        <h1 className="text-2xl lg:text-3xl font-black text-[var(--color-text-main)] tracking-tight mb-1">Expenses & Debt Management</h1>
                        <p className="text-sm text-[var(--color-text-muted)] font-medium hidden sm:block">Track monthly outflows and manage recurring obligations</p>
                    </div>
                    <div className="flex items-center gap-3 mt-3 md:mt-0">
                        <button className="size-10 rounded-lg border border-[var(--color-surface-border)] flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/50 transition-colors">
                            <span className="material-symbols-outlined text-[20px]">notifications</span>
                        </button>

                        {uncategorizedTransactions.length > 0 && (
                            <button
                                onClick={() => setIsAIModalOpen(true)}
                                className="px-4 lg:px-6 py-2.5 lg:py-3 bg-purple-600/10 text-purple-600 hover:bg-purple-600/20 border border-purple-200 dark:border-purple-800 rounded-xl font-bold text-sm transition-all flex items-center gap-2 animate-in fade-in zoom-in"
                            >
                                <Wand2 size={18} />
                                <span className="hidden sm:inline">Auto-Categorize ({uncategorizedTransactions.length})</span>
                            </button>
                        )}

                        <button
                            onClick={() => setShowAddExpenseModal(true)}
                            className="px-4 lg:px-6 py-2.5 lg:py-3 bg-primary hover:bg-primary-dark text-white rounded-xl font-bold text-sm shadow-lg shadow-primary/25 transition-all flex items-center gap-2"
                        >
                            <span className="material-symbols-outlined text-[18px]">add</span>
                            <span className="hidden sm:inline">Add Expense</span>
                        </button>
                    </div>
                </div>

                {/* Time Range Controls - Sticky */}
                <div className="px-6 lg:px-8 py-3 bg-[var(--color-background-surface)]/50 backdrop-blur-sm border-t border-[var(--color-surface-border)]/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div className="flex bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg p-1">
                            {['Daily', 'Weekly', 'Monthly', 'Custom'].map((range) => (
                                <button
                                    key={range}
                                    onClick={() => {
                                        setTimeRange(range);
                                        if (range !== 'Custom') {
                                            setCustomStartDate('');
                                            setCustomEndDate('');
                                        }
                                        if (range !== 'Monthly') {
                                            setShowMonthPicker(false);
                                        }
                                    }}
                                    className={`px-3 lg:px-4 py-1.5 lg:py-2 text-[10px] lg:text-xs font-bold rounded-md transition-all ${timeRange === range
                                        ? 'bg-primary text-white shadow-lg'
                                        : 'text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/50'
                                        } `}
                                >
                                    {range}
                                </button>
                            ))}
                        </div>
                        <div className="text-xs font-bold text-[var(--color-text-muted)] flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px]">calendar_today</span>
                            <span className={timeRange === 'Custom' && !(customStartDate && customEndDate) ? '' : 'hidden sm:inline'}>
                                {timeRange === 'Monthly' ? selectedMonth.toLocaleString('default', { month: 'short', year: 'numeric' }) :
                                    timeRange === 'Custom' ? (customStartDate && customEndDate ? `${customStartDate} - ${customEndDate} ` : `${selectedMonth.toLocaleString('en-US', { month: 'short', year: 'numeric' })} · pick 2 dates`) :
                                        timeRange === 'Weekly' ? 'This Week' : 'Today'}
                            </span>
                        </div>
                    </div>

                    {/* Month Picker for Monthly View */}
                    {timeRange === 'Monthly' && (
                        <div className="flex items-center gap-1">
                            <button
                                onClick={() => setSelectedMonth(shiftMonth(selectedMonth, -1))}
                                className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                            >
                                <ChevronDown size={14} className="text-[var(--color-text-muted)] rotate-90" />
                            </button>
                            <button
                                onClick={() => setShowMonthPicker(!showMonthPicker)}
                                className="px-3 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-primary hover:bg-[var(--color-surface-border)]/50 transition-colors flex items-center gap-2"
                            >
                                <Calendar size={12} />
                                {selectedMonth.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                            </button>
                            <button
                                onClick={() => setSelectedMonth(shiftMonth(selectedMonth, 1))}
                                className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                            >
                                <ChevronDown size={14} className="text-[var(--color-text-muted)] -rotate-90" />
                            </button>
                        </div>
                    )}

                    {/* Custom Date Range Inputs */}
                    {timeRange === 'Custom' && (
                        <div className="flex items-center gap-2 flex-wrap">
                            <input
                                type="date"
                                aria-label="Start date"
                                value={customStartDate}
                                onChange={(e) => setCustomStartDate(e.target.value)}
                                className="px-2 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-[var(--color-text-main)] [color-scheme:dark]"
                            />
                            <span className="text-[var(--color-text-muted)] text-xs">→</span>
                            <input
                                type="date"
                                aria-label="End date"
                                value={customEndDate}
                                onChange={(e) => setCustomEndDate(e.target.value)}
                                className="px-2 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-[var(--color-text-main)] [color-scheme:dark]"
                            />
                        </div>
                    )}
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-4 lg:p-8 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                <div className="max-w-[1600px] mx-auto space-y-6 lg:space-y-8">

                    {/* Premium Stat Widgets */}
                    <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 lg:gap-6">

                        {/* Safe-to-Spend */}
                        <div className="p-4 lg:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative group ring-2 ring-emerald-500/20">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-[10px] lg:text-xs font-bold tracking-widest text-[var(--color-text-muted)] uppercase flex items-center gap-1">
                                    Safe to Spend
                                    <span className="material-symbols-outlined text-[12px] lg:text-[14px] text-emerald-500">verified</span>
                                </p>
                                <span className="material-symbols-outlined text-[var(--color-text-muted)] text-[20px] lg:text-[24px] group-hover:text-emerald-500 transition-colors hidden lg:block">account_balance_wallet</span>
                            </div>
                            <h3 className={`text-base lg:text-xl 2xl:text-2xl font-bold whitespace-nowrap ${projectedSafeToSpend >= 0 ? 'text-emerald-500' : 'text-red-500'} `}>
                                {formatCurrency(projectedSafeToSpend)}
                            </h3>
                            <p className="text-[9px] lg:text-[10px] text-[var(--color-text-muted)] mt-1 truncate">
                                {projectedSafeToSpend >= 0 ? 'Available after bills' : 'Over budget'}
                            </p>
                        </div>

                        {/* Total Expenses */}
                        <div aria-label="Expense totals" className="p-4 lg:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative group">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-[10px] lg:text-xs font-bold tracking-widest text-[var(--color-text-muted)] uppercase">Expenses</p>
                                <span className="material-symbols-outlined text-[var(--color-text-muted)] group-hover:text-primary transition-colors hidden lg:block">account_balance_wallet</span>
                            </div>
                            <h3 className="text-base lg:text-xl 2xl:text-2xl font-bold text-[var(--color-text-main)] whitespace-nowrap">
                                ${totalExpenses.toLocaleString()}
                            </h3>
                            <p className="mt-2 text-sm text-[var(--color-text-muted)] flex justify-between gap-3">
                                <span>Debt payments</span><span className="font-bold">{formatCurrency(debtPayments)}</span>
                            </p>
                            <p className="text-xs text-[var(--color-text-muted)]">Credit card principal; interest is included in Expenses.</p>
                            {(timeRange === 'Monthly' || timeRange === 'Daily') ? (
                                <div className="mt-2 flex items-center gap-2">
                                    {expenseTrend !== null ? (
                                        <>
                                            <span className={`px-1.5 py-0.5 rounded text-[9px] lg:text-[10px] font-bold flex items-center gap-0.5 ${expenseTrend > 0 ? 'bg-red-500/10 text-red-500' : 'bg-emerald-500/10 text-emerald-500'} `}>
                                                <span className="material-symbols-outlined text-[10px] lg:text-[12px]">{expenseTrend > 0 ? 'trending_up' : 'trending_down'}</span>
                                                <span>{Math.abs(expenseTrend).toFixed(0)}%</span>
                                            </span>
                                            <span className="text-[9px] lg:text-[10px] text-[var(--color-text-muted)] truncate">
                                                {timeRange === 'Daily' ? 'vs yesterday' : 'vs last month'}
                                            </span>
                                        </>
                                    ) : (
                                        <span className="text-[9px] lg:text-[10px] text-[var(--color-text-muted)] truncate">
                                            No data for {timeRange === 'Daily' ? 'yesterday' : 'last month'}
                                        </span>
                                    )}
                                </div>
                            ) : (
                                <p className="text-[9px] lg:text-[10px] text-[var(--color-text-muted)] mt-2 truncate">
                                    Total for selected range
                                </p>
                            )}
                        </div>

                        {/* Total Debt Balance */}
                        <div className="p-4 lg:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative group">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-[10px] lg:text-xs font-bold tracking-widest text-[var(--color-text-muted)] uppercase">Debt</p>
                                {highestAPRDebt && highestAPRDebt.rate > 20 && (
                                    <span className="px-1.5 py-0.5 rounded bg-red-500/10 text-red-500 text-[9px] lg:text-[10px] font-bold flex items-center gap-0.5" title={`${highestAPRDebt.name}: ${highestAPRDebt.rate}% APR`}>
                                        <span className="material-symbols-outlined text-[10px]">warning</span>
                                        <span className="hidden sm:inline">High APR</span>
                                    </span>
                                )}
                            </div>
                            <h3 className="text-base lg:text-xl 2xl:text-2xl font-bold text-[var(--color-text-main)] whitespace-nowrap">
                                ${totalDebt.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </h3>
                        </div>

                        {/* Remaining Budget */}
                        <div className="p-4 lg:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative group">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-[10px] lg:text-xs font-bold tracking-widest text-[var(--color-text-muted)] uppercase">Monthly Budget Left</p>
                                <span className="text-[9px] lg:text-[10px] text-[var(--color-text-muted)] font-medium">
                                    {monthlyBudgets.length ? `of ${formatCurrency(totalBudgetLimit)}` : ''}
                                </span>
                            </div>
                            <h3 className={`text-base lg:text-xl 2xl:text-2xl font-bold ${monthlyBudgets.length ? 'whitespace-nowrap' : 'whitespace-normal'} ${budgetRemaining >= 0 ? 'text-[var(--color-text-main)]' : 'text-red-500'} `}>
                                {monthlyBudgets.length ? formatCurrency(budgetRemaining) : 'No budget set'}
                            </h3>
                            <div className="h-1.5 w-full bg-[var(--color-surface-border)] rounded-full overflow-hidden mt-3">
                                <div
                                    className={`h-full rounded-full transition-all duration-500 ${budgetRemaining >= 0 ? 'bg-gradient-to-r from-primary to-purple-400' : 'bg-gradient-to-r from-red-500 to-orange-500'} `}
                                    style={{ width: `${Math.min(100, budgetProgress)}% ` }}
                                ></div>
                            </div>
                        </div>
                    </div>

                    {/* Main Content Split */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">

                        {/* Left Col: Insights & Breakdown (40%) */}
                        <div className="xl:col-span-5 space-y-6">

                            {/* Smart Insight Card */}
                            {insightDebt && insight && (
                                <div className="p-6 rounded-2xl bg-white dark:bg-gradient-to-br dark:from-[#2a103c] dark:to-[#1a0b2e] border border-purple-100 dark:border-purple-500/20 relative overflow-hidden shadow-sm dark:shadow-none">
                                    <div className="flex items-center gap-2 mb-3">
                                        <Sparkles size={18} className="text-purple-600 dark:text-purple-400" />
                                        <h3 className="font-bold text-sm tracking-wide text-purple-900 dark:text-purple-200">SMART INSIGHT</h3>
                                    </div>
                                    <p className="text-xs leading-relaxed text-[var(--color-text-muted)] dark:text-gray-300 mb-4">
                                        Your debt interest on the <span className="text-red-600 dark:text-red-400 font-bold">{insightDebt.name}</span> {insightNoun} is accruing at ${insight.dailyInterest.toFixed(2)}/day. Paying an extra $100 now could save you ${insight.monthlySaving.toFixed(2)} in interest this month.
                                    </p>
                                    {/* BL-O150: this was a button with no handler. The payoff simulator is on the Debt Manager. */}
                                    <Link to="/debt" className="block w-full py-2.5 text-center bg-primary hover:bg-primary-dark text-white text-xs font-bold rounded-lg transition-colors shadow-lg shadow-primary/20">
                                        View Savings Opportunity
                                    </Link>
                                </div>
                            )}

                            {/* Spending Breakdown */}
                            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex-1 flex flex-col">
                                <div className="flex justify-between items-center mb-6">
                                    <h3 className="font-bold text-lg text-[var(--color-text-main)]">Spending Breakdown</h3>
                                    <button className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]">
                                        <span className="material-symbols-outlined text-lg">more_horiz</span>
                                    </button>
                                </div>

                                <div className="flex items-center justify-between gap-6">
                                    <div className="flex-shrink-0">
                                        <div className="relative size-48 flex items-center justify-center">
                                            <ResponsiveContainer width={180} height={180}>
                                                <PieChart>
                                                    <Pie
                                                        data={spendingByCategory.map(item => ({ ...item, value: item.amount }))}
                                                        cx="50%"
                                                        cy="50%"
                                                        innerRadius={55}
                                                        outerRadius={75}
                                                        paddingAngle={2}
                                                        dataKey="value"
                                                    >
                                                        {spendingByCategory.map((entry, index) => (
                                                            <Cell key={`cell-${index}`} fill={['#a855f7', '#ec4899', '#f97316', '#64748b'][index % 4] || '#cbd5e1'} />
                                                        ))}
                                                    </Pie>
                                                    <Tooltip
                                                        content={({ active, payload }) => {
                                                            if (active && payload && payload.length) {
                                                                const data = payload[0].payload;
                                                                return (
                                                                    <div className="bg-[var(--color-background-surface)]/95 backdrop-blur-md border border-[var(--color-surface-border)] rounded-xl shadow-2xl p-3">
                                                                        <p className="text-xs font-bold text-[var(--color-text-main)] mb-1">{data.name}</p>
                                                                        <p className="text-xs font-bold text-purple-500">${data.value.toLocaleString()}</p>
                                                                        <p className="text-[10px] text-[var(--color-text-muted)]">{data.percent.toFixed(1)}% of total</p>
                                                                    </div>
                                                                );
                                                            }
                                                            return null;
                                                        }}
                                                    />
                                                </PieChart>
                                            </ResponsiveContainer>
                                            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                                                <span className="text-[10px] text-[var(--color-text-muted)] font-bold uppercase">Total</span>
                                                <span className="text-xl font-black text-[var(--color-text-main)]">${totalExpenses.toLocaleString()}</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Legend */}
                                    <div className="flex-1 space-y-3">
                                        {spendingByCategory.slice(0, 4).map((cat, idx) => (
                                            <div key={idx} className="flex items-center justify-between group">
                                                <div className="flex items-center gap-2 flex-1 min-w-0">
                                                    <div className={`size-3 rounded-full shrink-0 ${['bg-purple-500', 'bg-pink-500', 'bg-orange-500', 'bg-slate-500'][idx % 4] || 'bg-slate-300'} `}></div>
                                                    <p className="text-xs font-medium text-[var(--color-text-main)] truncate group-hover:text-primary transition-colors">{cat.name}</p>
                                                </div>
                                                <div className="text-right">
                                                    <p className="text-xs font-bold text-[var(--color-text-main)]">${cat.amount.toLocaleString()}</p>
                                                    <p className="text-[10px] text-[var(--color-text-muted)]">{Math.round(cat.percent)}%</p>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>

                            <div className="flex items-center justify-between mb-4">
                                <h3 className="font-bold text-lg text-[var(--color-text-main)]">Your Liabilities</h3>
                                <div className="flex bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] p-1 rounded-lg">
                                    <button
                                        onClick={() => setDebtStrategy('snowball')}
                                        className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all flex items-center gap-1 ${debtStrategy === 'snowball'
                                            ? 'bg-primary text-white shadow-sm'
                                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                            } `}
                                        title="Pay smallest balances first"
                                    >
                                        🏔️ Snowball
                                    </button>
                                    <button
                                        onClick={() => setDebtStrategy('avalanche')}
                                        className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all flex items-center gap-1 ${debtStrategy === 'avalanche'
                                            ? 'bg-primary text-white shadow-sm'
                                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                            } `}
                                        title="Pay highest interest rates first"
                                    >
                                        ⛰️ Avalanche
                                    </button>
                                </div>
                            </div>

                            <div className="flex flex-col gap-6">
                                {/* Credit Cards Section */}
                                {sortedDebts.some(d => d.type === 'credit_card') && (
                                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                                        <div
                                            className="flex justify-between items-center cursor-pointer mb-4"
                                            onClick={() => setExpandedSections(prev => ({ ...prev, credit: !prev.credit }))}
                                        >
                                            <h3 className="font-bold text-lg text-[var(--color-text-main)] flex items-center gap-2">
                                                <span className="material-symbols-outlined text-purple-500">credit_card</span>
                                                Credit Cards
                                                <span className="text-xs font-normal text-[var(--color-text-muted)] ml-2">
                                                    ({sortedDebts.filter(d => d.type === 'credit_card').length})
                                                </span>
                                            </h3>
                                            <ChevronDown size={20} className={`text-[var(--color-text-muted)] transition-transform duration-200 ${expandedSections.credit ? 'rotate-180' : ''} `} />
                                        </div>

                                        {expandedSections.credit && (
                                            <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                                                {sortedDebts.filter(d => d.type === 'credit_card').map((debt, index) => (
                                                    <DebtCard
                                                        key={debt.id}
                                                        debt={debt}
                                                        order={index + 1}
                                                        strategy={debtStrategy ?? 'avalanche'}
                                                        onMakePayment={handlePayDebt}
                                                        /* Spec A5: the same rule the card COUNTS with, so the
                                                           payments it lists and the payments it totals are the
                                                           same set. This used to be `linkedDebtId === debt.id ||
                                                           category === debt.name` — written twice on this page
                                                           alone, and different again from the four in BL-O121. */
                                                        recentTransactions={transactions
                                                            .filter(t => isDebtPayment(debt, t))
                                                            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                                                        }
                                                        selectedMonth={selectedMonth}
                                                        onEditTransaction={openEditModal}
                                                        onDeleteTransaction={deleteTransaction}
                                                    />
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* BNPL Plans Section */}
                                {/*
                                  * BL-O123: this used to also require `d.bnplPlans.length > 0` — the
                                  * LEGACY embedded array. Every provider created since plans moved to
                                  * the `bnpl_plans` subcollection has `bnplPlans: []`, so the whole
                                  * section never rendered, and with it the only Pay button in the app
                                  * (`/#/debt` passes `showPayButton={false}`; this page takes the
                                  * default `true`). BNPL installments were unpayable.
                                  *
                                  * The count on the header two lines below never had the legacy
                                  * condition, which is what gave the bug away: it counted providers
                                  * the section then refused to show. `BNPLProviderCard` does its own
                                  * dual-read, so gating on the type alone is all this needs.
                                  */}
                                {sortedDebts.some(d => d.type === 'bnpl') && (
                                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                                        <div
                                            className="flex justify-between items-center cursor-pointer mb-4"
                                            onClick={() => setExpandedSections(prev => ({ ...prev, bnpl: !prev.bnpl }))}
                                        >
                                            <h3 className="font-bold text-lg text-[var(--color-text-main)] flex items-center gap-2">
                                                <span className="material-symbols-outlined text-pink-500">shopping_bag</span>
                                                BNPL Plans
                                                <span className="text-xs font-normal text-[var(--color-text-muted)] ml-2">
                                                    ({sortedDebts.filter(d => d.type === 'bnpl').length})
                                                </span>
                                            </h3>
                                            <ChevronDown size={20} className={`text-[var(--color-text-muted)] transition-transform duration-200 ${expandedSections.bnpl ? 'rotate-180' : ''} `} />
                                        </div>

                                        {expandedSections.bnpl && (
                                            <div className="space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
                                                {sortedDebts.filter(d => d.type === 'bnpl').map(debt => (
                                                    <BNPLProviderCard
                                                        key={debt.id}
                                                        debt={debt}
                                                    // Removed Add/Edit Plan capability as per user request (Moved to Debt Manager)
                                                    // Removed Add/Edit Plan capability as per user request (Moved to Debt Manager)
                                                    />
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Loans & Mortgages Section */}
                                {sortedDebts.some(d => d.type !== 'credit_card' && d.type !== 'bnpl') && (
                                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                                        <div
                                            className="flex justify-between items-center cursor-pointer mb-4"
                                            onClick={() => setExpandedSections(prev => ({ ...prev, loans: !prev.loans }))}
                                        >
                                            <h3 className="font-bold text-lg text-[var(--color-text-main)] flex items-center gap-2">
                                                <span className="material-symbols-outlined text-emerald-500">home</span>
                                                Loans & Mortgages
                                                <span className="text-xs font-normal text-[var(--color-text-muted)] ml-2">
                                                    ({sortedDebts.filter(d => d.type !== 'credit_card' && d.type !== 'bnpl').length})
                                                </span>
                                            </h3>
                                            <ChevronDown size={20} className={`text-[var(--color-text-muted)] transition-transform duration-200 ${expandedSections.loans ? 'rotate-180' : ''} `} />
                                        </div>

                                        {expandedSections.loans && (
                                            <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                                                {sortedDebts.filter(d => d.type !== 'credit_card' && d.type !== 'bnpl').map((debt, index) => (
                                                    <DebtCard
                                                        key={debt.id}
                                                        debt={debt}
                                                        order={index + 1}
                                                        strategy={debtStrategy ?? 'avalanche'}
                                                        onMakePayment={handlePayDebt}
                                                        /* Spec A5: the same rule the card COUNTS with, so the
                                                           payments it lists and the payments it totals are the
                                                           same set. This used to be `linkedDebtId === debt.id ||
                                                           category === debt.name` — written twice on this page
                                                           alone, and different again from the four in BL-O121. */
                                                        recentTransactions={transactions
                                                            .filter(t => isDebtPayment(debt, t))
                                                            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                                                        }
                                                        selectedMonth={selectedMonth}
                                                        onEditTransaction={openEditModal}
                                                        onDeleteTransaction={deleteTransaction}
                                                    />
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right Col: Recent Transactions (60%) */}
                        <div className="xl:col-span-7">
                            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                                    <h3 className="font-bold text-xl text-[var(--color-text-main)]">Recent Transactions</h3>
                                    <div className="flex gap-2">
                                        <div className="relative">
                                            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                                            <input
                                                type="text"
                                                value={searchTerm}
                                                onChange={(e) => setSearchTerm(e.target.value)}
                                                placeholder="Search transactions..."
                                                className="pl-9 pr-4 py-2 bg-[var(--color-background-light)] dark:bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-primary w-48"
                                            />
                                        </div>
                                        <button onClick={() => toast.success('Filter features coming soon!')} className="size-9 rounded-lg border border-[var(--color-surface-border)] flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/50 transition-colors">
                                            <Filter size={16} />
                                        </button>
                                        <button onClick={() => toast.success('Download feature coming soon!')} className="size-9 rounded-lg border border-[var(--color-surface-border)] flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/50 transition-colors">
                                            <Download size={16} />
                                        </button>
                                    </div>
                                </div>

                                {/* Transactions Table */}
                                <div className="w-full">
                                    <div className="grid grid-cols-12 gap-4 px-4 py-3 border-b border-[var(--color-surface-border)] text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">
                                        <div className="col-span-4">Merchant</div>
                                        <div className="col-span-3">Category</div>
                                        <div className="col-span-2">Date</div>
                                        <div className="col-span-2 text-right">Amount</div>
                                        <div className="col-span-1 text-center">Action</div>
                                    </div>

                                    <div className="divide-y divide-[var(--color-surface-border)] max-h-[600px] overflow-y-auto">
                                        {matchingTransactions.length === 0 && (
                                            searchTerm ? (
                                                <EmptyState
                                                    compact
                                                    icon="search_off"
                                                    title={`No expenses match “${searchTerm}”`}
                                                    description="Try a different word, or clear the search to see everything in this period."
                                                    action={{ label: 'Clear search', onClick: () => setSearchTerm('') }}
                                                />
                                            ) : (
                                                <EmptyState
                                                    compact
                                                    icon="receipt_long"
                                                    title="No expenses in this period"
                                                    description="Nothing has been logged for the selected date range. Add an expense, or widen the range to see older activity."
                                                    action={{ label: 'Add expense', onClick: () => setShowAddExpenseModal(true) }}
                                                />
                                            )
                                        )}
                                        {matchingTransactions.slice(0, transactionLimit).map((t) => (
                                            <div key={t.id} className="grid grid-cols-12 gap-4 px-4 py-4 items-center hover:bg-[var(--color-surface-border)]/10 transition-colors group cursor-pointer">
                                                <div className="col-span-4 flex items-center gap-3">
                                                    <div className={`size-10 rounded-lg ${getCategoryColor(t.category)} flex items-center justify-center shrink-0`}>
                                                        <span className="material-symbols-outlined text-[18px]">shopping_bag</span>
                                                    </div>
                                                    <span className="text-sm font-bold text-[var(--color-text-main)] truncate">{t.description}</span>
                                                </div>
                                                <div className="col-span-3">
                                                    <span className="inline-flex items-center px-2 py-1 rounded text-[10px] font-bold bg-[var(--color-surface-border)]/50 text-[var(--color-text-muted)]">
                                                        {t.category}
                                                    </span>
                                                </div>
                                                <div className="col-span-2 text-xs text-[var(--color-text-muted)]">
                                                    {formatDateForDisplay(t.date, { month: 'short', day: 'numeric', year: 'numeric' })}
                                                </div>
                                                <div className="col-span-2 text-right text-sm font-bold text-[var(--color-text-main)]">
                                                    -${t.amount.toLocaleString()}
                                                </div>
                                                <div className="col-span-1 flex justify-center">
                                                    <div className="relative">
                                                        <button
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setOpenTransactionMenuId(openTransactionMenuId === t.id ? null : t.id);
                                                            }}
                                                            className="p-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                                                        >
                                                            <MoreVertical size={16} />
                                                        </button>

                                                        {/* Dropdown Menu */}
                                                        {openTransactionMenuId === t.id && (
                                                            <div className="absolute right-0 top-full mt-1 w-32 py-1 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-lg z-20 overflow-hidden ring-1 ring-black/5">
                                                                <button
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        if (isMonthLocked(t.date)) {
                                                                            // BL-O18: a confirm here gated OPENING the edit form. Saying yes
                                                                            // opened a form whose save updateTransaction then refused, so the
                                                                            // dialog bought the user a dead end. The menu item already reads
                                                                            // "Edit (Closed)" with a lock icon; say the same thing the save
                                                                            // would have said, immediately, instead of asking permission.
                                                                            toast.error('Cannot edit transaction in a closed month.');
                                                                            setOpenTransactionMenuId(null);
                                                                            return;
                                                                        }
                                                                        openEditModal(t);
                                                                        setOpenTransactionMenuId(null);
                                                                    }}
                                                                    className="w-full px-3 py-2 text-left text-xs font-medium text-[var(--color-text-main)] hover:bg-[var(--color-surface-border)]/50 flex items-center gap-2"
                                                                >
                                                                    {isMonthLocked(t.date) ? <Lock size={12} className="text-amber-500" /> : <Edit2 size={12} />}
                                                                    {isMonthLocked(t.date) ? "Edit (Closed)" : "Edit"}
                                                                </button>
                                                                <button
                                                                    onClick={async (e) => {
                                                                        e.stopPropagation();
                                                                        // BL-O18: a second confirm used to ask about the closed month before the
                                                                        // generic one below. deleteTransaction refuses either way, so it was two
                                                                        // dialogs on the way to the same refusal.
                                                                        if (window.confirm('Are you sure you want to delete this transaction?')) {
                                                                            // BL-O18: the success toast fired unconditionally, so a closed-month
                                                                            // delete showed "Cannot delete…" and "Transaction deleted" together.
                                                                            if (await deleteTransaction(t.id)) {
                                                                                toast.success('Transaction deleted');
                                                                            }
                                                                        }
                                                                        setOpenTransactionMenuId(null);
                                                                    }}
                                                                    className="w-full px-3 py-2 text-left text-xs font-medium text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2"
                                                                >
                                                                    <Trash2 size={12} />
                                                                    Delete
                                                                </button>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    {matchingTransactions.length > transactionLimit && (
                                        <div className="p-4 text-center border-t border-[var(--color-surface-border)]">
                                            <button onClick={() => setTransactionLimit(prev => prev + 20)} className="text-xs font-bold text-primary hover:underline">View All Transactions</button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </main>

            {/* Add Expense Modal */}
            {showAddExpenseModal && (
                <AddExpenseModal
                    transaction={editingTransaction || undefined}
                    initialData={addExpenseInitialData || { date: defaultModalDate }}
                    onSave={handleAddExpense}
                    onUpdate={handleUpdateExpense}
                    allowedTabs={['general', 'debt', 'subscription']}
                    onCancel={handleCloseModal}
                />
            )}

            {/* BL-O12: an <AddDebtModal> was rendered here behind `isAddDebtModalOpen`,
                but nothing ever set that to true, so it could not be opened from this
                page. `editingDebt` existed only to feed it and was never set to a debt
                either. Removed rather than wired (Sara, 2026-08-19) — the dialog itself
                is untouched and still reachable from /#/debt, which is where debts are
                added. */}

            {/* BNPL Modals Removed from Expenses Screen */}

            <AICategorizationModal
                isOpen={isAIModalOpen}
                transactions={uncategorizedTransactions}
                onClose={() => setIsAIModalOpen(false)}
                onApply={handleApplyAutoCategorization}
            />
        </>
    );
};

export default ExpensesScreen;
