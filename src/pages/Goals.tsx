import React, { useState, useMemo, useRef, useEffect } from 'react';

import { useFinance } from '../context/FinanceContext';
import { Goal } from '../types';
import GoalContributionModal from '../components/GoalContributionModal';
import GoalDeleteModal from '../components/GoalDeleteModal';
import GoalPlanSummary from '../components/GoalPlanSummary';
import { goalPlan, aggregateGoalPlan } from '../utils/goalPlan';
import { combinedGoalProgress, goalProgressFill } from '../utils/goalProgress';
import { useNavigate } from 'react-router-dom';
import { formatBudgetCurrency as formatCurrency } from '../utils/currency';

const GoalsScreen: React.FC = () => {
    const navigate = useNavigate();
    const { goals, addGoal, contributeToGoal } = useFinance();
    const [fundingGoalId, setFundingGoalId] = useState<string | null>(null);
    const [deletingGoalId, setDeletingGoalId] = useState<string | null>(null);
    const deletingGoal = goals.find(goal => goal.id === deletingGoalId);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');

    const filteredGoals = useMemo(() =>
        goals.filter(g => g.name.toLowerCase().includes(searchQuery.toLowerCase())),
        [goals, searchQuery]
    );

    const aiTip = useMemo(() => {
        if (goals.length === 0) return "Create your first goal to start your financial journey!";
        const totalSaved = goals.reduce((acc, g) => acc + g.savedAmount, 0);
        const totalTarget = goals.reduce((acc, g) => acc + g.targetAmount, 0);
        const vel = totalTarget > 0 ? (totalSaved / totalTarget) * 100 : 0;

        if (vel < 10) return "You're just getting started. Increasing monthly contributions by even $50 can shave months off your timeline.";
        if (vel > 80) return "You're in the home stretch! Keep this momentum going to cross the finish line.";
        return "Consistent contributions are key. You're making steady progress!";
    }, [goals]);

    const planCommandId = useRef(crypto.randomUUID());
    const createGoalId = useRef(crypto.randomUUID());
    const [isCommitting, setIsCommitting] = useState(false);
    // What-if preview
    const [whatIfSavingsRate, setWhatIfSavingsRate] = useState(0); // Extra monthly savings
    const [whatIfOneTime, setWhatIfOneTime] = useState(0); // One-time contribution

    // Active Goal or Default to First
    const activeGoal = useMemo(() =>
        goals.find(g => g.id === selectedGoalId) || goals[0],
        [goals, selectedGoalId]);

    // Derived Calculations for Simulator
    const projectedCompletionDate = useMemo(() => activeGoal ? goalPlan({ ...activeGoal,
        savedAmount: activeGoal.savedAmount + whatIfOneTime,
        monthlyContribution: (activeGoal.monthlyContribution || 0) + whatIfSavingsRate
    }).completionDate : null, [activeGoal, whatIfSavingsRate, whatIfOneTime]);
    const originalCompletionDate = useMemo(() => activeGoal ? goalPlan(activeGoal).completionDate : null, [activeGoal]);

    // Contributions land in monthly chunks, so the final month overshoots the
    // target — that overshoot is the cash left over the day the goal completes.
    const projectedSurplus = useMemo(() => {
        if (!activeGoal || activeGoal.targetAmount <= 0) return null;
        const remaining = activeGoal.targetAmount - activeGoal.savedAmount - whatIfOneTime;
        if (remaining <= 0) return -remaining;
        const monthlyRate = (activeGoal.monthlyContribution || 0) + whatIfSavingsRate;
        if (monthlyRate <= 0) return null; // goal never completes
        return Math.ceil(remaining / monthlyRate) * monthlyRate - remaining;
    }, [activeGoal, whatIfSavingsRate, whatIfOneTime]);

    // Create Goal Form State
    const [newGoal, setNewGoal] = useState<Partial<Goal>>({
        name: '',
        targetAmount: 0,
        type: 'short-term',
        monthlyContribution: 0,
        color: '#a855f7'
    });

    // In flight while the goal write is awaited. Without this the modal stays
    // open across the round-trip with a live button, so a second click creates
    // a second goal — see BL-O88.
    const [isCreating, setIsCreating] = useState(false);

    const handleCreateGoal = async () => {
        if (isCreating) return;
        if (newGoal.name && newGoal.targetAmount) {
            setIsCreating(true);
            try {
            const created = await addGoal({
                ...newGoal as Goal,
                // Explicit values LAST. A new goal always gets a fresh id and a
                // zero balance, and with the spread last those were whatever the
                // form happened to hold. It works today only because the form
                // state carries neither field — add a "starting amount" box and
                // it would silently overwrite both. strict:true caught it.
                id: createGoalId.current,
                savedAmount: 0
            });
            // addGoal never throws and has already toasted the failure. Bail
            // before the reset so a refused write doesn't destroy the typed goal
            // — the modal stays open and the user can retry.
            if (!created) return;

            createGoalId.current = crypto.randomUUID();
            setShowCreateModal(false);
            setNewGoal({ name: '', targetAmount: 0, type: 'short-term', monthlyContribution: 0, color: '#a855f7' });
            } finally {
                setIsCreating(false);
            }
        }
    };

    const totalTarget = goals.reduce((acc, g) => acc + g.targetAmount, 0);
    const displayedTarget = goals.reduce((acc, g) => acc + (g.targetAmount ?? 0), 0);
    const totalSaved = goals.reduce((acc, g) => acc + g.savedAmount, 0);
    const goalProgress = combinedGoalProgress(goals);
    const aggregatePlan = aggregateGoalPlan(goals);
    const totalMonthly = aggregatePlan.monthlyPlan;
    const completionMonths = aggregatePlan.monthsToComplete;

    const hour = new Date().getHours();
    const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

    // Helper for SVG Chart Path
    const generateChartPath = (width: number, height: number, progress: number) => {
        // Simple quadratic bezier curve
        const startY = height;
        const endY = height * (1 - progress);
        const controlX = width * 0.5;
        const controlY = height; // pulls the curve down for an easing effect
        return `M0,${startY} Q${controlX},${controlY} ${width},${endY}`;
    };

    // Simulator State
    const [showSimulator, setShowSimulator] = useState(false);

    useEffect(() => {
        setWhatIfSavingsRate(0);
        setWhatIfOneTime(0);
        planCommandId.current = crypto.randomUUID();
    }, [activeGoal?.id, showSimulator]);

    // The simulator belongs to one goal. When that goal is deleted, it closes
    // and does not go on with another goal.
    useEffect(() => {
        if (showSimulator && !goals.some(goal => goal.id === selectedGoalId)) setShowSimulator(false);
    }, [goals, selectedGoalId, showSimulator]);

    const commitPlan = async () => {
        if (!activeGoal || isCommitting) return;
        setIsCommitting(true);
        try {
            if ((await contributeToGoal(activeGoal.id, whatIfOneTime, planCommandId.current, whatIfSavingsRate)).ok) {
                setShowSimulator(false);
            }
        } finally { setIsCommitting(false); }
    };

    // The visible axis spans 18 months. No contribution means a flat projection.
    const getChartPoints = (isNewScenario: boolean) => {
        if (!activeGoal || activeGoal.targetAmount <= 0) return 'M0,160 L300,160';
        const monthly = (activeGoal.monthlyContribution || 0) + (isNewScenario ? whatIfSavingsRate : 0);
        const saved = activeGoal.savedAmount + (isNewScenario ? whatIfOneTime : 0);
        const y = (amount: number) => 160 - Math.min(1, Math.max(0, amount / activeGoal.targetAmount)) * 120;
        const months = monthly > 0 ? Math.min(18, Math.max(0, activeGoal.targetAmount - saved) / monthly) : 18;
        return `M0,${y(saved)} L${months / 18 * 300},${y(saved + monthly * months)} L300,${y(saved + monthly * 18)}`;
    };
    return (
        <>

            {fundingGoalId && goals.find(goal => goal.id === fundingGoalId) && <GoalContributionModal key={fundingGoalId} goal={goals.find(goal => goal.id === fundingGoalId)!} onClose={() => setFundingGoalId(null)} />}
            {deletingGoal && <GoalDeleteModal key={deletingGoal.id} goal={deletingGoal} onClose={() => setDeletingGoalId(null)} />}
            {/* Header */}
            <header className="flex flex-wrap gap-4 items-center justify-between px-4 sm:px-8 py-6 z-10 border-b border-[var(--color-surface-border)] bg-white dark:bg-[#0f0a15] transition-colors duration-300">
                <div className="flex items-center gap-4">
                    <span className="text-[var(--color-text-muted)] text-sm">Dashboard / Goal Tracking</span>
                </div>
                <div className="flex items-center gap-4">
                    <div className="relative">
                        <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] text-[18px]">search</span>
                        <input
                            type="text"
                            placeholder="Search goals..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-lg pl-9 pr-4 py-2 text-sm text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:border-primary outline-none w-56 sm:w-64 transition-colors"
                        />
                    </div>
                    <button disabled aria-label="Notifications unavailable" title="Notifications are not available" className="size-9 rounded-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-primary dark:hover:text-white transition-colors">
                        <span className="material-symbols-outlined text-[18px]">notifications</span>
                    </button>
                </div>
            </header>

            <main className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-8">
                <div className="max-w-[1600px] mx-auto flex flex-col gap-8">

                    {/* Title Row */}
                    <div className="flex flex-wrap gap-4 justify-between items-end">
                        <div>
                            <h1 className="text-3xl font-bold text-[var(--color-text-main)] mb-2">{greeting}</h1>
                            <p className="text-[var(--color-text-muted)]">You are <span className="text-primary font-bold">{goalProgress.labelPercent}%</span> of the way to your <span className="text-[var(--color-text-main)] font-bold whitespace-nowrap">{formatCurrency(displayedTarget)}</span> total goal.</p>
                        </div>
                        <button
                            onClick={() => setShowCreateModal(true)}
                            className="bg-primary hover:bg-primary-dark text-white px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition-colors shadow-lg shadow-purple-500/20"
                        >
                            <span className="material-symbols-outlined text-[20px]">add</span> Create New Goal
                        </button>
                    </div>

                    {/* Top Stats Cards */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {/* Total Goal Valuation */}
                        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden group shadow-sm dark:shadow-none transition-colors">
                            <div className="absolute right-4 top-1/2 -translate-y-1/2 opacity-5 scale-125 transition-transform group-hover:scale-150">
                                <span className="material-symbols-outlined text-[80px] text-[var(--color-text-main)]">savings</span>
                            </div>
                            <p className="text-xs text-[var(--color-text-muted)] mb-1">Total Goal Valuation</p>
                            <h2 className="text-2xl font-bold text-[var(--color-text-main)] mb-0 whitespace-nowrap">{formatCurrency(displayedTarget)}</h2>
                        </div>

                        {/* Total Saved */}
                        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden shadow-sm dark:shadow-none transition-colors">
                            <div className="flex justify-between items-start mb-1">
                                <p className="text-xs text-[var(--color-text-muted)]">Total Saved</p>
                                <span className="bg-[#0bda73]/10 text-[#059669] dark:text-[#0bda73] text-[10px] font-bold px-2 py-0.5 rounded border border-[#0bda73]/20">{goalProgress.labelPercent}% funded</span>
                            </div>
                            <h2 className="text-2xl font-bold text-[var(--color-text-main)] mb-4 flex flex-wrap items-baseline gap-x-2"><span className="whitespace-nowrap">{formatCurrency(totalSaved)}</span><span className="text-sm font-normal text-[var(--color-text-muted)] whitespace-nowrap">of {formatCurrency(displayedTarget)}</span></h2>
                            <div className="h-1.5 w-full bg-primary/5 dark:bg-white/5 rounded-full overflow-hidden">
                                <div className="h-full bg-[#059669] dark:bg-[#0bda73] rounded-full" style={{ width: `${goalProgress.widthPercent}%` }}></div>
                            </div>
                        </div>

                        {/* Velocity */}
                        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden shadow-sm dark:shadow-none transition-colors">
                            <div className="flex justify-between items-start mb-1">
                                <p className="text-xs text-[var(--color-text-muted)]">Velocity</p>
                                <span className="bg-[#0bda73]/10 text-[#059669] dark:text-[#0bda73] text-[10px] font-bold px-2 py-0.5 rounded border border-[#0bda73]/20">Active</span>
                            </div>
                            <h2 className="text-2xl font-bold text-[var(--color-text-main)] mb-1 flex flex-wrap items-baseline"><span className="whitespace-nowrap">+{formatCurrency(totalMonthly)}</span><span className="text-lg text-[var(--color-text-muted)]">/mo</span></h2>
                            <p className="text-[10px] text-[var(--color-text-muted)]">
                                {completionMonths !== null ? `Expected completion: ${completionMonths} months` : 'Set a monthly plan for every unfinished goal to estimate completion'}
                            </p>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">

                        {/* Left Col: Active Goals (8 cols) */}
                        <div className="xl:col-span-8 flex flex-col gap-6">
                            <div className="flex justify-between items-center">
                                <h3 className="text-lg font-bold text-[var(--color-text-main)]">Active Goals</h3>
                                <button onClick={() => setSearchQuery('')} className="text-xs font-bold text-[var(--color-text-muted)] hover:text-primary dark:hover:text-white transition-colors">View All</button>
                            </div>

                            <div className="flex flex-col gap-4">
                                {filteredGoals.length === 0 && (
                                    <div className="p-12 text-center border-2 border-dashed border-[var(--color-surface-border)] rounded-2xl">
                                        <p className="text-[var(--color-text-muted)]">No active goals found. Create one to get started!</p>
                                    </div>
                                )}
                                {filteredGoals.map(goal => {
                                    const percent = goal.targetAmount > 0 ? Math.min(100, (goal.savedAmount / goal.targetAmount) * 100) : 0;
                                    const fill = goalProgressFill(goal.color, '#a855f7');
                                    return (
                                        <div key={goal.id} className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] group hover:border-primary/50 dark:hover:border-primary/50 transition-colors relative overflow-hidden shadow-sm dark:shadow-none">
                                            <div className="flex justify-between items-start mb-6">
                                                <div className="flex items-center gap-4">
                                                    <div className={`size-12 rounded-xl flex items-center justify-center ${goal.color === '#a855f7' ? 'bg-purple-100 dark:bg-primary/10 text-primary dark:text-primary' : goal.color === '#0bda73' ? 'bg-emerald-100 dark:bg-[#0bda73]/10 text-[#059669] dark:text-[#0bda73]' : 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-500'}`}>
                                                        <span className="material-symbols-outlined text-[24px]">
                                                            {goal.name.toLowerCase().includes('home') ? 'home' : goal.name.toLowerCase().includes('vacation') ? 'flight' : 'savings'}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <h4 className="text-lg font-bold text-[var(--color-text-main)] leading-tight">{goal.name}</h4>
                                                        <p className="text-xs text-[var(--color-text-muted)]">Target: {goal.deadline || 'No Deadline'}</p>
                                                    </div>
                                                </div>
                                                <span className={`px-2 py-1 rounded border text-[10px] font-bold uppercase tracking-wider ${percent >= 100 ? 'bg-emerald-100 dark:bg-[#0bda73]/10 border-emerald-200 dark:border-[#0bda73]/20 text-[#059669] dark:text-[#0bda73]' : 'bg-orange-100 dark:bg-orange-500/10 border-orange-200 dark:border-orange-500/20 text-orange-600 dark:text-orange-500'}`}>
                                                    {percent >= 100 ? 'Completed' : 'In Progress'}
                                                </span>
                                            </div>

                                            <div className="flex flex-wrap gap-2 justify-between items-end mb-2">
                                                <span className="text-2xl font-bold text-[var(--color-text-main)] whitespace-nowrap">{formatCurrency(goal.savedAmount)}</span>
                                                <span className="text-xs text-[var(--color-text-muted)] whitespace-nowrap">Goal: {formatCurrency(goal.targetAmount ?? 0)}</span>
                                            </div>

                                            <div className="h-2 w-full bg-primary/5 dark:bg-[var(--color-background-dark)] rounded-full overflow-hidden mb-6">
                                                <div className={`h-full rounded-full transition-all duration-500 ${fill.className ?? ''}`} style={{ width: `${percent}%`, backgroundColor: fill.backgroundColor }}></div>
                                            </div>

                                            <GoalPlanSummary goal={goal} />
                                            <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-[var(--color-surface-border)]">
                                                <div className="flex items-center gap-2 text-[var(--color-text-muted)] text-xs">
                                                    <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                                                    Earmarked bank cash
                                                </div>
                                                <div className="flex items-center gap-4">
                                                    <button onClick={() => setDeletingGoalId(goal.id)} aria-label={`Delete ${goal.name}`} className="text-xs font-bold text-[var(--color-text-muted)] hover:text-red-500 transition-colors">
                                                        Delete
                                                    </button>
                                                    <button onClick={() => setFundingGoalId(goal.id)} className="text-xs font-bold text-primary hover:text-primary-dark flex items-center gap-1 transition-colors">
                                                        Add Funds <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Right Col: Widgets (4 cols) */}
                        <div className="xl:col-span-4 flex flex-col gap-6">

                            {/* Purple AI Insight */}
                            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden shadow-sm dark:shadow-none transition-colors">
                                <div className="absolute top-0 right-0 p-4">
                                    <span className="material-symbols-outlined text-primary/10 dark:text-white/5 text-[80px]">auto_awesome</span>
                                </div>
                                <div className="flex items-center gap-2 mb-4 relative z-10">
                                    <span className="material-symbols-outlined text-primary dark:text-primary text-[20px]">auto_awesome</span>
                                    <h4 className="font-bold text-[var(--color-text-main)]">Purple AI Tip</h4>
                                </div>
                                <p className="text-sm text-[var(--color-text-muted)] leading-relaxed mb-6 relative z-10">
                                    {aiTip}
                                </p>
                                <button onClick={() => void navigate('/subscriptions')} className="w-full py-3 bg-slate-50 dark:bg-white/5 hover:bg-slate-100 dark:hover:bg-white/10 border border-[var(--color-surface-border)] text-[var(--color-text-main)] rounded-xl text-xs font-bold transition-colors relative z-10">
                                    Check Subscriptions
                                </button>
                            </div>

                            {/* Trajectory Projection */}
                            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-sm dark:shadow-none transition-colors">
                                <h4 className="font-bold text-[var(--color-text-main)] mb-6">Trajectory Projection</h4>
                                <div className="relative h-40 w-full mb-4">
                                    {/* Chart - Dynamic SVG based on generic progress */}
                                    <div className="absolute bottom-0 left-0 w-full h-full flex items-end px-2">
                                        <svg className="w-full h-full overflow-visible">
                                            {/* Grid lines */}
                                            <line x1="0" y1="100%" x2="100%" y2="100%" stroke="var(--color-surface-border)" strokeWidth="1" strokeDasharray="4 4" opacity="0.5" />
                                            <line x1="0" y1="50%" x2="100%" y2="50%" stroke="var(--color-surface-border)" strokeWidth="1" strokeDasharray="4 4" opacity="0.5" />
                                            <line x1="0" y1="0%" x2="100%" y2="0%" stroke="var(--color-surface-border)" strokeWidth="1" strokeDasharray="4 4" opacity="0.5" />

                                            {/* Path */}
                                            <path
                                                d={`M0,160 Q150,${160 - (totalSaved / totalTarget || 0) * 120} 300,${totalSaved / totalTarget >= 1 ? 40 : 160 - (totalSaved / totalTarget || 0) * 120}`}
                                                fill="none"
                                                stroke="var(--color-primary)"
                                                strokeWidth="3"
                                            />

                                            {/* Current Point */}
                                            <circle cx="0" cy="160" r="4" fill="var(--color-primary)" />
                                            {totalTarget > 0 && (
                                                <circle
                                                    cx={Math.min(300, 300 * (totalSaved / totalTarget))}
                                                    cy={160 - Math.min(1, totalSaved / totalTarget) * 120}
                                                    r="4"
                                                    fill="var(--color-primary)"
                                                    stroke="var(--color-background-surface)"
                                                    strokeWidth="2"
                                                />
                                            )}
                                        </svg>

                                        <div className="absolute top-[30px] left-[10px]">
                                            <span className="bg-primary text-white text-[10px] font-bold px-2 py-1 rounded">Overall Progress</span>
                                        </div>
                                    </div>
                                </div>
                                <div className="flex justify-between items-center text-[10px] text-[var(--color-text-muted)] font-bold uppercase tracking-wider">
                                    <div className="flex items-center gap-2"><div className="size-2 rounded-full bg-primary"></div> Current Status</div>
                                    <div className="flex items-center gap-2"><div className="size-2 rounded-full border border-[var(--color-text-muted)]"></div> Target</div>
                                </div>
                            </div>

                            <button disabled={isCommitting}
                                onClick={() => { setSelectedGoalId(activeGoal?.id ?? null); setShowSimulator(true); }}
                                className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex justify-between items-center group cursor-pointer hover:border-primary transition-all shadow-sm dark:shadow-none"
                            >
                                <div>
                                    <h4 className="font-bold text-[var(--color-text-main)] mb-1">"What-If" Simulator</h4>
                                    <span className="bg-purple-100 dark:bg-primary/10 text-primary dark:text-primary text-[10px] font-bold px-2 py-0.5 rounded border border-purple-200 dark:border-primary/20">Beta</span>
                                </div>
                                <span className="material-symbols-outlined text-[var(--color-text-muted)] group-hover:text-primary dark:group-hover:text-white transition-colors">arrow_forward_ios</span>
                            </button>

                        </div>
                    </div>

                </div>
            </main>

            {/* Create Modal */}
            {showCreateModal && (
                <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
                    <div className="bg-[var(--color-background-surface)] w-full max-w-lg rounded-2xl border border-[var(--color-surface-border)] shadow-2xl p-8 animate-fade-in relative transition-colors">
                        <div className="flex justify-between items-center mb-6">
                            <h2 className="text-xl font-bold text-[var(--color-text-main)]">Create New Goal</h2>
                            <button disabled={isCreating} onClick={() => setShowCreateModal(false)}><span className="material-symbols-outlined text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors">close</span></button>
                        </div>

                        <div className="space-y-6 mb-8">
                            <div>
                                <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Goal Name</label>
                                <input
                                    type="text"
                                    placeholder="e.g., Dream Home, Hawaii Trip"
                                    className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] focus:border-primary outline-none transition-colors"
                                    value={newGoal.name}
                                    onChange={e => setNewGoal({ ...newGoal, name: e.target.value })}
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Total Amount</label>
                                    <div className="relative">
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            aria-label="Goal target amount"
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-8 py-3 text-[var(--color-text-main)] focus:border-primary outline-none transition-colors"
                                            value={newGoal.targetAmount}
                                            onChange={e => setNewGoal({ ...newGoal, targetAmount: Number(e.target.value) })}
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Type</label>
                                    <select
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-3 py-3 text-[var(--color-text-main)] focus:border-primary outline-none transition-colors appearance-none"
                                        value={newGoal.type}
                                        onChange={e => setNewGoal({ ...newGoal, type: e.target.value as any })}
                                    >
                                        <option value="short-term">Short Term ({'<'} 1yr)</option>
                                        <option value="long-term">Long Term ({'>'} 1yr)</option>
                                    </select>
                                </div>
                            </div>

                            <label className="block text-xs font-bold">Target date (optional)
                                <input aria-label="Target date" type="date" value={newGoal.deadline || ''} onChange={e => setNewGoal({ ...newGoal, deadline: e.target.value })} className="block w-full border rounded-xl p-3 bg-transparent" />
                            </label>
                            <div>
                                <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Monthly Contribution</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                    <input
                                        type="number"
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-8 py-3 text-[var(--color-text-main)] focus:border-primary outline-none transition-colors"
                                        aria-label="Monthly contribution" min="0" step="0.01" value={newGoal.monthlyContribution}
                                        onChange={e => setNewGoal({ ...newGoal, monthlyContribution: Number(e.target.value) })}
                                    />
                                </div>
                            </div>
                        </div>

                        <GoalPlanSummary goal={{ targetAmount: newGoal.targetAmount || 0, savedAmount: 0, monthlyContribution: newGoal.monthlyContribution, deadline: newGoal.deadline }} />
                        <button
                            onClick={handleCreateGoal}
                            disabled={isCreating}
                            className="w-full bg-primary hover:bg-primary-dark text-white py-4 rounded-xl font-bold flex items-center justify-center gap-2 transition-colors shadow-lg shadow-purple-500/25 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isCreating ? 'Saving…' : 'Start Tracking Goal'} <span className="material-symbols-outlined">rocket_launch</span>
                        </button>
                    </div>
                </div>
            )}

            {/* What-If Simulator Modal - FULL SCREEN OVERLAY */}
            {showSimulator && activeGoal && (
                <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-md p-4 sm:p-8 animate-fade-in">
                    <div className="w-full max-w-6xl h-full max-h-[95vh] flex flex-col relative">

                        {fundingGoalId && goals.find(goal => goal.id === fundingGoalId) && <GoalContributionModal key={fundingGoalId} goal={goals.find(goal => goal.id === fundingGoalId)!} onClose={() => setFundingGoalId(null)} />}
            {/* Header */}
                        <div className="flex justify-between items-start mb-6 z-10 shrink-0">
                            <div>
                                <h1 className="text-4xl font-bold text-[var(--color-text-main)] mb-2">What If? Simulator</h1>
                                <p className="text-[var(--color-text-muted)] text-sm">See how small changes accelerate your goals.</p>
                            </div>
                            <button disabled={isCommitting} onClick={() => setShowSimulator(false)} className="p-2 rounded-full hover:bg-white/10 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors"><span className="material-symbols-outlined text-3xl">close</span></button>
                        </div>

                        <div className="grid grid-cols-12 auto-rows-max gap-6 relative z-10 flex-1 min-h-0 overflow-y-auto pr-2 pb-2 custom-scrollbar">

                            {/* Top Row: Select & Stats */}
                            <div className="col-span-12 md:col-span-4 min-w-0 p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col justify-center">
                                <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase mb-3">Select Goal</label>
                                <div className="relative">
                                    <select
                                        value={selectedGoalId || ''}
                                        disabled={isCommitting} onChange={(e) => setSelectedGoalId(e.target.value)}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] font-bold appearance-none cursor-pointer hover:border-primary transition-colors focus:outline-none"
                                    >
                                        {goals.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                                    </select>
                                    <span className="material-symbols-outlined absolute right-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] pointer-events-none">expand_more</span>
                                </div>
                            </div>

                            <div className="col-span-12 md:col-span-4 min-w-0 p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden group">
                                <div className="absolute top-4 right-4 p-2 bg-white/5 rounded-lg text-[var(--color-text-muted)]">
                                    <span className="material-symbols-outlined text-[20px]">calendar_month</span>
                                </div>
                                <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-2">New Completion Date</p>
                                <div className="flex items-baseline gap-2">
                                    <h2 className="text-3xl font-bold text-[var(--color-text-main)] mb-2">{projectedCompletionDate ? projectedCompletionDate.toLocaleDateString('default', { month: 'short', year: 'numeric' }) : 'Never'}</h2>
                                    {originalCompletionDate && (
                                        <span className="text-xs text-[var(--color-text-muted)] line-through">{originalCompletionDate.toLocaleDateString('default', { month: 'short', year: 'numeric' })}</span>
                                    )}
                                </div>
                                {originalCompletionDate && projectedCompletionDate && projectedCompletionDate < originalCompletionDate && (
                                    <div className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#0bda73]/10 text-[#0bda73] text-xs font-bold border border-[#0bda73]/20">
                                        <span className="material-symbols-outlined text-[14px]">trending_down</span>
                                        {Math.round((originalCompletionDate.getTime() - projectedCompletionDate.getTime()) / (1000 * 60 * 60 * 24 * 30))} months sooner
                                    </div>
                                )}
                            </div>

                            <div className="col-span-12 md:col-span-4 min-w-0 p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden">
                                <div className="absolute top-4 right-4 p-2 bg-white/5 rounded-lg text-[var(--color-text-muted)]">
                                    <span className="material-symbols-outlined text-[20px]">savings</span>
                                </div>
                                <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-2">Projected Surplus</p>
                                <h2 className="text-2xl font-bold text-[var(--color-text-main)] mb-2 whitespace-nowrap">{projectedSurplus === null ? '—' : formatCurrency(projectedSurplus)}</h2>
                                <div className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#0bda73]/10 text-[#0bda73] text-xs font-bold border border-[#0bda73]/20">
                                    <span className="material-symbols-outlined text-[14px]">arrow_upward</span> Extra cash at goal
                                </div>
                            </div>

                            {/* Bottom Row: Variables & Chart */}
                            {/* Left Panel: Adjust Variables */}
                            <div className="col-span-12 md:col-span-4 min-w-0 p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col h-full">
                                <div className="flex items-center gap-3 mb-8">
                                    <span className="material-symbols-outlined text-primary">tune</span>
                                    <h3 className="text-xl font-bold text-[var(--color-text-main)]">Adjust Variables</h3>
                                </div>

                                <div className="space-y-8 flex-1">
                                    {/* Slider */}
                                    <div>
                                        <div className="flex flex-wrap gap-2 justify-between mb-4 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] p-4 rounded-xl border border-[var(--color-surface-border)]">
                                            <label className="text-sm font-bold text-[var(--color-text-main)]">Extra Monthly Savings</label>
                                            <span className="text-primary font-bold whitespace-nowrap">+{formatCurrency(whatIfSavingsRate)}/mo</span>
                                        </div>
                                        <div className="px-2">
                                            <input
                                                type="range" aria-label="Extra monthly savings" disabled={isCommitting}
                                                min="0" max="2000" step="50"
                                                value={whatIfSavingsRate}
                                                onChange={(e) => { setWhatIfSavingsRate(Number(e.target.value)); planCommandId.current = crypto.randomUUID(); }}
                                                className="w-full h-2 bg-[var(--color-surface-border)] rounded-lg appearance-none cursor-pointer accent-primary"
                                            />
                                            <div className="flex justify-between text-xs text-[var(--color-text-muted)] mt-3 font-bold">
                                                <span>$0</span>
                                                <span>$2,000</span>
                                            </div>
                                        </div>
                                    </div>

                                    {/* One-Time Input */}
                                    <div>
                                        <label className="text-sm font-bold text-[var(--color-text-main)] mb-3 block">One-Time Contribution</label>
                                        <div className="relative group">
                                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] font-bold group-focus-within:text-primary transition-colors">$</span>
                                            <input
                                                type="number"
                                                aria-label="One-time contribution" min="0" step="0.01" disabled={isCommitting} value={whatIfOneTime}
                                                onChange={(e) => { setWhatIfOneTime(Number(e.target.value)); planCommandId.current = crypto.randomUUID(); }}
                                                className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-8 pr-4 py-4 text-[var(--color-text-main)] font-bold text-lg focus:border-primary outline-none transition-all placeholder-slate-600"
                                                placeholder="0"
                                            />
                                        </div>
                                        <p className="text-xs text-[var(--color-text-muted)] mt-2 ml-1">Earmarks existing bank cash when you commit.</p>
                                    </div>

                                    {/* AI Toggle */}
                                    <div className="p-5 rounded-2xl bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] flex items-center justify-between">
                                        <div>
                                            <div className="flex items-center gap-2 mb-2">
                                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-gradient-to-r from-pink-500 to-primary text-white uppercase shadow-lg shadow-purple-500/20">Example scenario</span>
                                            </div>
                                            <p className="font-bold text-[var(--color-text-main)] text-sm mb-1">Try an extra $85 per month</p>
                                            <p className="text-xs text-[var(--color-text-muted)]">Preview only until you commit.</p>
                                        </div>
                                        <button
                                            disabled={isCommitting} aria-label="Preview extra 85 monthly" onClick={() => { setWhatIfSavingsRate(prev => prev === 85 ? 0 : 85); planCommandId.current = crypto.randomUUID(); }}
                                            className={`relative w-12 h-6 rounded-full transition-colors duration-300 ${whatIfSavingsRate === 85 ? 'bg-primary' : 'bg-[var(--color-surface-border)]'}`}
                                        >
                                            <div className={`absolute top-1 left-1 bg-white size-4 rounded-full shadow transition-transform duration-300 ${whatIfSavingsRate === 85 ? 'translate-x-6' : 'translate-x-0'}`}></div>
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Right Panel: Trajectory Chart */}
                            <div className="col-span-12 md:col-span-8 min-w-0 p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col h-full relative overflow-hidden">
                                {/* Chart Header */}
                                <div className="flex flex-wrap gap-4 justify-between items-start mb-8 relative z-10">
                                    <div>
                                        <h3 className="text-2xl font-bold text-white mb-1">Trajectory Comparison</h3>
                                        <p className="text-[var(--color-text-muted)] text-sm">Target: <span className="text-[var(--color-text-main)] font-bold whitespace-nowrap">{formatCurrency(activeGoal.targetAmount)}</span></p>
                                    </div>
                                    <div className="flex gap-6">
                                        <div className="flex items-center gap-2"><div className="size-3 rounded-full bg-[#334155]"></div> <span className="text-[var(--color-text-muted)] text-xs font-bold">Current Path</span></div>
                                        <div className="flex items-center gap-2"><div className="size-3 rounded-full bg-primary shadow-[0_0_10px_var(--color-primary)]"></div> <span className="text-white text-xs font-bold">New Scenario</span></div>
                                    </div>
                                </div>

                                <div className="flex-1 relative w-full z-10">
                                    <svg className="w-full h-full overflow-visible" preserveAspectRatio="none">
                                        {/* Grid Lines */}
                                        {[0.2, 0.4, 0.6, 0.8].map(p => (
                                            <line key={p} x1="0" y1={`${p * 100}%`} x2="100%" y2={`${p * 100}%`} stroke="#334155" strokeWidth="1" strokeDasharray="4 4" opacity="0.3" />
                                        ))}

                                        {/* Dashed Original Path */}
                                        <path d={getChartPoints(false)} fill="none" stroke="#334155" strokeWidth="3" strokeDasharray="8 8" />

                                        {/* Solid New Path with Glow */}
                                        <path d={getChartPoints(true)} fill="none" stroke="var(--color-primary)" strokeWidth="4" filter="url(#glow)" strokeLinecap="round" />

                                        {/* End Point Dot */}
                                        <circle cx="300" cy="40" r="6" fill="var(--color-background-surface)" stroke="var(--color-primary)" strokeWidth="3" />

                                        <defs>
                                            <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
                                                <feGaussianBlur stdDeviation="4" result="blur" />
                                                <feComposite in="SourceGraphic" in2="blur" operator="over" />
                                            </filter>
                                        </defs>
                                    </svg>
                                </div>

                                {/* Dates Axis */}
                                <div className="flex justify-between text-xs text-[var(--color-text-muted)] font-bold uppercase tracking-wider mt-6 border-t border-[var(--color-surface-border)] pt-4">
                                    <span>Today</span>
                                    <span>{new Date(new Date().setMonth(new Date().getMonth() + 6)).toLocaleDateString('default', { month: 'short', year: '2-digit' })}</span>
                                    <span>{new Date(new Date().setMonth(new Date().getMonth() + 12)).toLocaleDateString('default', { month: 'short', year: '2-digit' })}</span>
                                    <span>{new Date(new Date().setMonth(new Date().getMonth() + 18)).toLocaleDateString('default', { month: 'short', year: '2-digit' })}</span>
                                </div>

                                {/* Action Button */}
                                <div className="mt-8">
                                    <button
                                        onClick={commitPlan}
                                        disabled={isCommitting || whatIfOneTime + whatIfSavingsRate <= 0}
                                        className="w-full bg-primary hover:bg-primary-dark text-white py-4 rounded-xl font-bold flex items-center justify-center gap-2 transition-all transform active:scale-[0.98] shadow-lg shadow-purple-500/25"
                                    >
                                        <span className="material-symbols-outlined">check_circle</span> {isCommitting ? 'Saving…' : 'Commit to This Plan'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default GoalsScreen;
