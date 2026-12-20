import React, { useMemo } from 'react';
import { parseLocalDate } from '../utils/dateUtils';
import { useNavigate, Link } from 'react-router-dom';
import { dashboardBudgets } from '../utils/dashboardData';
import { monthKeyOf } from '../utils/dateUtils';
import { computeNetWorth } from '../utils/netWorth';
import { useFinance } from '../context/FinanceContext';
import toast from 'react-hot-toast';
import MonthEndWizard from '../components/wizards/MonthEndWizard';
import SinkingFundsList from '../components/SinkingFundsList';
import LoanAllocator from '../components/planning/LoanAllocator';
import { formatBudgetCurrency } from '../utils/currency';
import { combinedGoalProgress, goalProgressFill } from '../utils/goalProgress';
import { isClosedMonth } from '../services/monthClosure';
import { monthCloseProblem } from '../utils/monthClosable';


const PlanningScreen: React.FC = () => {
    const { transactions, goals, budgets, accounts, debts, debtStrategy, monthlyClosures } = useFinance();
    const [selectedDate, setSelectedDate] = React.useState(new Date());
    const [showDatePicker, setShowDatePicker] = React.useState(false);
    const [showCloseWizard, setShowCloseWizard] = React.useState(false);

    // Helpers
    // ... (existing code)
    // ...

    const isSameMonth = (d1: Date, d2: Date) => {
        return d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth();
    };

    const getMonthName = (date: Date) => {
        return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    };

    const navigateMonth = (direction: 'prev' | 'next') => {
        const newDate = new Date(selectedDate);
        newDate.setDate(1); // Set to 1st to avoid overflow
        newDate.setMonth(selectedDate.getMonth() + (direction === 'next' ? 1 : -1));
        setSelectedDate(newDate);
    };

    // Filtered Data based on selected date
    const monthlyTransactions = useMemo(() =>
        transactions.filter(t => isSameMonth(parseLocalDate(t.date), selectedDate)),
        [transactions, selectedDate]);

    // Stats
    const totalIncome = useMemo(() => monthlyTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0), [monthlyTransactions]);
    const totalExpenses = useMemo(() => monthlyTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0), [monthlyTransactions]);

    // BL-O54: one shared rule (src/utils/netWorth.ts). This screen summed EVERY
    // debt while also summing liability accounts — and a liability account
    // auto-creates a mirrored debt, so every card the user owns was counted
    // twice here. It disagreed with the Dashboard for that reason.
    const { assets: totalAssets, liabilities: totalLiabilities, netWorth } = useMemo(
        () => computeNetWorth(accounts, debts),
        [accounts, debts]
    );

    // Filter budgets for the selected month
    // Logic: 
    // 1. "Legacy" global budgets (no month field) show every month.
    // 2. "Monthly" budgets (specifically created for a month) only show if they match the selected ID (YYYY-MM).
    const monthlyBudgets = useMemo(() => dashboardBudgets(budgets, transactions, monthKeyOf(selectedDate), monthKeyOf(new Date())),
        [budgets, transactions, selectedDate]);
    const totalBudgetLimit = monthlyBudgets.reduce((sum, budget) => sum + budget.limit, 0);
    const totalSpent = monthlyBudgets.reduce((sum, budget) => sum + budget.spent, 0);
    const budgetPercent = totalBudgetLimit > 0 ? Math.round((totalSpent / totalBudgetLimit) * 100) : 0;


    const goalProgress = useMemo(() => combinedGoalProgress(goals), [goals]);

    // Month End Logic
    const selectedMonthId = monthKeyOf(selectedDate);
    const closure = monthlyClosures.find(c => c.id === selectedMonthId);
    const isClosed = isClosedMonth(closure);
    const isDraft = closure?.status === 'draft';
    const closeDateProblem = isClosed ? '' : monthCloseProblem(selectedMonthId, monthKeyOf(new Date()));

    const isPreCloseWindow = useMemo(() => {
        const today = new Date();
        const endOfMonth = new Date(selectedDate.getFullYear(), selectedDate.getMonth() + 1, 0);

        // Only valid if we are looking at the CURRENT month
        if (!isSameMonth(today, selectedDate)) return false;

        const diffTime = endOfMonth.getTime() - today.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        return diffDays <= 5 && diffDays >= 0;
    }, [selectedDate]);
    return (

        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                <div className="flex items-center gap-4 flex-1">
                    <span className="material-symbols-outlined lg:hidden cursor-pointer text-[var(--color-text-main)]">menu</span>
                    <div className="flex flex-col">
                        <h2 className="text-2xl font-bold text-[var(--color-text-main)]">Financial Planning Hub</h2>
                        <p className="text-sm text-[var(--color-text-muted)] hidden md:block">Manage your budget, goals, and debt strategy in one place.</p>
                    </div>
                </div>

                <div className="flex items-center gap-4 mt-4 md:mt-0 w-full md:w-auto">
                    <div className="relative flex-1 md:w-64">
                        <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--color-text-muted)]">search</span>
                        <input
                            type="text"
                            placeholder="Search functionality..."
                            className="w-full pl-9 pr-4 py-2 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-primary"
                        />
                    </div>
                </div>

                <div className="hidden md:flex items-center gap-6 ml-6">
                    <div className="flex gap-4 text-xs font-bold text-[var(--color-text-muted)]">
                        <Link to="/dashboard" className="hover:text-[var(--color-text-main)] transition-colors">Dashboard</Link>
                        <button className="text-[var(--color-text-main)] cursor-default">Planning</button>
                        <Link to="/expenses" className="hover:text-[var(--color-text-main)] transition-colors">Transactions</Link>
                        <button onClick={() => toast('Reports coming soon!')} className="hover:text-[var(--color-text-main)] transition-colors">Reports</button>
                    </div>
                    <button className="px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg text-xs font-bold flex items-center gap-2 transition-colors shadow-lg shadow-primary/25">
                        <span className="material-symbols-outlined text-[16px]">add</span> Add New Plan
                    </button>
                    <div className="size-8 rounded-full bg-cover bg-center border border-[var(--color-surface-border)]" style={{ backgroundImage: 'url("https://lh3.googleusercontent.com/aida-public/AB6AXuD-4Nx9GOflAq7Sm3wqGufYQsX9PqHiBoC7Z0lPUPopCElxozzEtKF1-zelM6JswOGXqRHBQDYlbWKvzgRYeQVQV8rSKYWIgCp55mm4EzEQQFSwIkv9LyldJpgry2_cdpLbfsVyldS5Pmwd_OnX277w6igoU4qWd3RF4UDYLthCngbzX1AiSt5iAhLXMd_ghQaPJniZtFbBcvuF1ruzCu-zZS1r-OVzaTn-RgLda39EZWd0pmzkZl56dgBfhh7MjExxgkc3qJKR-gc")' }}></div>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-8">
                <div className="max-w-[1400px] mx-auto w-full flex flex-col gap-6">

                    {/* Top Controls Row (Mobile friendly adjustments) */}
                    <div className="flex flex-wrap justify-end gap-x-3 gap-y-2 mb-2">
                        {isClosed && (
                            <div className="px-3 py-1 bg-red-500/10 border border-red-500/20 text-red-500 rounded-lg text-xs font-bold flex items-center gap-1.5 animate-in fade-in zoom-in duration-300">
                                <span className="material-symbols-outlined text-[14px]">lock</span>
                                <span className="hidden sm:inline">Locked</span>
                            </div>
                        )}
                        <div className="flex items-center bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg p-1">
                            <button onClick={() => navigateMonth('prev')} aria-label="Previous Month" className="p-1 hover:bg-[var(--color-surface-border)]/50 rounded-md transition-colors">
                                <span className="material-symbols-outlined text-[16px]">chevron_left</span>
                            </button>
                            <div className="relative">
                                <button
                                    onClick={() => setShowDatePicker(!showDatePicker)}
                                    className="px-3 py-1 text-xs font-bold text-[var(--color-text-main)] flex items-center gap-2 min-w-[120px] justify-center"
                                >
                                    <span className="material-symbols-outlined text-[16px]">calendar_today</span>
                                    {getMonthName(selectedDate)}
                                </button>
                                {showDatePicker && (
                                    <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl shadow-xl p-2 w-48 z-50 grid grid-cols-2 gap-1">
                                        {Array.from({ length: 12 }).map((_, i) => {
                                            const d = new Date(selectedDate.getFullYear(), i, 1);
                                            return (
                                                <button
                                                    key={i}
                                                    onClick={() => {
                                                        setSelectedDate(d);
                                                        setShowDatePicker(false);
                                                    }}
                                                    className={`px-2 py-1.5 text-xs font-bold rounded-lg transition-colors ${i === selectedDate.getMonth()
                                                        ? 'bg-primary text-white'
                                                        : 'hover:bg-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                                        } `}
                                                >
                                                    {d.toLocaleDateString('en-US', { month: 'short' })}
                                                </button>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                            <button onClick={() => navigateMonth('next')} aria-label="Next Month" className="p-1 hover:bg-[var(--color-surface-border)]/50 rounded-md transition-colors">
                                <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                            </button>
                        </div>
                        <button className="size-8 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg flex items-center justify-center text-[var(--color-text-main)]">
                            <span className="material-symbols-outlined text-[18px]">tune</span>
                        </button>
                        <button
                            onClick={() => setShowCloseWizard(true)}
                            className={`px-3 py-1 border rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ml-2 ${isClosed
                                ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 border-emerald-500/30'
                                : isDraft
                                    ? 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-500 border-blue-500/30'
                                    : isPreCloseWindow
                                        ? 'bg-purple-500/10 hover:bg-purple-500/20 text-purple-500 border-purple-500/30'
                                        : 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-500 border-amber-500/30'
                                }`}
                        >
                            <span className="material-symbols-outlined text-[16px]">
                                {isClosed ? 'policy' : isDraft ? 'play_circle' : isPreCloseWindow ? 'hourglass_top' : 'lock_clock'}
                            </span>
                            {isClosed ? 'Review Closed Month' : isDraft ? 'Resume Month End' : isPreCloseWindow ? 'Prepare Month End' : 'Close Month'}
                        </button>
                        {closeDateProblem && (
                            <div className="basis-full">
                                <p role="status" className="ml-auto max-w-64 text-right text-xs text-[var(--color-text-muted)] sm:max-w-none">
                                    {closeDateProblem}
                                </p>
                            </div>
                        )}
                    </div>

                    {showCloseWizard && (
                        <MonthEndWizard
                            month={selectedDate}
                            onClose={() => setShowCloseWizard(false)}
                        />
                    )}

                    {/* Top Stats Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <div className="p-5 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-sm text-[var(--color-text-muted)]">Net Worth</p>
                                <span className="material-symbols-outlined text-primary/50">account_balance</span>
                            </div>
                            <h3 className="text-2xl font-bold text-[var(--color-text-main)] mb-1">${netWorth.toLocaleString()}</h3>
                            <p className="text-xs font-bold text-emerald-500 flex items-center gap-1"><span className="material-symbols-outlined text-[12px]">trending_up</span> Live Estimate</p>
                        </div>
                        <div className="p-5 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-sm text-[var(--color-text-muted)]">{getMonthName(selectedDate)} Budget</p>
                                <span className="material-symbols-outlined text-purple-400/50">pie_chart</span>
                            </div>
                            <h3 className="text-2xl font-bold text-[var(--color-text-main)] mb-3">${totalSpent.toLocaleString()} <span className="text-lg font-normal text-[var(--color-text-muted)]">/ ${totalBudgetLimit.toLocaleString()}</span></h3>
                            <div className="h-1.5 w-full bg-[var(--color-surface-border)] rounded-full overflow-hidden">
                                <div className="h-full bg-gradient-to-r from-primary to-purple-400 rounded-full" style={{ width: `${Math.min(budgetPercent, 100)}% ` }}></div>
                            </div>
                        </div>
                        <div className="p-5 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative">
                            <div className="flex justify-between items-start mb-2">
                                <p className="text-sm text-[var(--color-text-muted)]">Goal Progress</p>
                                <span className="material-symbols-outlined text-pink-400/50">flag</span>
                            </div>
                            <h3 className="text-2xl font-bold text-[var(--color-text-main)] mb-1">{goalProgress.labelPercent}%</h3>
                            <p className="text-xs text-[var(--color-text-muted)]">Across {goalProgress.includedGoals} active {goalProgress.includedGoals === 1 ? 'goal' : 'goals'}</p>
                        </div>
                    </div>

                    {/* Behavioral Insight Banner */}
                    <div className="p-4 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex items-start gap-4 shadow-sm relative">
                        <div className="size-10 rounded-full bg-primary/10 flex items-center justify-center text-primary flex-shrink-0">
                            <span className="material-symbols-outlined">psychology</span>
                        </div>
                        <div className="flex-1">
                            <h4 className="font-bold text-sm text-[var(--color-text-main)] mb-0.5">Behavioral Insight</h4>
                            <p className="text-xs text-[var(--color-text-muted)]">
                                {budgetPercent > 90
                                    ? `Careful! You've used ${budgetPercent}% of your monthly budget. specific categories might need attention.`
                                    : goals.length > 0 && goals.some(g => g.savedAmount >= g.targetAmount)
                                        ? `Great job! You've successfully reached a savings goal. Consider allocating surplus to debt!`
                                        : `You've stuck to your budget well this month (${budgetPercent}% used). Keep up the consistency!`}
                            </p >
                        </div >
                        <button className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] absolute top-4 right-4"><span className="material-symbols-outlined text-[16px]">close</span></button>
                    </div >

                    {/* Main Feature Grid */}
                    < div className="grid grid-cols-1 lg:grid-cols-2 gap-6" >

                        {/* Budgeting Card */}
                        < div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col h-full" >
                            <div className="flex justify-between items-start mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="size-10 rounded-lg bg-blue-500/10 text-blue-500 flex items-center justify-center"><span className="material-symbols-outlined">account_balance_wallet</span></div>
                                    <div>
                                        <h3 className="font-bold text-base text-[var(--color-text-main)]">Budgeting</h3>
                                        <p className="text-xs text-[var(--color-text-muted)]">{getMonthName(selectedDate)}</p>
                                    </div>
                                </div>
                                <Link to="/budget" className="text-primary text-xs font-bold hover:underline">Manage Budgets</Link>
                            </div>

                            <div className="flex flex-col md:flex-row items-center gap-8 mt-4 flex-1">
                                <div className="flex-1 space-y-4 w-full">
                                    <div>
                                        <p className="text-xs text-[var(--color-text-muted)] mb-1">Remaining to Spend</p>
                                        <h2 className="text-3xl font-bold text-[var(--color-text-main)]">${(totalBudgetLimit - totalSpent).toLocaleString()}</h2>
                                        <div className="flex items-center gap-1 text-[10px] font-bold text-emerald-500 mt-1">
                                            <span className="material-symbols-outlined text-[12px]">check_circle</span> {budgetPercent < 90 ? 'On Track' : 'Watch Spending'}
                                        </div>
                                    </div>
                                    <div className="flex gap-3 pt-4">
                                        <button className="flex-1 py-2 rounded-lg bg-[var(--color-surface-border)]/10 border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] flex items-center justify-center gap-2 hover:bg-[var(--color-surface-border)]/20 transition-colors">
                                            <span className="material-symbols-outlined text-[16px]">analytics</span> Transaction Impact
                                        </button>
                                        <Link to="/budget" className="flex-1 py-2 rounded-lg bg-[var(--color-surface-border)]/10 border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] flex items-center justify-center gap-2 hover:bg-[var(--color-surface-border)]/20 transition-colors">
                                            <span className="material-symbols-outlined text-[16px]">edit</span> Edit Budgets
                                        </Link>
                                    </div>
                                </div>

                                <div className="relative size-32 flex items-center justify-center flex-shrink-0">
                                    <div className="absolute inset-0 rounded-full border-8 border-[var(--color-surface-border)] opacity-30"></div>
                                    <div className="absolute inset-0 rounded-full" style={{ background: `conic-gradient(var(--color-primary) 0% ${budgetPercent}%, transparent ${budgetPercent}% 100%)`, mask: 'radial-gradient(farthest-side, transparent calc(100% - 8px), #fff calc(100% - 8px))', WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 8px), #fff calc(100% - 8px))' }}></div>

                                    <div className="flex flex-col items-center">
                                        <span className="text-2xl font-bold text-[var(--color-text-main)]">{budgetPercent}%</span>
                                        <span className="text-[10px] text-[var(--color-text-muted)]">Used</span>
                                    </div>
                                </div>
                            </div>
                        </div >

                        {/* Financial Goals Card */}
                        < div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col h-full" >
                            <div className="flex justify-between items-start mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="size-10 rounded-lg bg-pink-500/10 text-pink-500 flex items-center justify-center"><span className="material-symbols-outlined">trophy</span></div>
                                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Financial Goals</h3>
                                </div>
                                <button className="size-6 rounded-full bg-primary flex items-center justify-center text-white hover:bg-primary-dark transition-colors">
                                    <span className="material-symbols-outlined text-[16px]">add</span>
                                </button>
                            </div>

                            <div className="space-y-6 flex-1">
                                {goals.slice(0, 2).map(goal => {
                                    const percent = goal.targetAmount == null ? 0 : Math.min(100, Math.round((goal.savedAmount / goal.targetAmount) * 100));
                                    const fill = goalProgressFill(goal.color, 'var(--color-primary)');
                                    return (
                                        <div key={goal.id}>
                                            <div className="flex justify-between text-xs font-bold mb-1.5">
                                                <span className="text-[var(--color-text-main)]">{goal.name}</span>
                                                <span style={{ color: goal.color }}>{percent}%</span>
                                            </div>
                                            <div className="h-2 w-full bg-[var(--color-surface-border)] rounded-full overflow-hidden mb-1">
                                                <div className={`h-full rounded-full ${fill.className ?? ''}`} style={{ width: `${percent}%`, backgroundColor: fill.backgroundColor }}></div>
                                            </div>
                                            <div className="flex justify-between text-[10px] text-[var(--color-text-muted)]">
                                                <span><span className="whitespace-nowrap">{formatBudgetCurrency(goal.savedAmount)}</span> / <span className="whitespace-nowrap">{formatBudgetCurrency(goal.targetAmount ?? 0)}</span></span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            <Link to="/debt" className="w-full mt-6 py-3 border border-dashed border-[var(--color-surface-border)] rounded-xl text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-surface-border)]/20 transition-colors flex items-center justify-center gap-2">
                                <span className="material-symbols-outlined text-[16px]">trending_down</span> Run Debt Simulator
                            </Link>
                        </div >
                    </div >

                    {/* Bottom Grid: Debt & Allocator & Sinking Funds */}
                    < div className="grid grid-cols-1 lg:grid-cols-2 gap-6" >
                        {/* Debt Column */}
                        < div className="space-y-6" >
                            {/* Debt Management */}
                            < div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]" >
                                <div className="flex justify-between items-center mb-6">
                                    <div className="flex items-center gap-3">
                                        <div className="size-10 rounded-lg bg-red-500/10 text-red-500 flex items-center justify-center"><span className="material-symbols-outlined">trending_down</span></div>
                                        <h3 className="font-bold text-base text-[var(--color-text-main)]">Debt Management</h3>
                                    </div>
                                </div>

                                <div className="mb-6">
                                    <p className="text-[10px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider mb-1">Total Debt Balance</p>
                                    <div className="flex justify-between items-end">
                                        <h2 className="text-2xl font-bold text-[var(--color-text-main)]">${totalLiabilities.toLocaleString()}</h2>
                                        <span className="px-2 py-1 rounded bg-emerald-500/10 text-emerald-500 text-[10px] font-bold capitalize">{debtStrategy} Method</span>
                                    </div>
                                </div>

                                <div className="flex items-end gap-3 h-24 mb-6 px-4">
                                    <div className="flex-1 bg-[var(--color-surface-border)]/30 rounded-t-lg h-[60%]"></div>
                                    <div className="flex-1 bg-[var(--color-surface-border)]/50 rounded-t-lg h-[40%]"></div>
                                    <div className="flex-1 bg-[var(--color-surface-border)] rounded-t-lg h-[30%]"></div>
                                    <div className="flex-1 bg-primary rounded-t-lg h-[20%] relative group">
                                        <div className="absolute -top-6 left-1/2 -translate-x-1/2 bg-primary text-white text-[9px] px-1.5 py-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">Focus</div>
                                    </div>
                                </div>

                                <div className="grid grid-cols-2 gap-3">
                                    <Link to="/debt" className="flex items-center justify-center py-2 bg-[var(--color-surface-border)]/10 text-[var(--color-text-main)] text-xs font-bold rounded-lg hover:bg-[var(--color-surface-border)]/20 transition-colors">Payoff Calc</Link>
                                    <Link to="/debt" className="flex items-center justify-center py-2 bg-[var(--color-surface-border)]/10 text-[var(--color-text-main)] text-xs font-bold rounded-lg hover:bg-[var(--color-surface-border)]/20 transition-colors">Strategy</Link>
                                </div>
                            </div >

                            {/* Loan Allocator */}
                            < LoanAllocator />
                        </div >

                        {/* Sinking Funds */}
                        < div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]" >
                            <div className="flex justify-between items-center mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="size-10 rounded-lg bg-teal-500/10 text-teal-500 flex items-center justify-center"><span className="material-symbols-outlined">savings</span></div>
                                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Sinking Funds</h3>
                                </div>
                                <Link to="/sinking-funds" className="text-xs font-bold text-primary hover:underline">View All Funds</Link>
                            </div>

                            <div className="space-y-4">
                                {/* Sinking Funds Section */}
                                <div className="col-span-1 lg:col-span-2">
                                    <SinkingFundsList />
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </main>
        </>
    );
};

export default PlanningScreen;
