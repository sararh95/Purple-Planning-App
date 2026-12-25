import React, { useState, useMemo, useEffect } from 'react';
import toast from 'react-hot-toast';
import { getCurrentMonthId, formatCurrency } from '../utils';
import { getTodayLocalDateString } from '../utils/dateUtils';
import { useFinance } from '../context/FinanceContext';
import { EmptyState } from '../components/ui/EmptyState';
import { useDateRange, isWithinRange } from '../hooks/useFilteredTransactions';
import { IncomeSource, Transaction } from '../types';
import { formatDateForDisplay, parseLocalDate } from '../utils/dateUtils';
import { AddExpenseModal } from '../components/AddExpenseModal';
import AddIncomeSourceModal from '../components/AddIncomeSourceModal';
import AddInvoiceModal from '../components/AddInvoiceModal';
import Modal from '../components/modals/Modal';
import { summarizeIncome } from '../utils/incomeAttribution';
import {
    TrendingUp,
    Calendar,
    ChevronDown,
    Plus,
    MoreVertical,
    Sparkles,
    Edit2,
    Trash2,
    Trophy
} from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';

const IncomeScreen: React.FC = () => {
    const {
        incomeSources,
        transactions,
        addIncomeSource,
        updateIncomeSource,
        logIncome,
        addInvoice,
        payInvoice,
        deleteInvoice,
        updateTransaction,
        deleteTransaction,
        deleteIncomeSource,
        accounts
    } = useFinance();

    const [showLogModal, setShowLogModal] = useState(false);
    const [invoicePayment, setInvoicePayment] = useState<{ sourceId: string; invoiceId: string } | null>(null);
    const [depositAccount, setDepositAccount] = useState('');
    const [payingInvoice, setPayingInvoice] = useState(false);
    const [showAddModal, setShowAddModal] = useState(false);
    const [showInvoiceModal, setShowInvoiceModal] = useState(false);
    const [selectedSource, setSelectedSource] = useState<IncomeSource | null>(null);
    const [selectedInvoiceSource, setSelectedInvoiceSource] = useState<IncomeSource | null>(null);
    const [editingTransaction, setEditingTransaction] = useState<any | null>(null);
    const [editingSource, setEditingSource] = useState<IncomeSource | null>(null);
    const [timeRange, setTimeRange] = useState('Monthly');
    const [selectedMonth, setSelectedMonth] = useState(new Date());
    // BL-O25: `showMonthPicker` was declared here and never read or set. Income's
    // month navigation (the prev/next arrows) works and is untouched; only the
    // dropdown picker that Expenses has was started here and abandoned.
    const [customStartDate, setCustomStartDate] = useState('');
    const [customEndDate, setCustomEndDate] = useState('');
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [openLogMenuId, setOpenLogMenuId] = useState<string | null>(null);
    const [donutViewMode, setDonutViewMode] = useState<'expected' | 'received'>('expected');
    const [hoveredChartItem, setHoveredChartItem] = useState<{ name: string, value: number } | null>(null);

    // Income Log Filters
    const [logTimeFilter, setLogTimeFilter] = useState<'This Month' | 'Last Month' | 'All Time'>('This Month');
    const [logTypeFilter, setLogTypeFilter] = useState<string>('All Types');
    const [showLogTimeDropdown, setShowLogTimeDropdown] = useState(false);
    const [showLogTypeDropdown, setShowLogTypeDropdown] = useState(false);

    // Click outside handler to close dropdowns
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (!target.closest('[data-menu]')) {
                setOpenMenuId(null);
                setOpenLogMenuId(null);
                setShowLogTimeDropdown(false);
                setShowLogTypeDropdown(false);
            }
        };
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    // Filter for Income transactions (exclude transfers) with date range (Global Page Filter)
    const incomeTransactions = useMemo(() =>
        transactions.filter(t => t.type === 'income').sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
        [transactions]);

    // Filter for Transfer transactions (for display only)
    const transferTransactions = useMemo(() =>
        transactions.filter(t => t.type === 'transfer').sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
        [transactions]);

    // Calculate income sources with actual received based on Time Range
    // Shared with Expenses.tsx. The 'Custom' branch previously built its
    // boundaries with `new Date(customStartDate)` (UTC) and compared them
    // against parseLocalDate() values (local), dropping a day west of UTC.
    // The 'Weekly' branch also mutated `now` in place via new Date(now.setDate()).
    const dateRange = useDateRange({
        timeRange,
        selectedMonth,
        customStartDate,
        customEndDate
    });

    const { sources: incomeSourcesWithActual, totalReceived, otherIncome } = useMemo(() =>
        summarizeIncome(incomeSources, transactions.filter(t => isWithinRange(t.date, dateRange))),
        [incomeSources, transactions, dateRange]);
    const expectedSources = incomeSourcesWithActual.filter(s => s.type !== 'windfall' && s.type !== 'reimbursement');
    const totalExpected = expectedSources.reduce((sum, source) => sum + source.expectedMonthly, 0);
    const breakdown = donutViewMode === 'expected' ? expectedSources : [
        ...incomeSourcesWithActual,
        ...(otherIncome !== 0 ? [{ id: 'unattributed', name: 'Other income', receivedThisMonth: otherIncome, expectedMonthly: 0 }] : [])
    ];    const progress = totalExpected > 0 ? Math.round((totalReceived / totalExpected) * 100) : 0;
    const surplus = totalReceived - totalExpected;

    // Smart Insights Calculation
    const smartInsight = useMemo(() => {
        // Simple Logic: Compare total received vs expected
        // Advanced: Compare vs 3-month average (requiring historical data queries which we can approximate)
        const variance = totalReceived - totalExpected;
        const percentDiff = totalExpected > 0 ? Math.round((variance / totalExpected) * 100) : 0;

        // BL-O95: all three branches used to build an HTML STRING containing
        // literal `< span class="…" >` markup, which was then injected with
        // dangerouslySetInnerHTML. The stray spaces meant the browser never
        // parsed it as a tag, so users read the raw markup on screen.
        //
        // Returned as parts and rendered as real JSX instead. That fixes the
        // display AND removes an unnecessary HTML-injection sink from a page
        // that interpolates computed values into it.
        if (timeRange !== 'Monthly') {
            return {
                before: `You are viewing ${timeRange} data. Switch to Monthly for trend insights.`,
                highlight: '',
                highlightClass: '',
                after: '',
                tip: "Trends are best calculated on a monthly basis.",
                positive: true
            };
        }

        if (percentDiff >= 10) {
            return {
                before: 'Income is trending ',
                highlight: `${percentDiff}% higher`,
                highlightClass: 'text-emerald-500 dark:text-emerald-400 font-bold',
                after: ' than planned.',
                tip: "Consider allocating the surplus to your 'Emergency Fund' goal.",
                positive: true
            };
        } else if (percentDiff <= -10) {
            return {
                before: 'Income is trending ',
                highlight: `${Math.abs(percentDiff)}% lower`,
                highlightClass: 'text-red-500 dark:text-red-400 font-bold',
                after: ' than planned.',
                tip: "Review your variable income sources or adjust your budget.",
                positive: false
            };
        } else {
            return {
                before: 'Income is ',
                highlight: 'on track',
                highlightClass: 'text-blue-500 dark:text-blue-400 font-bold',
                after: ' with your plan.',
                tip: "Great consistency! Keep up the good work.",
                positive: true
            };
        }
    }, [totalReceived, totalExpected, timeRange]);

    // Handlers
    // Income Log Specific Filtering (Independent of global page filters)
    const logTransactions = useMemo(() => {
        let filtered = transactions.filter(t => t.type === 'income');

        // Time Filter
        // Fix: Use selectedMonth so "This Month" matches the global view context
        const referenceDate = selectedMonth;
        const currentMonth = referenceDate.getMonth();
        const currentYear = referenceDate.getFullYear();

        if (logTimeFilter === 'This Month') {
            filtered = filtered.filter(t => {
                const d = parseLocalDate(t.date);
                return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
            });
        } else if (logTimeFilter === 'Last Month') {
            const lastMonthDate = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
            const lastMonth = lastMonthDate.getMonth();
            const lastMonthYear = lastMonthDate.getFullYear();
            filtered = filtered.filter(t => {
                const d = parseLocalDate(t.date);
                return d.getMonth() === lastMonth && d.getFullYear() === lastMonthYear;
            });
        }
        // 'All Time' needs no filter

        // Type Filter
        if (logTypeFilter !== 'All Types') {
            filtered = filtered.filter(t => t.category === logTypeFilter);
        }

        return filtered.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }, [transactions, logTimeFilter, logTypeFilter, selectedMonth]);

    // Get unique categories for income
    const incomeCategories = useMemo(() => {
        const cats = new Set(transactions.filter(t => t.type === 'income').map(t => t.category));
        return ['All Types', ...Array.from(cats)];
    }, [transactions]);

    const handleLogIncome = (source?: IncomeSource) => {
        if (source) setSelectedSource(source);
        setShowLogModal(true);
    };

    const handleEditSource = (source: IncomeSource) => {
        setEditingSource(source);
        setShowAddModal(true);
    };

    const handleEditLog = (transaction: any) => {
        setEditingTransaction(transaction);
        setShowLogModal(true);
    };

    const handleUpdateTransaction = async (id: string, updates: any) => {
        const result = await updateTransaction(id, updates);
        if (!result.ok) return result;
        toast.success('Income entry updated');
        setShowLogModal(false);
        setEditingTransaction(null);
        return result;
    };

    const handleDeleteLog = async (id: string) => {
        if (window.confirm('Are you sure you want to delete this income entry?')) {
            // BL-O18: the success toast fired unconditionally. deleteTransaction
            // refuses a closed month and toasts that refusal, so the user got both
            // messages at once. It reports now, and this only claims success when
            // something was actually deleted.
            if (await deleteTransaction(id)) {
                toast.success('Income entry deleted');
            }
        }
    };

    const handleSaveSource = async (data: Omit<IncomeSource, 'id' | 'receivedThisMonth' | 'lastReceived'>) => {
        const saved = editingSource ? await updateIncomeSource(editingSource.id, data)
            : await addIncomeSource({ ...data, receivedThisMonth: 0 });
        if (!saved) return false;
        setShowAddModal(false);
        setEditingSource(null);
        return true;
    };

    const handleAddNew = () => {
        setEditingSource(null);
        setShowAddModal(true);
    };

    const handleSaveInvoice = async (description: string, amount: number, dueDate: string, invoiceId: string) => {
        if (selectedInvoiceSource) {
            const saved = await addInvoice(selectedInvoiceSource.id, { description, amount, dueDate, status: 'pending' }, invoiceId);
            if (!saved) return false;
            setShowInvoiceModal(false);
            setSelectedInvoiceSource(null);
            return true;
        }
        return false;
    };

    return (
        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between px-4 py-4 md:px-8 md:py-6 z-10 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border-b border-[var(--color-surface-border)] gap-4 md:gap-0">
                <div>
                    <h1 className="text-2xl md:text-3xl font-black text-[var(--color-text-main)] tracking-tight mb-1">Income Management</h1>
                    <p className="text-sm md:text-base text-[var(--color-text-muted)] font-medium">Plan, track, and optimize your inflows.</p>
                </div>
                <div className="flex flex-col items-end gap-3 mt-0 md:mt-0 w-full md:w-auto">
                    <div className="flex flex-wrap items-center justify-between w-full md:w-auto gap-2 md:gap-4">
                        <button className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-[var(--color-text-muted)] hover:text-primary transition-colors">
                            <span className="material-symbols-outlined text-[18px]">receipt_long</span>
                            RECONCILE
                        </button>
                        <div className="flex bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg p-1">
                            {['Daily', 'Weekly', 'Monthly', 'Custom'].map((range) => (
                                <button
                                    key={range}
                                    onClick={() => setTimeRange(range)}
                                    className={`px-3 sm:px-4 py-2 text-xs font-bold rounded-md transition-colors ${timeRange === range
                                        ? 'bg-purple-600 text-white shadow-lg'
                                        : 'text-white/40 hover:text-white hover:bg-white/5'
                                        } `}
                                >
                                    {range}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Month Picker for Monthly View */}
                    {timeRange === 'Monthly' && (
                        <div className="flex items-center gap-2 animate-in fade-in slide-in-from-top-1">
                            <button
                                onClick={() => {
                                    const newMonth = new Date(selectedMonth);
                                    newMonth.setDate(1); // Set to 1st to avoid overflow
                                    newMonth.setMonth(selectedMonth.getMonth() - 1);
                                    setSelectedMonth(newMonth);
                                }}
                                className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                            >
                                <ChevronDown size={14} className="text-[var(--color-text-muted)] rotate-90" />
                            </button>
                            <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-primary">
                                <Calendar size={12} />
                                {selectedMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                            </div>
                            <button
                                onClick={() => {
                                    const newMonth = new Date(selectedMonth);
                                    newMonth.setDate(1); // Set to 1st to avoid overflow
                                    newMonth.setMonth(selectedMonth.getMonth() + 1);
                                    setSelectedMonth(newMonth);
                                }}
                                className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                            >
                                <ChevronDown size={14} className="text-[var(--color-text-muted)] -rotate-90" />
                            </button>
                        </div>
                    )}

                    {/* Custom Date Range Inputs */}
                    {timeRange === 'Custom' && (
                        <div className="flex items-center gap-2 flex-wrap">
                            {(!customStartDate || !customEndDate) && (
                                <span className="text-xs font-bold text-[var(--color-text-muted)]">
                                    {`${selectedMonth.toLocaleString('en-US', { month: 'short', year: 'numeric' })} · pick 2 dates`}
                                </span>
                            )}
                            <input
                                type="date"
                                aria-label="Start date"
                                value={customStartDate}
                                onChange={(e) => setCustomStartDate(e.target.value)}
                                className="px-2 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-[var(--color-text-main)]"
                            />
                            <span className="text-[var(--color-text-muted)] text-xs">→</span>
                            <input
                                type="date"
                                aria-label="End date"
                                value={customEndDate}
                                onChange={(e) => setCustomEndDate(e.target.value)}
                                className="px-2 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-[var(--color-text-main)]"
                            />
                        </div>
                    )}
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-8 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                <div className="max-w-[1600px] mx-auto space-y-8">

                    {/* Top Stats Row */}
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">

                        {/* Received Income */}
                        <div className="p-5 md:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-[10px] font-bold tracking-widest text-[var(--color-text-muted)] uppercase">Received Income</p>
                                <span className={`px-2.5 py-1 rounded-lg ${progress >= 100 ? 'bg-emerald-500/10 text-emerald-500' : progress >= 75 ? 'bg-amber-500/10 text-amber-500' : 'bg-red-500/10 text-red-500'} text-[10px] font-bold flex items-center gap-1`}>
                                    {progress >= 100 ? '🎉' : progress >= 75 ? '📈' : '⏳'} {progress}% Complete
                                </span>
                            </div>
                            <h3 className="text-4xl font-bold text-[var(--color-text-main)] mb-1">${totalReceived.toLocaleString()}</h3>
                            <p className="text-xs text-[var(--color-text-muted)] mb-4">
                                of <span className="font-bold text-[var(--color-text-main)]">${totalExpected.toLocaleString()}</span> planned
                            </p>

                            <div className="flex justify-between text-[10px] font-bold text-[var(--color-text-muted)] mb-1.5">
                                <span>{progress}% of Goal</span>
                                <span className={surplus >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                                    {surplus >= 0 ? '+' : ''}${Math.abs(surplus).toLocaleString()} {surplus >= 0 ? 'Surplus' : 'Short'}
                                </span>
                            </div>
                            <div className="h-1.5 w-full bg-[var(--color-surface-border)] rounded-full overflow-hidden">
                                <div
                                    className={`h-full rounded-full ${surplus >= 0 ? 'bg-gradient-to-r from-purple-600 to-emerald-500' : 'bg-gradient-to-r from-purple-600 to-red-500'} `}
                                    style={{ width: `${Math.min(progress, 100)}% ` }}
                                ></div>
                            </div>
                        </div>

                        {/* Income Sources Donut */}
                        <div className="p-5 md:p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col">
                            {/* Header with Toggle */}
                            <div className="flex items-center justify-between mb-4">
                                <h3 className="text-lg font-bold text-[var(--color-text-main)]">Income Sources</h3>
                                <div className="flex bg-[var(--color-surface-border)]/50 rounded-lg p-0.5">
                                    <button
                                        onClick={() => setDonutViewMode('expected')}
                                        className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${donutViewMode === 'expected' ? 'bg-primary text-white shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'} `}
                                    >
                                        Expected
                                    </button>
                                    <button
                                        onClick={() => setDonutViewMode('received')}
                                        className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all ${donutViewMode === 'received' ? 'bg-primary text-white shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'} `}
                                    >
                                        Received
                                    </button>
                                </div>
                            </div>

                            <div className="flex items-center justify-between flex-1">
                                <div className="flex flex-col gap-2 w-full pr-4">
                                    {breakdown.map((source, idx) => {
                                        const total = donutViewMode === 'expected' ? totalExpected : totalReceived;
                                        const value = donutViewMode === 'expected' ? source.expectedMonthly : source.receivedThisMonth;
                                        const percentage = total > 0 ? Math.round((value / total) * 100) : 0;
                                        const colors = ['bg-purple-500', 'bg-blue-500', 'bg-pink-400', 'bg-teal-400'];
                                        return (
                                            <div key={source.id} className="flex items-center gap-2 w-full">
                                                <div className={`size-2 rounded-full ${colors[idx % 4]} `}></div>
                                                <p className="text-xs text-[var(--color-text-muted)] flex-1 flex justify-between">
                                                    <span className="truncate max-w-[100px]">{source.name}</span>
                                                    <span className="font-bold">{percentage}%</span>
                                                </p>
                                            </div>
                                        );
                                    })}
                                </div>
                                <div className="relative size-32 flex items-center justify-center shrink-0">
                                    <ResponsiveContainer width={120} height={120}>
                                        <PieChart>
                                            <Pie
                                                data={breakdown.map(s => ({
                                                    name: s.name,
                                                    value: donutViewMode === 'expected' ? s.expectedMonthly : s.receivedThisMonth
                                                }))}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={35}
                                                outerRadius={55}
                                                paddingAngle={2}
                                                dataKey="value"
                                                onMouseEnter={(_, index) => {
                                                    const source = breakdown[index];
                                                    setHoveredChartItem({
                                                        name: source.name,
                                                        value: donutViewMode === 'expected' ? source.expectedMonthly : source.receivedThisMonth
                                                    });
                                                }}
                                                onMouseLeave={() => setHoveredChartItem(null)}
                                            >
                                                {breakdown.map((entry, index) => (
                                                    <Cell key={`cell-${index}`} fill={['#a855f7', '#3b82f6', '#f472b6', '#2dd4bf'][index % 4]} strokeWidth={0} />
                                                ))}
                                            </Pie>
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none transition-all duration-300">
                                        <span className="text-[9px] font-bold text-[var(--color-text-muted)] uppercase transition-all truncate max-w-[90px]">
                                            {hoveredChartItem ? hoveredChartItem.name : (donutViewMode === 'expected' ? 'Planned' : 'Actual')}
                                        </span>
                                        <span className={`font-bold text-[var(--color-text-main)] transition-all ${hoveredChartItem ? 'text-base text-purple-500' : 'text-sm'}`}>
                                            ${(hoveredChartItem ? hoveredChartItem.value : (donutViewMode === 'expected' ? totalExpected : totalReceived)).toLocaleString()}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Smart Insights */}
                        <div className="p-5 md:p-6 rounded-2xl bg-white dark:bg-gradient-to-br dark:from-[#2a1b3d] dark:to-[#1a1122] border border-purple-100 dark:border-purple-500/20 relative overflow-hidden shadow-sm dark:shadow-none">
                            <div className="absolute top-0 right-0 p-4 opacity-10 dark:opacity-20 pointer-events-none">
                                <Sparkles size={40} className="text-purple-600 dark:text-white" />
                            </div>
                            <div className="flex items-center gap-2 mb-3">
                                <Sparkles size={18} className="text-yellow-500 dark:text-yellow-400" />
                                <h3 className="font-bold text-sm text-[var(--color-text-main)] dark:text-white">Smart Insights</h3>
                            </div>
                            <p className="text-xs leading-relaxed text-[var(--color-text-muted)] dark:text-gray-300 mb-4">
                                {smartInsight.before}
                                {smartInsight.highlight && (
                                    <span className={smartInsight.highlightClass}>{smartInsight.highlight}</span>
                                )}
                                {smartInsight.after}
                            </p>
                            <div className="p-3 bg-purple-50 dark:bg-white/5 rounded-lg border border-purple-100 dark:border-white/10 flex items-start gap-3">
                                <span className="material-symbols-outlined text-sm mt-0.5 text-purple-600 dark:text-gray-300">tips_and_updates</span>
                                <p className="text-[10px] text-purple-900 dark:text-gray-300">{smartInsight.tip}</p>
                            </div>
                        </div>
                    </div>

                    {/* Income Sources Management + Income Log */}
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">

                        {/* Left: Income Sources */}
                        <div className="xl:col-span-7 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-y-3">
                                <h2 className="text-xl font-bold text-[var(--color-text-main)] flex items-center gap-2">
                                    <span className="material-symbols-outlined text-gray-500">account_balance_wallet</span>
                                    Income Sources Management
                                </h2>
                                <button
                                    onClick={handleAddNew}
                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-lg font-bold text-xs transition-all flex items-center gap-2"
                                >
                                    <Plus size={16} /> Add Source
                                </button>
                            </div>

                            {/* Income Source Cards - Horizontal */}
                            <div className="space-y-3">
                                {incomeSourcesWithActual.map(source => {
                                    const isGig = source.type === 'gig';
                                    const pendingTotal = source.pendingInvoices?.filter(inv => inv.status !== 'paid').reduce((sum, inv) => sum + inv.amount, 0) || 0;

                                    const percentage = source.expectedMonthly > 0
                                        ? Math.round((source.receivedThisMonth / source.expectedMonthly) * 100)
                                        : 0;

                                    return (
                                        <div
                                            key={source.id}
                                            className={`p-5 rounded-2xl border transition-all group relative overflow-hidden glass-hover bg-[var(--color-background-surface)] ${percentage >= 100
                                                ? 'border-amber-400/40 dark:border-amber-500/40'
                                                : 'border-[var(--color-surface-border)] hover:border-primary/40'
                                                } ${percentage >= 100 ? 'animate-golden-celebration' : ''} `}
                                            style={{
                                                borderLeftWidth: '4px',
                                                borderLeftColor: percentage >= 100
                                                    ? '#fbbf24'
                                                    : source.color?.includes('pink') ? '#f472b6' :
                                                        source.color?.includes('green') || source.color?.includes('emerald') || source.color?.includes('teal') ? '#34d399' :
                                                            source.color?.includes('blue') || source.color?.includes('cyan') ? '#60a5fa' :
                                                                source.color?.includes('orange') || source.color?.includes('amber') ? '#fb923c' :
                                                                    source.color?.includes('purple') || source.color?.includes('violet') ? '#a78bfa' :
                                                                        source.color?.includes('red') || source.color?.includes('rose') ? '#f87171' :
                                                                            '#a78bfa'
                                            }}
                                        >
                                            {/* Trophy Watermark for reaching target - CENTERED & RESPONSIVE */}
                                            {percentage >= 100 && (
                                                <div className="absolute inset-0 flex items-center justify-center pointer-events-none animate-trophy-watermark p-8">
                                                    <Trophy className="w-full h-full max-w-[80px] max-h-[80px] text-amber-400/30 dark:text-amber-500/20" />
                                                </div>
                                            )}

                                            {/* Gig Watermark/Indicator */}
                                            {isGig && percentage < 100 && (
                                                <div className="absolute -right-4 -top-4 opacity-5 pointer-events-none">
                                                    <span className="material-symbols-outlined text-[100px]">work_history</span>
                                                </div>
                                            )}

                                            <div className="flex flex-col md:flex-row md:items-center gap-4 relative">
                                                {/* Column 1: Icon + Name/Tags */}
                                                <div className="flex items-center gap-4 min-w-0 flex-1 w-full">
                                                    <div
                                                        className={`size-12 shrink-0 rounded-xl flex items-center justify-center border border-white/5 relative overflow-hidden`}
                                                    >
                                                        {/* Background Layer - Strictly contained */}
                                                        <div
                                                            className={`absolute inset-0 opacity-10 transition-colors duration-500 ${source.color?.includes('text-') ? source.color.replace('text-', 'bg-') : 'bg-primary'}`}
                                                        ></div>

                                                        <span className={`material-symbols-outlined text-[24px] relative z-10 ${source.color || 'text-purple-500'} `}>
                                                            {source.icon || 'payments'}
                                                        </span>
                                                    </div>
                                                    <div className="min-w-0 pr-8 md:pr-0">
                                                        <h3 className="font-bold text-base text-[var(--color-text-main)] mb-0.5 flex items-center gap-2 flex-wrap">
                                                            <span className="truncate">{source.name}</span>
                                                            {isGig && <span className="px-1.5 py-0.5 rounded-md bg-orange-500/10 text-orange-400 text-[9px] uppercase tracking-wider font-bold border border-orange-500/20 shrink-0">Gig Work</span>}
                                                        </h3>
                                                        <div className="flex items-center gap-2">
                                                            {!isGig && (
                                                                <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${source.frequency === 'variable'
                                                                    ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                                                                    : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                                                    } `}>
                                                                    {/* BL-O81: everything but `variable` was labelled "Recurring", which
                                                                        would call a one-off payment recurring now that it can be chosen. */}
                                                                    {source.frequency === 'variable' ? 'Variable'
                                                                        : source.frequency === 'one-time' ? 'One-time'
                                                                            : 'Recurring'}
                                                                </span>
                                                            )}
                                                            <span className="text-[10px] text-[var(--color-text-muted)] font-medium">
                                                                {isGig ? 'Invoice Based' : (source.frequency === 'biweekly' ? 'Bi-weekly' : source.frequency.charAt(0).toUpperCase() + source.frequency.slice(1))}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Column 2: Amount Display */}
                                                <div className="flex items-center justify-end md:block w-full md:w-auto md:text-right shrink-0 md:pl-4 md:border-l md:border-[var(--color-surface-border)] pl-0 md:pl-4">
                                                    <div>
                                                        <div className="text-2xl font-black text-[var(--color-text-main)] leading-none">${source.receivedThisMonth.toLocaleString()}</div>
                                                        <div className="text-[10px] text-[var(--color-text-muted)] font-medium mt-0.5 text-right">
                                                            {isGig
                                                                ? <div className="flex flex-col items-end">
                                                                    <span className="text-orange-400 font-bold">${pendingTotal.toLocaleString()} pending</span>
                                                                    <span className="text-[9px] text-[var(--color-text-muted)]">Target: ${source.expectedMonthly.toLocaleString()}</span>
                                                                </div>
                                                                : (source.type === 'windfall' || source.type === 'reimbursement')
                                                                    ? <div className="text-emerald-500 font-bold text-[10px] uppercase tracking-wider">Bonus Income</div>
                                                                    : `of $${source.expectedMonthly.toLocaleString()} expected`
                                                            }
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Column 4: Menu - Absolute on Mobile, Relative on Desktop */}
                                                <div className="absolute top-0 right-0 md:relative shrink-0" data-menu>
                                                    <button
                                                        onClick={() => setOpenMenuId(openMenuId === source.id ? null : source.id)}
                                                        aria-label={`Manage income source ${source.name}`}
                                                        className={`p-2 rounded-lg transition-all ${openMenuId === source.id ? 'bg-[var(--color-surface-border)] text-[var(--color-text-main)]' : 'hover:bg-[var(--color-surface-border)]/50 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'} `}
                                                    >
                                                        <MoreVertical size={18} />
                                                    </button>
                                                    {openMenuId === source.id && (
                                                        <div className="absolute right-0 top-full mt-2 w-36 bg-[var(--color-background-surface)] rounded-xl border border-[var(--color-surface-border)] shadow-xl z-20 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
                                                            <button
                                                                onClick={() => {
                                                                    handleEditSource(source);
                                                                    setOpenMenuId(null);
                                                                }}
                                                                className="w-full text-left px-4 py-2.5 text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-background-light)] flex items-center gap-2"
                                                            >
                                                                <Edit2 size={14} /> Edit
                                                            </button>
                                                            <button
                                                                onClick={() => {
                                                                    const unpaidCount = source.pendingInvoices?.filter(inv => inv.status !== 'paid').length ?? 0;
                                                                    const disclosure = unpaidCount === 0
                                                                        ? 'No unpaid invoices will be deleted.'
                                                                        : `This also deletes ${unpaidCount} unpaid invoice${unpaidCount === 1 ? '' : 's'}.`;
                                                                    if (window.confirm(`Delete this income source? ${disclosure}`)) {
                                                                        deleteIncomeSource(source.id);
                                                                    }
                                                                    setOpenMenuId(null);
                                                                }}
                                                                className="w-full text-left px-4 py-2.5 text-xs font-bold text-red-400 hover:text-red-500 hover:bg-red-500/10 flex items-center gap-2"
                                                            >
                                                                <Trash2 size={14} /> Delete
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Full-Width Progress Bar Row */}
                                            <div className="mt-3 flex items-center gap-3">
                                                <div className="flex-1 h-2.5 bg-[var(--color-surface-border)] rounded-full overflow-hidden">
                                                    <div
                                                        className={`h-full rounded-full transition-all duration-700 ease-out ${percentage >= 100
                                                            ? 'bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500'
                                                            : (source.type === 'windfall' || source.type === 'reimbursement')
                                                                ? 'bg-gradient-to-r from-emerald-400 to-teal-500'
                                                                : (source.color?.replace('text-', 'bg-') || 'bg-primary')
                                                            } `}
                                                        style={{
                                                            width: `${(source.type === 'windfall' || source.type === 'reimbursement') ? 100 : Math.min(percentage, 100)}% `,
                                                            backgroundColor: (percentage < 100 && source.type !== 'windfall' && source.type !== 'reimbursement' && source.color?.includes('text-'))
                                                                ? `var(--color-${source.color.replace('text-', '')}-500)`
                                                                : undefined
                                                        }}
                                                    ></div>
                                                </div>
                                                <div className="flex items-center gap-1.5 shrink-0">
                                                    <span className={`text-sm font-bold transition-colors duration-500 ${percentage >= 100 ? 'text-amber-500' : 'text-[var(--color-text-muted)]'} `}>
                                                        {(source.type === 'windfall' || source.type === 'reimbursement') ? 'Bonus' : `${percentage}% `}
                                                    </span>
                                                    {percentage >= 100 && (
                                                        <Trophy size={14} className="text-amber-400 animate-pulse" />
                                                    )}
                                                </div>
                                            </div>

                                            {/* Logic Split: Gig vs Standard */}
                                            {
                                                isGig ? (() => {
                                                    // FILTER LOGIC FOR INVOICES
                                                    // 1. Current Month Invoices: Due in selected Month
                                                    // 2. Overdue/Rollover: Due BEFORE selected Month AND Status != Paid
                                                    // 3. Paid Future: Don't show? Or show if paid? Let's just focus on Pending logic requested.

                                                    const selectedYear = selectedMonth.getFullYear();
                                                    const selectedMonthIndex = selectedMonth.getMonth();
                                                    const startOfSelectedMonthStr = `${selectedYear}-${String(selectedMonthIndex + 1).padStart(2, '0')}-01`;
                                                    const endOfSelectedMonth = new Date(selectedYear, selectedMonthIndex + 1, 0); // Last day
                                                    const endOfSelectedMonthStr = `${selectedYear}-${String(selectedMonthIndex + 1).padStart(2, '0')}-${endOfSelectedMonth.getDate()}`;

                                                    const allInvoices = source.pendingInvoices || [];

                                                    // Sort: Overdue first, then by date
                                                    const sortedInvoices = [...allInvoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

                                                    // Partition
                                                    const overdueInvoices = sortedInvoices.filter(inv => {
                                                        if (inv.status === 'paid') return false; // Paid invoices stay in their month (or log)
                                                        return inv.dueDate < startOfSelectedMonthStr;
                                                    });

                                                    const currentMonthInvoices = sortedInvoices.filter(inv => {
                                                        return inv.status !== 'paid' && inv.dueDate >= startOfSelectedMonthStr && inv.dueDate <= endOfSelectedMonthStr;
                                                    });

                                                    // Also allow "Future" invoices if they are explicitly created for this month context?
                                                    // For now, let's stick to strict date filtering which is cleaner.

                                                    // Note: If an invoice is PAID, should it show? 
                                                    // If it was paid in this month, yes? 
                                                    // We don't track "Paid Date" on the invoice object easily here without looking at transactions. 
                                                    // Let's assume if it's in the list and status is paid, we show it IF it belongs to this month's due date 
                                                    // OR if it was just paid. (The current data model just has 'status').
                                                    // Let's keep existing logic for "Paid" ones (show them if they match the date filter).

                                                    const paidInvoicesInMonth = sortedInvoices.filter(inv => inv.status === 'paid' && inv.dueDate >= startOfSelectedMonthStr && inv.dueDate <= endOfSelectedMonthStr);
                                                    const finalCurrentList = [...currentMonthInvoices, ...paidInvoicesInMonth].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

                                                    return (
                                                        <div className="mt-3 pt-3 border-t border-[var(--color-surface-border)]">
                                                            <div className="flex items-center justify-between mb-2">
                                                                <span className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Invoices</span>
                                                                <button
                                                                    onClick={() => {
                                                                        setSelectedInvoiceSource(source);
                                                                        setShowInvoiceModal(true);
                                                                    }}
                                                                    className="text-[10px] font-bold text-primary hover:text-primary-light flex items-center gap-1"
                                                                >
                                                                    <Plus size={12} /> Add Invoice
                                                                </button>
                                                            </div>

                                                            {/* SECTION: OVERDUE / ROLLOVER */}
                                                            {overdueInvoices.length > 0 && (
                                                                <div className="mb-3 space-y-1.5 bg-amber-500/5 rounded-lg p-2 border border-amber-500/10">
                                                                    <div className="text-[9px] font-bold text-amber-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                                                                        <span className="material-symbols-outlined text-[10px]">warning</span>
                                                                        Rollover / Past Due
                                                                    </div>
                                                                    {overdueInvoices.map(inv => (
                                                                        <div key={inv.id} className="flex items-center justify-between group/inv p-1.5 rounded bg-white/50 dark:bg-black/20">
                                                                            <div className="flex items-center gap-2">
                                                                                <div className={`size-1 w-1 h-6 rounded-full bg-amber-500`}></div>
                                                                                <div>
                                                                                    <div className="text-xs font-bold text-[var(--color-text-main)] opacity-80">{inv.description}</div>
                                                                                    <div className="text-[9px] text-amber-600 dark:text-amber-400 font-medium">Due: {formatDateForDisplay(inv.dueDate)}</div>
                                                                                </div>
                                                                            </div>
                                                                            <div className="flex items-center gap-1">
                                                                                <button
                                                                                    onClick={() => setInvoicePayment({ sourceId: source.id, invoiceId: inv.id })}
                                                                                    className="px-2 py-0.5 bg-emerald-500 text-white rounded text-[9px] font-bold uppercase tracking-wide hover:bg-emerald-600 transition-colors"
                                                                                >
                                                                                    Pay
                                                                                </button>
                                                                                <button
                                                                                    onClick={() => {
                                                                                        if (window.confirm('Delete this invoice?')) deleteInvoice(source.id, inv.id);
                                                                                    }}
                                                                                    className="p-0.5 text-red-400 hover:text-red-500 hover:bg-red-500/10 rounded transition-colors"
                                                                                    title="Delete Invoice"
                                                                                >
                                                                                    <Trash2 size={12} />
                                                                                </button>
                                                                            </div>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}

                                                            {/* SECTION: CURRENT MONTH */}
                                                            {(!finalCurrentList || finalCurrentList.length === 0) && overdueInvoices.length === 0 ? (
                                                                <div className="text-center py-2 text-[10px] text-[var(--color-text-muted)] italic bg-[var(--color-background-light)]/50 rounded-lg">
                                                                    No invoices for {selectedMonth.toLocaleDateString('en-US', { month: 'long' })}.
                                                                </div>
                                                            ) : (
                                                                <div className="space-y-1.5">
                                                                    {finalCurrentList.map(inv => {
                                                                        const isPaid = inv.status === 'paid';
                                                                        return (
                                                                            <div key={inv.id} className={`flex items-center justify-between group/inv p-2 rounded-lg transition-colors border border-transparent ${isPaid ? 'opacity-50' : 'hover:bg-[var(--color-background-light)] hover:border-[var(--color-surface-border)]'} `}>
                                                                                <div className="flex min-w-0 items-center gap-3">
                                                                                    <div className={`size-1 w-1 h-8 shrink-0 rounded-full ${isPaid ? 'bg-emerald-500' : 'bg-primary'} `}></div>
                                                                                    <div className="min-w-0 [overflow-wrap:anywhere]">
                                                                                        <div className={`text-xs font-bold text-[var(--color-text-main)] ${isPaid ? 'line-through text-[var(--color-text-muted)]' : ''} `}>{inv.description}</div>
                                                                                        <div className="text-[10px] text-[var(--color-text-muted)]">
                                                                                            {isPaid ? 'Paid' : `Due: ${formatDateForDisplay(inv.dueDate)} `}
                                                                                        </div>
                                                                                    </div>
                                                                                </div>
                                                                                <div className="flex shrink-0 items-center gap-3">
                                                                                    <span className={`text-sm font-bold ${isPaid ? 'text-emerald-500' : 'text-[var(--color-text-main)]'} `}>${inv.amount.toLocaleString()}</span>
                                                                                    {!isPaid ? (
                                                                                        <div className="flex items-center gap-1">
                                                                                            <button
                                                                                                onClick={() => setInvoicePayment({ sourceId: source.id, invoiceId: inv.id })}
                                                                                                className="px-2 py-1 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500 hover:text-white rounded text-[10px] font-bold transition-all opacity-0 group-hover/inv:opacity-100 group-focus-within/inv:opacity-100 [@media(hover:none)]:opacity-100 uppercase tracking-wide"
                                                                                            >
                                                                                                Mark Paid
                                                                                            </button>
                                                                                            <button
                                                                                                onClick={() => {
                                                                                                    if (window.confirm('Delete this invoice?')) deleteInvoice(source.id, inv.id);
                                                                                                }}
                                                                                                className="p-1 text-[var(--color-text-muted)] hover:text-red-500 hover:bg-red-500/10 rounded transition-all opacity-0 group-hover/inv:opacity-100 group-focus-within/inv:opacity-100 [@media(hover:none)]:opacity-100"
                                                                                                title="Delete Invoice"
                                                                                            >
                                                                                                <Trash2 size={14} />
                                                                                            </button>
                                                                                        </div>
                                                                                    ) : (
                                                                                        <div className="flex items-center gap-1 text-emerald-500 text-[10px] font-bold uppercase tracking-wide px-2 py-1">
                                                                                            <span className="material-symbols-outlined text-[14px]">check_circle</span>
                                                                                            Paid
                                                                                        </div>
                                                                                    )}
                                                                                </div>
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )
                                                })()
                                                    : (
                                                        /* Standard Last Received / Log Income */
                                                        /* Standard Last Received / Log Income */
                                                        <div className="mt-3 pt-3 border-t border-[var(--color-surface-border)] flex items-center justify-between text-[10px]">
                                                            <span className="text-[var(--color-text-muted)]">
                                                                {source.lastReceived
                                                                    ? `Last received: ${formatDateForDisplay(source.lastReceived, { month: 'short', day: 'numeric' })} `
                                                                    : 'No income logged yet'}
                                                            </span>
                                                            <button
                                                                onClick={() => handleLogIncome(source)}
                                                                className="px-3 py-1.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 text-purple-400 font-bold transition-all"
                                                            >
                                                                Log Income
                                                            </button>
                                                        </div>
                                                    )
                                            }
                                        </div>
                                    );
                                })}

                                {
                                    incomeSourcesWithActual.length === 0 && (
                                        <div className="p-12 rounded-2xl border-2 border-dashed border-[var(--color-surface-border)] text-center">
                                            <div className="size-16 rounded-full bg-[var(--color-surface-border)]/50 flex items-center justify-center mx-auto mb-4">
                                                <Plus size={32} className="text-[var(--color-text-muted)]" />
                                            </div>
                                            <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-2">No Income Sources Yet</h3>
                                            <p className="text-sm text-[var(--color-text-muted)] mb-4">Add your first income source to start tracking</p>
                                            <button
                                                onClick={handleAddNew}
                                                className="px-6 py-3 bg-purple-600 hover:bg-purple-500 text-white rounded-xl font-bold text-sm transition-all"
                                            >
                                                Add Income Source
                                            </button>
                                        </div>
                                    )
                                }
                            </div>
                        </div>

                        {/* Right: Income Log */}
                        <div className="xl:col-span-5 space-y-4">
                            <div className="flex items-center justify-between">
                                <h2 className="text-xl font-bold text-[var(--color-text-main)] flex items-center gap-2">
                                    <span className="material-symbols-outlined text-gray-500">receipt</span>
                                    Income Log
                                </h2>
                                <button
                                    onClick={() => handleLogIncome()}
                                    className="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-lg font-bold text-xs transition-all flex items-center gap-2"
                                >
                                    <Plus size={16} /> Add Income
                                </button>
                            </div>

                            <div className="bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl overflow-hidden pb-2">
                                {/* Filters */}
                                <div className="p-4 border-b border-[var(--color-surface-border)] flex flex-wrap gap-3 relative z-20">
                                    <div className="relative" data-menu>
                                        <button
                                            onClick={() => setShowLogTimeDropdown(!showLogTimeDropdown)}
                                            className="px-3 py-1.5 rounded-lg bg-purple-600/20 text-purple-400 text-xs font-bold flex items-center gap-2 hover:bg-purple-600/30 transition-colors"
                                        >
                                            <Calendar size={14} /> {logTimeFilter} <ChevronDown size={14} />
                                        </button>

                                        {showLogTimeDropdown && (
                                            <div className="absolute top-full left-0 mt-1 w-32 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg shadow-xl overflow-hidden">
                                                {['This Month', 'Last Month', 'All Time'].map(filter => (
                                                    <button
                                                        key={filter}
                                                        onClick={() => {
                                                            setLogTimeFilter(filter as any);
                                                            setShowLogTimeDropdown(false);
                                                        }}
                                                        className={`w-full text-left px-4 py-2 text-xs font-medium hover:bg-[var(--color-surface-border)]/50 ${logTimeFilter === filter ? 'text-primary' : 'text-[var(--color-text-main)]'}`}
                                                    >
                                                        {filter}
                                                    </button >
                                                ))}
                                            </div >
                                        )}
                                    </div >

                                    <div className="relative" data-menu>
                                        <button
                                            onClick={() => setShowLogTypeDropdown(!showLogTypeDropdown)}
                                            className="px-3 py-1.5 rounded-lg bg-[var(--color-surface-border)]/30 text-[var(--color-text-muted)] text-xs font-bold flex items-center gap-2 hover:bg-[var(--color-surface-border)]/50 transition-colors"
                                        >
                                            {logTypeFilter} <ChevronDown size={14} />
                                        </button>

                                        {showLogTypeDropdown && (
                                            <div className="absolute top-full left-0 mt-1 w-40 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg shadow-xl overflow-hidden max-h-40 overflow-y-auto custom-scrollbar">
                                                {incomeCategories.map(cat => (
                                                    <button
                                                        key={cat}
                                                        onClick={() => {
                                                            setLogTypeFilter(cat);
                                                            setShowLogTypeDropdown(false);
                                                        }}
                                                        className={`w-full text-left px-4 py-2 text-xs font-medium hover:bg-[var(--color-surface-border)]/50 ${logTypeFilter === cat ? 'text-primary' : 'text-[var(--color-text-main)]'}`}
                                                    >
                                                        {cat}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    <div className="ml-auto text-[10px] font-bold text-[var(--color-text-muted)] flex items-center">
                                        SORT: Date (Newest)
                                    </div>
                                </div >

                                {/* Table */}
                                < div className="divide-y divide-[var(--color-surface-border)] max-h-[500px] overflow-y-auto custom-scrollbar" >
                                    {
                                        logTransactions.length === 0 && (
                                            <EmptyState
                                                compact
                                                icon="payments"
                                                title="No income in this period"
                                                description="Nothing has been logged for the selected date range. Log a payment, or widen the range to see earlier income."
                                                action={{ label: 'Log income', onClick: () => setShowLogModal(true) }}
                                            />
                                        )
                                    }
                                    {
                                        logTransactions.map((t) => (
                                            <div key={t.id} className="p-4 hover:bg-[var(--color-surface-border)]/10 transition-colors">
                                                <div className="flex flex-col md:flex-row md:items-center justify-between gap-y-2 mb-2">
                                                    <div className="flex-1">
                                                        <div className="font-bold text-base text-[var(--color-text-main)] mb-1">{t.description}</div>
                                                        <div className="text-xs text-[var(--color-text-muted)]">{t.category}</div>
                                                    </div>
                                                    <div className="flex items-center gap-3">
                                                        <div className="text-right">
                                                            <div className="text-xl font-bold text-emerald-400">+${t.amount.toLocaleString()}</div>
                                                            <div className="flex items-center justify-end gap-1 mt-1">
                                                                <span className="size-2 rounded-full bg-emerald-500"></span>
                                                                <span className="text-[10px] text-[var(--color-text-muted)] uppercase font-bold">Income</span>
                                                            </div>
                                                        </div>
                                                        {/* 3-Dot Menu */}
                                                        <div className="relative" data-menu>
                                                            <button
                                                                onClick={() => setOpenLogMenuId(openLogMenuId === t.id ? null : t.id)}
                                                                className={`p-1.5 rounded-lg transition-all ${openLogMenuId === t.id ? 'bg-[var(--color-surface-border)] text-[var(--color-text-main)]' : 'hover:bg-[var(--color-surface-border)]/50 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                                                            >
                                                                <MoreVertical size={18} />
                                                            </button>
                                                            {openLogMenuId === t.id && (
                                                                <div className="absolute right-0 top-full mt-1 w-32 bg-[var(--color-background-surface)] rounded-xl border border-[var(--color-surface-border)] shadow-xl z-20 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
                                                                    <button
                                                                        onClick={() => {
                                                                            handleEditLog(t);
                                                                            setOpenLogMenuId(null);
                                                                        }}
                                                                        className="w-full text-left px-4 py-2.5 text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-background-light)] flex items-center gap-2"
                                                                    >
                                                                        <Edit2 size={14} /> Edit
                                                                    </button>
                                                                    <button
                                                                        onClick={() => {
                                                                            void handleDeleteLog(t.id);
                                                                            setOpenLogMenuId(null);
                                                                        }}
                                                                        className="w-full text-left px-4 py-2.5 text-xs font-bold text-red-400 hover:text-red-500 hover:bg-red-500/10 flex items-center gap-2"
                                                                    >
                                                                        <Trash2 size={14} /> Delete
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="text-xs text-[var(--color-text-muted)]">
                                                    {formatDateForDisplay(t.date, { month: 'short', day: 'numeric', year: 'numeric' })}
                                                </div>
                                            </div>
                                        ))
                                    }
                                </div >

                                {/* Footer Removed (Showing all scrollable) */}
                            </div >

                            {/* Transfer Widget */}
                            {
                                transferTransactions.length > 0 && (
                                    <div className="bg-purple-500/5 border-2 border-purple-500/20 rounded-2xl overflow-hidden">
                                        <div className="p-4 bg-purple-500/10 border-b border-purple-500/20 flex items-center justify-between">
                                            <div className="flex items-center gap-2">
                                                <span className="material-symbols-outlined text-purple-600 dark:text-purple-400">swap_horiz</span>
                                                <h3 className="text-sm font-bold text-purple-600 dark:text-purple-400">Transfers</h3>
                                                <span className="px-2 py-0.5 bg-purple-600/20 rounded text-[9px] font-bold text-purple-600 dark:text-purple-400">
                                                    NOT COUNTED AS INCOME
                                                </span>
                                            </div>
                                            <span className="text-xs font-bold text-[var(--color-text-muted)]">
                                                {transferTransactions.length} transfer{transferTransactions.length !== 1 ? 's' : ''}
                                            </span>
                                        </div>

                                        <div className="divide-y divide-purple-500/10 max-h-[300px] overflow-y-auto">
                                            {transferTransactions.slice(0, 5).map((t) => (
                                                <div key={t.id} className="p-4 hover:bg-purple-500/5 transition-colors">
                                                    <div className="flex items-center justify-between mb-2">
                                                        <div className="flex-1">
                                                            <div className="font-bold text-sm text-[var(--color-text-main)] mb-0.5">{t.description}</div>
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-[10px] text-purple-600 dark:text-purple-400 font-medium">{t.category}</span>
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-500/10 border border-purple-500/20 text-purple-600 dark:text-purple-400 rounded-md text-[9px] font-medium">
                                                                    <span className="material-symbols-outlined text-xs">swap_horiz</span>
                                                                    Transfer
                                                                </span>
                                                            </div>
                                                        </div>
                                                        <div className="text-right">
                                                            <div className="text-lg font-bold text-purple-600 dark:text-purple-400">${t.amount.toLocaleString()}</div>
                                                            <div className="text-[9px] text-[var(--color-text-muted)] uppercase font-bold">NOT INCOME</div>
                                                        </div>
                                                    </div>
                                                    <div className="text-[10px] text-[var(--color-text-muted)]">
                                                        {formatDateForDisplay(t.date, { month: 'short', day: 'numeric', year: 'numeric' })}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>

                                        {transferTransactions.length > 5 && (
                                            <div className="p-4 border-t border-purple-500/10 text-center bg-purple-500/5">
                                                <button className="text-xs font-bold text-purple-600 dark:text-purple-400 hover:text-purple-500 transition-colors">
                                                    View All {transferTransactions.length} Transfers
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                )
                            }
                        </div >
                    </div >
                </div >
            </main >

            {/* Modals */}
            {invoicePayment && <Modal isOpen onClose={() => setInvoicePayment(null)} title="Record invoice payment" busy={payingInvoice}>
                <form onSubmit={async e => {
                    e.preventDefault();
                    if (payingInvoice) return;
                    setPayingInvoice(true);
                    try {
                        const result = await payInvoice(invoicePayment.sourceId, invoicePayment.invoiceId, getTodayLocalDateString(), depositAccount || undefined);
                        if (result.ok) { toast.success('Invoice marked paid'); setInvoicePayment(null); setDepositAccount(''); }
                    } finally { setPayingInvoice(false); }
                }} className="space-y-4">
                    <label className="block text-sm font-bold">Deposit to
                        <select aria-label="Invoice deposit account" value={depositAccount} onChange={e => setDepositAccount(e.target.value)} disabled={payingInvoice} className="block w-full mt-2 p-3 rounded-lg bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                            <option value="">No account linked</option>
                            {accounts.filter(a => ['checking', 'savings'].includes(a.type)).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                    </label>
                    <button type="submit" disabled={payingInvoice} className="px-4 py-2 bg-emerald-600 text-white rounded-lg disabled:opacity-50">{payingInvoice ? 'Recording…' : 'Record payment'}</button>
                </form>
            </Modal>}
            {
                showLogModal && (
                    <AddExpenseModal
                        transaction={editingTransaction || undefined}
                        initialData={!editingTransaction ? {
                            type: 'income',
                            sourceId: selectedSource?.id,
                            category: selectedSource?.name
                        } : undefined}
                        onSave={() => setShowLogModal(false)} // Handled internally
                        onUpdate={handleUpdateTransaction}
                        allowedTabs={['income']}
                        onCancel={() => {
                            setShowLogModal(false);
                            setEditingTransaction(null);
                            setSelectedSource(null);
                        }}
                    />
                )
            }
            {
                showAddModal && (
                    <AddIncomeSourceModal
                        editingSource={editingSource}
                        onSave={handleSaveSource}
                        onCancel={() => {
                            setShowAddModal(false);
                            setEditingSource(null);
                        }}
                    />
                )
            }

            {
                showInvoiceModal && (
                    <AddInvoiceModal
                        sourceName={selectedInvoiceSource?.name}
                        onSave={handleSaveInvoice}
                        onCancel={() => {
                            setShowInvoiceModal(false);
                            setSelectedInvoiceSource(null);
                        }}
                    />
                )
            }
        </>
    );
};

export default IncomeScreen;


