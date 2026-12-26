import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';

import { useFinance } from '../context/FinanceContext';
import { formatLocalDateString, parseLocalDate } from '../utils/dateUtils';
import {
    Plus, Calendar, Target, Zap, MoreVertical, Search,
    ArrowUpRight, Pencil, Wallet, ChevronDown, Sparkles, Check, X
} from 'lucide-react';
import toast from 'react-hot-toast';
import { editedGoalMonthly, averageGoalContribution, goalPlan } from '../utils/goalPlan';
import { goalProgressFill } from '../utils/goalProgress';
import GoalContributionModal from '../components/GoalContributionModal';
import GoalDeleteModal from '../components/GoalDeleteModal';
import GoalPlanSummary from '../components/GoalPlanSummary';
import { Modal } from '../components/modals/Modal';

// --- TYPES ---
interface SinkingFund {
    id: string;
    name: string;
    icon: string;
    targetAmount: number;
    currentAmount: number;
    dueDate: Date | null;
    color: string;
    nextContribution: number;
    nextContributionDate: Date | null;
    frequency?: 'weekly' | 'bi-weekly' | 'monthly';
}



// --- COMPONENTS ---

// 1. Create/Edit Modal
const CreateFundModal = ({ isEdit, editingFund, onSave, onCancel }: { isEdit: boolean, editingFund: SinkingFund | null, onSave: (data: any) => void | Promise<void>, onCancel: () => void }) => {
    // In flight while onSave's write is awaited — see the save button below.
    const [isSaving, setIsSaving] = useState(false);
    const isDeleted = isEdit && !editingFund; // On another page or device, while this form is open.
    const [formData, setFormData] = useState({
        name: editingFund?.name || '',
        targetAmount: editingFund?.targetAmount || '',
        currentAmount: editingFund?.currentAmount || '',
        originalSavedAmount: editingFund?.currentAmount || 0,
        dueDate: editingFund?.dueDate ? formatLocalDateString(editingFund.dueDate) : '',
        frequency: editingFund?.frequency || 'monthly',
        monthlyContribution: editingFund?.nextContribution || 0,
        originalPlan: { targetAmount: editingFund?.targetAmount || 0, savedAmount: editingFund?.currentAmount || 0,
            deadline: editingFund?.dueDate ? formatLocalDateString(editingFund.dueDate) : '', monthlyContribution: editingFund?.nextContribution || 0 }
    });

    const contribution = useMemo(() => editedGoalMonthly(formData), [formData]);

    // Dynamic Insight Calculation
    const insight = useMemo(() => {
        const target = Number(formData.targetAmount) || 0;
        const current = Number(formData.currentAmount) || 0;
        if (target <= current) return null;

        const currentMonthly = contribution;
        if (currentMonthly <= 0) return null;

        const monthsToGoal = (target - current) / currentMonthly;
        const potentialMonthly = currentMonthly + 20;
        const potentialMonths = (target - current) / potentialMonthly;

        const weeksSaved = Math.round((monthsToGoal - potentialMonths) * 4);

        return {
            amount: 20,
            weeksSaved: Math.max(1, weeksSaved)
        };
    }, [contribution, formData.targetAmount, formData.currentAmount]);

    return (
        <Modal isOpen title={isEdit ? 'Edit Goal' : 'Create New Goal'} busy={isSaving} onClose={onCancel} size="xl" header={<></>} showCloseButton={false}>
            <div className="w-full max-w-2xl bg-[var(--color-background-surface)] rounded-3xl border border-[var(--color-surface-border)] shadow-2xl overflow-hidden flex flex-col max-h-[90vh] transition-colors">
                {/* Modal Header */}
                <div className="p-8 pb-6 border-b border-[var(--color-surface-border)] flex justify-between items-start bg-purple-50 dark:bg-[var(--color-background-dark)] transition-colors">
                    <div>
                        <h2 className="text-2xl font-black text-purple-950 dark:text-white tracking-tight mb-1">
                            {isEdit ? 'Edit Goal' : 'Create New Goal'}
                        </h2>
                        <p className="text-purple-900/60 dark:text-white/40 font-medium">Define your target and we'll help you get there.</p>
                    </div>
                    <button disabled={isSaving} onClick={onCancel} className="p-2 rounded-full hover:bg-purple-100 dark:hover:bg-white/5 text-purple-400 dark:text-white/40 hover:text-purple-600 dark:hover:text-white transition-colors">
                        <X size={24} />
                    </button>
                </div>

                {/* Modal Body */}
                <div className="p-8 overflow-y-auto custom-scrollbar space-y-8">
                    {/* Input Group: Name */}
                    <div className="space-y-4">
                        <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Goal Name</label>
                        <input
                            autoFocus
                            type="text" disabled={isSaving}
                            value={formData.name}
                            onChange={e => setFormData({ ...formData, name: e.target.value })}
                            placeholder="e.g. Dream Vacation"
                            className="w-full bg-transparent text-3xl font-bold text-purple-950 dark:text-white placeholder:text-purple-200 dark:placeholder:text-white/10 border-b border-[var(--color-surface-border)] focus:border-purple-500 outline-none py-2 transition-colors"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-8">
                        {/* Target Amount */}
                        <div className="space-y-3">
                            <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Target Amount</label>
                            <div className="relative group">
                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-900/30 dark:text-white/30 font-bold group-focus-within:text-purple-400 transition-colors">$</span>
                                <input
                                    type="number" disabled={isSaving} min="0" step="0.01"
                                    value={formData.targetAmount}
                                    onChange={e => setFormData({ ...formData, targetAmount: e.target.value })}
                                    className="w-full h-14 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] focus:border-purple-500 rounded-xl pl-10 pr-4 text-lg font-bold text-purple-950 dark:text-white outline-none transition-all shadow-inner dark:shadow-none"
                                    placeholder="0.00"
                                />
                            </div>
                        </div>
                        {/* Current Amount */}
                        <div className="space-y-3">
                            <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Current Saved</label>
                            <div className="relative group">
                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-900/30 dark:text-white/30 font-bold group-focus-within:text-purple-400 transition-colors">$</span>
                                <input
                                    type="number" disabled={isSaving} min="0" step="0.01"
                                    value={formData.currentAmount}
                                    onChange={e => setFormData({ ...formData, currentAmount: e.target.value })}
                                    className="w-full h-14 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] focus:border-purple-500 rounded-xl pl-10 pr-4 text-lg font-bold text-purple-950 dark:text-white outline-none transition-all shadow-inner dark:shadow-none"
                                    placeholder="0.00"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-8">
                        {/* Due Date */}
                        <div className="space-y-3">
                            <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Target Date</label>
                            <div className="relative group">
                                <Calendar size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-900/30 dark:text-white/30 group-focus-within:text-purple-400 transition-colors" />
                                <input
                                    type="date" aria-label="Target date" disabled={isSaving}
                                    value={formData.dueDate}
                                    onChange={e => setFormData({ ...formData, dueDate: e.target.value })}
                                    className="w-full h-14 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] focus:border-purple-500 rounded-xl pl-12 pr-4 text-sm font-bold text-purple-950 dark:text-white outline-none transition-all text-left"
                                    style={{ colorScheme: 'dark' }}
                                />
                            </div>
                        </div>
                        {/* Frequency */}
                        <div className="space-y-3">
                            <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Contribution Frequency</label>
                            <div className="flex p-1 bg-purple-50 dark:bg-[var(--color-background-dark)] rounded-xl border border-[var(--color-surface-border)]">
                                {['weekly', 'bi-weekly', 'monthly'].map((freq) => (
                                    <button
                                        key={freq} disabled={isSaving}
                                        onClick={() => setFormData({ ...formData, frequency: freq as any })}
                                        className={`flex-1 py-3 rounded-lg text-xs font-bold capitalize transition-all ${formData.frequency === freq ? 'bg-primary text-white shadow-lg' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                                    >
                                        {freq}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>

                    <label className="block text-sm font-bold">Monthly contribution
                        <input aria-label="Monthly contribution" type="number" min="0" step="0.01" disabled={isSaving} value={formData.monthlyContribution}
                            onChange={e => setFormData({ ...formData, monthlyContribution: Number(e.target.value) })} className="block w-full border rounded-xl p-3 bg-transparent" />
                    </label>
                    <p className="text-xs text-[var(--color-text-muted)]">Saved amounts earmark existing cash; no bank transfer or expense is created.</p>
                    <GoalPlanSummary goal={{ targetAmount: Number(formData.targetAmount), savedAmount: Number(formData.currentAmount), deadline: formData.dueDate, monthlyContribution: contribution }} />
                    {/* Projections Card */}
                    <div className="p-6 rounded-2xl bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] flex flex-col md:flex-row gap-8 items-center transition-colors">
                        <div className="flex-1 space-y-1">
                            <span className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">Monthly Plan</span>
                            <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight flex items-baseline gap-2">
                                ${contribution > 0 ? contribution.toFixed(2) : '0.00'}
                                <span className="text-sm font-bold text-[var(--color-text-muted)] uppercase">/ month</span>
                            </div>
                            <p className="text-xs text-[var(--color-text-muted)] font-medium pt-2">
                                Monthly contributions start one month from today in these estimates; no interest is assumed.
                            </p>
                        </div>

                        {/* Mini Chart */}
                        <div className="w-full md:w-32 h-16 flex items-end justify-between gap-1">
                            {[30, 45, 60, 70, 85, 100].map((h, i) => (
                                <div key={i} className="w-full bg-purple-200 dark:bg-white/5 rounded-t-sm relative">
                                    <div className="absolute bottom-0 w-full bg-purple-500/50 rounded-t-sm" style={{ height: `${h}%` }}></div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* AI Insight */}
                    <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/20 flex gap-4">
                        <Sparkles size={20} className="text-purple-400 shrink-0 mt-1" />
                        <div>
                            <h4 className="font-bold text-white text-sm">Contribution estimate</h4>
                            <p className="text-xs text-white/60 mt-1 leading-relaxed">
                                {insight ? `Adding $${insight.amount}/month could finish about ${insight.weeksSaved} weeks earlier.` : 'Set a target and monthly plan to estimate your timeline.'}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="p-6 border-t border-[var(--color-surface-border)] bg-purple-50 dark:bg-[var(--color-background-dark)] flex flex-wrap items-center justify-end gap-3 transition-colors">
                    {isDeleted && <p role="alert" className="flex-1 min-w-48 text-sm font-bold text-red-500">This fund was deleted. Nothing can be saved here.</p>}
                    <button disabled={isSaving} onClick={onCancel} className="px-6 py-3 rounded-xl text-purple-500 hover:text-purple-700 dark:text-white/60 dark:hover:text-white font-bold text-sm hover:bg-purple-100 dark:hover:bg-white/5 transition-colors">
                        Cancel
                    </button>
                    <button
                        onClick={async () => {
                            // onSave awaits a write, so without this the modal
                            // stays open with a live button and a second click
                            // creates a second fund — see BL-O88.
                            if (isSaving) return;
                            setIsSaving(true);
                            try {
                                await onSave(formData);
                            } finally {
                                setIsSaving(false);
                            }
                        }}
                        disabled={isSaving || isDeleted}
                        className="px-8 py-3 bg-purple-600 hover:bg-purple-500 text-white rounded-xl font-bold text-sm shadow-lg shadow-purple-600/20 transition-all flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isSaving
                            ? <><Check size={18} /> Saving…</>
                            : isEdit ? <><Check size={18} /> Update Goal</> : <><Plus size={18} /> Create Goal</>}
                    </button>
                </div>
            </div>
        </Modal>
    );
};

// 2. Fund Card (Refined Visuals)
const FundCard = React.memo(({ fund, onEdit, onContribute, onDelete }: { fund: SinkingFund; onEdit: (f: SinkingFund) => void; onContribute: (id: string) => void; onDelete: (id: string) => void }) => {
    const percentage = useMemo(() => fund.targetAmount == null
        ? 0
        : Math.min(100, Math.round((fund.currentAmount / fund.targetAmount) * 100)), [fund.currentAmount, fund.targetAmount]);

    const daysLeft = useMemo(() => {
        if (!fund.dueDate) return null;
        const today = new Date();
        const diffTime = fund.dueDate.getTime() - today.getTime();
        return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    }, [fund.dueDate]);

    const isOverdue = daysLeft !== null && daysLeft < 0;

    // Segmented Progress Bar Calculation (10 bars)
    const totalSegments = 10;
    const filledSegments = Math.round((percentage / 100) * totalSegments);
    const fill = goalProgressFill(fund.color);

    return (
        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] hover:border-purple-200 dark:hover:border-white/10 hover:shadow-xl hover:shadow-purple-500/10 dark:hover:shadow-[0_0_30px_-5px_rgba(139,92,246,0.15)] transition-all group relative overflow-hidden flex flex-col justify-between min-h-[220px]">
            {/* Background Glow */}
            <div className={`absolute top-0 right-0 p-24 ${fund.color.replace('text-', 'bg-')}/10 blur-[80px] rounded-full group-hover:opacity-75 transition-opacity opacity-0`}></div>

            <div className="relative z-10">
                <div className="flex justify-between items-start mb-6 max-md:gap-2">
                    <div className="flex items-center gap-4 max-md:min-w-0">
                        <div className={`size-12 rounded-2xl ${fund.color.replace('text-', 'bg-')}/10 flex items-center justify-center border border-[var(--color-surface-border)] max-md:shrink-0`}>
                            <span className={`material-symbols-outlined text-[24px] ${fund.color}`}>{fund.icon}</span>
                        </div>
                        <div className="max-md:min-w-0 max-md:[overflow-wrap:anywhere]">
                            <h3 className="font-bold text-lg text-purple-950 dark:text-white leading-tight mb-0.5">{fund.name}</h3>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/30 dark:text-white/30">
                                {fund.dueDate ? `Due ${fund.dueDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : 'No Due Date'}
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={() => onEdit(fund)}
                        className="size-8 rounded-full max-md:shrink-0 hover:bg-purple-100 dark:hover:bg-white/10 flex items-center justify-center text-purple-300 dark:text-white/20 hover:text-purple-600 dark:hover:text-white transition-all"
                    >
                        <MoreVertical size={16} />
                    </button>
                </div>

                <div className="mb-6">
                    <div className="flex justify-between items-end mb-2">
                        <div className="text-3xl font-bold text-purple-950 dark:text-white tracking-tight">${fund.currentAmount.toLocaleString()}</div>
                        <div className="text-xs font-bold text-[var(--color-text-muted)] mb-1.5">of ${(fund.targetAmount ?? 0).toLocaleString()}</div>
                    </div>

                    {/* Segmented Progress Bar */}
                    <div className="flex gap-1 h-2 w-full">
                        {Array.from({ length: totalSegments }).map((_, i) => (
                            <div
                                key={i}
                                className={`h-full flex-1 rounded-full transition-all duration-500 ${i < filledSegments ? (fill.className ?? '') : 'bg-purple-100 dark:bg-white/10'}`}
                                style={i < filledSegments ? { backgroundColor: fill.backgroundColor } : undefined}
                            ></div>
                        ))}
                    </div>
                    <div className="flex justify-between mt-2 text-[10px] font-bold text-purple-900/30 dark:text-white/30">
                        <span className={fund.color}>{percentage}% Saved</span>
                        <span>{daysLeft !== null ? (isOverdue ? 'Overdue' : `${daysLeft} days left`) : 'Ongoing'}</span>
                    </div>
                </div>
            </div>

            <div className="relative z-10 flex items-center justify-between p-3 rounded-xl bg-purple-50 dark:bg-[var(--color-background-dark)]/50 border border-[var(--color-surface-border)] transition-colors">
                <div className="flex items-center gap-3">
                    <div className="p-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-500">
                        <ArrowUpRight size={14} />
                    </div>
                    <div>
                        <div className="text-[9px] font-bold text-purple-900/30 dark:text-white/30 uppercase tracking-wider">Planned Contribution</div>
                        <div className="text-xs font-bold text-purple-950 dark:text-white">
                            +${averageGoalContribution(goalPlan({ targetAmount: fund.targetAmount, savedAmount: fund.currentAmount, monthlyContribution: fund.nextContribution }).monthlyPlan, fund.frequency).toFixed(2)} <span className="text-purple-900/30 dark:text-white/30">/ {fund.frequency?.replace('-', ' ') || 'mo'} average</span>
                        </div>
                    </div>
                </div>
            </div>

            <GoalPlanSummary goal={{ targetAmount: fund.targetAmount, savedAmount: fund.currentAmount, deadline: fund.dueDate ? formatLocalDateString(fund.dueDate) : null, monthlyContribution: fund.nextContribution }} />
            <div className="grid grid-cols-3 gap-3 mt-4 relative z-10">
                <button
                    onClick={() => onEdit(fund)}
                    className="py-2.5 rounded-lg bg-purple-100 dark:bg-white/5 hover:bg-purple-200 dark:hover:bg-white/10 text-purple-700 dark:text-white text-xs font-bold transition-all border border-transparent"
                >
                    Edit
                </button>
                <button
                    onClick={() => onContribute(fund.id)}
                    className="py-2.5 rounded-lg bg-transparent border border-purple-200 dark:border-purple-500/30 hover:bg-purple-50 dark:hover:bg-purple-500/10 text-purple-500 hover:text-purple-600 dark:text-purple-400 dark:hover:text-purple-300 text-xs font-bold transition-all"
                >
                    Add Funds
                </button>
                <button
                    onClick={() => onDelete(fund.id)}
                    aria-label={`Delete ${fund.name}`}
                    className="py-2.5 rounded-lg bg-transparent hover:bg-red-50 dark:hover:bg-red-500/10 text-[var(--color-text-muted)] hover:text-red-500 text-xs font-bold transition-all"
                >
                    Delete
                </button>
            </div>
        </div>
    );
});


// --- MAIN PAGE ---

const SinkingFundsScreen: React.FC = () => {
    // Context Integration
    const { goals, addGoal, updateGoal } = useFinance();

    // Map Context Goals to Local SinkingFund Format
    const funds: SinkingFund[] = useMemo(() => {
        return goals.map(g => ({
            id: g.id,
            name: g.name,
            icon: g.icon || 'savings',
            targetAmount: g.targetAmount,
            currentAmount: g.savedAmount,
            dueDate: g.deadline ? parseLocalDate(g.deadline) : null,
            color: g.color || 'text-purple-500',
            nextContribution: g.monthlyContribution || 0,
            nextContributionDate: null,
            frequency: g.frequency || 'monthly'
        }));
    }, [goals]);

    const createGoalId = useRef(crypto.randomUUID());
    const [fundingGoalId, setFundingGoalId] = useState<string | null>(null);
    const [deletingGoalId, setDeletingGoalId] = useState<string | null>(null);
    const deletingGoal = goals.find(goal => goal.id === deletingGoalId);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [isCreating, setIsCreating] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [sortBy, setSortBy] = useState<'date' | 'progress' | 'alpha'>('date');

    // Memos
    const editingFund = useMemo(() => funds.find(f => f.id === editingId) || null, [funds, editingId]);
    const totalSaved = useMemo(() => funds.reduce((acc, curr) => acc + curr.currentAmount, 0), [funds]);
    const totalGoal = useMemo(() => funds.reduce((acc, curr) => acc + curr.targetAmount, 0), [funds]);
    const progress = useMemo(() => totalGoal > 0 ? (totalSaved / totalGoal) * 100 : 0, [totalSaved, totalGoal]);

    const filteredAndSortedFunds = useMemo(() => {
        let result = funds.filter(f => f.name.toLowerCase().includes(searchQuery.toLowerCase()));
        if (sortBy === 'date') {
            result.sort((a, b) => {
                if (!a.dueDate) return 1;
                if (!b.dueDate) return -1;
                return a.dueDate.getTime() - b.dueDate.getTime();
            });
        } else if (sortBy === 'progress') {
            result.sort((a, b) => {
                const progA = a.targetAmount > 0 ? a.currentAmount / a.targetAmount : 0;
                const progB = b.targetAmount > 0 ? b.currentAmount / b.targetAmount : 0;
                return progB - progA;
            });
        } else if (sortBy === 'alpha') {
            result.sort((a, b) => a.name.localeCompare(b.name));
        }
        return result;
    }, [funds, searchQuery, sortBy]);

    const firstFund = filteredAndSortedFunds[0];

    // Handlers
    const handleEditStart = useCallback((fund: SinkingFund) => { setEditingId(fund.id); setIsCreating(true); }, []);
    const handleCreateStart = useCallback(() => { setEditingId(null); setIsCreating(true); }, []);
    const handleCancelEdit = useCallback(() => { setIsCreating(false); }, []);

    const handleSave = useCallback(async (data: any) => {
        if (!data.name || !data.targetAmount) return;
        const target = Number(data.targetAmount);
        const current = Number(data.currentAmount) || 0;
        const frequency = data.frequency as 'weekly' | 'bi-weekly' | 'monthly';

        const nextContrib = editedGoalMonthly(data);

        // Both branches are checked before the form closes: a refused write left
        // the user's typed fund unrecoverable and nothing saved. The helpers
        // toast their own failure, so bailing out silently is enough.
        let saved: boolean;
        if (editingId) {
            saved = await updateGoal(editingId, {
                name: data.name,
                targetAmount: target,
                ...(current !== data.originalSavedAmount ? { savedAmount: current } : {}),
                deadline: data.dueDate || null,
                ...(nextContrib !== data.originalPlan.monthlyContribution ? { monthlyContribution: nextContrib } : {}),
                frequency: frequency
            }, data.originalSavedAmount, data.originalPlan.monthlyContribution);
        } else {
            saved = await addGoal({
                id: createGoalId.current,
                name: data.name,
                targetAmount: target,
                savedAmount: current,
                deadline: data.dueDate || null,
                type: 'short-term', // Default
                monthlyContribution: nextContrib,
                color: 'text-purple-500',
                icon: 'savings',
                frequency: frequency
            });
        }
        if (!saved) return;

        createGoalId.current = crypto.randomUUID();
        setEditingId(null);
        setIsCreating(false);
    }, [editingId, addGoal, updateGoal]);


    return (
        <>

            <main className="flex-1 overflow-y-auto p-8 lg:p-12">
                <div className="max-w-[1400px] mx-auto space-y-10">

                    {/* 1. Header Row */}
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                            <h1 className="text-4xl font-black text-purple-950 dark:text-white mb-2 tracking-tight">Sinking Funds</h1>
                            <p className="text-purple-900/60 dark:text-white/40 font-medium text-lg">Overview of your proactive savings goals</p>
                        </div>
                        <button
                            onClick={handleCreateStart}
                            className="px-6 py-3.5 bg-purple-600 hover:bg-purple-500 text-white rounded-xl font-bold font-display shadow-[0_0_20px_rgba(147,51,234,0.3)] hover:shadow-[0_0_25px_rgba(147,51,234,0.5)] transition-all flex items-center gap-2 self-start md:self-auto"
                        >
                            <Plus size={20} className="stroke-[3px]" /> Create New Fund
                        </button>
                    </div>

                    {/* 2. Stats Row */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

                        {/* Total Saved */}
                        <div className="group p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden flex flex-col justify-between h-48 hover:border-purple-200 dark:hover:border-purple-500/20 transition-all shadow-sm dark:shadow-none">
                            <div>
                                <div className="flex items-center gap-3 mb-4">
                                    <Wallet className="text-purple-300 dark:text-white/40" size={20} />
                                    <span className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-[0.2em]">Total Saved</span>
                                </div>
                                <div className="text-4xl font-bold text-purple-950 dark:text-white tracking-tight">${totalSaved.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                            </div>
                            <div className="flex items-center gap-2 text-emerald-500 dark:text-emerald-400 text-sm font-bold mt-2">
                                <span>Existing cash earmarked for goals</span>
                            </div>
                        </div>

                        {/* Total Goal */}
                        <div className="group p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden flex flex-col justify-between h-48 hover:border-purple-200 dark:hover:border-purple-500/20 transition-all shadow-sm dark:shadow-none">
                            <div>
                                <div className="flex items-center gap-3 mb-4">
                                    <Target className="text-purple-300 dark:text-white/40" size={20} />
                                    <span className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-[0.2em]">Total Goal</span>
                                </div>
                                <div className="text-4xl font-bold text-purple-950 dark:text-white tracking-tight">${totalGoal.toLocaleString(undefined, { minimumFractionDigits: 2 })}</div>
                            </div>
                            <div className="w-full h-2 bg-purple-100 dark:bg-[var(--color-background-dark)] rounded-full overflow-hidden mt-4">
                                <div className="h-full bg-purple-600 rounded-full" style={{ width: `${progress}%` }}></div>
                            </div>
                        </div>

                        {/* Motivation Card */}
                        <div className="group p-8 rounded-3xl bg-gradient-to-br from-[#2d1b4e] to-[#1e1625] border border-purple-500/20 relative overflow-hidden flex flex-col justify-between min-h-48 md:h-48">
                            {/* Decorative Pattern */}
                            <div className="absolute top-0 right-0 p-24 opacity-10 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-white to-transparent pointer-events-none"></div>
                            <Sparkles className="absolute top-6 right-6 text-purple-400 opacity-20 rotate-12" size={48} />

                            <div>
                                <span className="text-xs font-bold text-white/60 uppercase tracking-[0.2em] mb-3 block">Motivation</span>
                                {firstFund ? (
                                    <p className="text-lg font-medium text-white leading-snug max-md:[overflow-wrap:anywhere]">
                                        Your <span className="text-purple-300 font-bold">"{firstFund.name}"</span> goal {firstFund.dueDate ? `has a target date of ${firstFund.dueDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.` : 'has no deadline set.'}
                                    </p>
                                ) : (
                                    <p className="text-lg font-medium text-white leading-snug">Create your first goal to start your journey!</p>
                                )}
                            </div>

                            <button
                                disabled={!firstFund} onClick={() => firstFund && handleEditStart(firstFund)}
                                className="flex items-center gap-2 text-sm font-bold text-purple-300 hover:text-white transition-colors mt-2 group-hover:translate-x-1 duration-300"
                            >
                                View Fund <ArrowUpRight size={16} />
                            </button>
                        </div>
                    </div>

                    {/* 3. Filters & Grid */}
                    <div className="space-y-6">

                        {/* Filter Bar */}
                        <div className="flex flex-col md:flex-row items-center justify-between gap-4">
                            <div className="flex flex-wrap items-center p-1 bg-[var(--color-background-surface)] rounded-xl border border-[var(--color-surface-border)] w-full md:w-auto md:flex-nowrap md:overflow-x-auto transition-colors shadow-sm dark:shadow-none">
                                {[
                                    { id: 'date', label: 'Closest Target Date' },
                                    { id: 'progress', label: 'Highest Progress' },
                                    { id: 'alpha', label: 'Alphabetical' }
                                ].map(opt => (
                                    <button
                                        key={opt.id}
                                        onClick={() => setSortBy(opt.id as any)}
                                        className={`px-4 md:px-6 py-2.5 rounded-lg text-sm font-bold whitespace-nowrap transition-all ${sortBy === opt.id ? 'bg-purple-600 text-white shadow-lg' : 'text-purple-400 dark:text-white/40 hover:text-purple-700 dark:hover:text-white hover:bg-purple-50 dark:hover:bg-white/5'}`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>

                            <div className="relative w-full md:w-80 group">
                                <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-300 dark:text-white/20 group-hover:text-purple-500 dark:group-hover:text-purple-400 transition-colors" size={18} />
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Search funds..."
                                    className="w-full h-12 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] hover:border-purple-300 dark:hover:border-purple-500/30 focus:border-purple-500 rounded-xl pl-12 pr-4 text-sm font-medium text-purple-950 dark:text-white placeholder:text-purple-300 dark:placeholder:text-white/20 outline-none transition-all shadow-sm dark:shadow-none"
                                />
                            </div>
                        </div>

                        {/* Fund Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 animate-in slide-in-from-bottom-4 duration-500">
                            {filteredAndSortedFunds.map(fund => (
                                <FundCard key={fund.id} fund={fund} onEdit={handleEditStart} onContribute={setFundingGoalId} onDelete={setDeletingGoalId} />
                            ))}

                            {filteredAndSortedFunds.length === 0 && (
                                <div className="col-span-full border border-dashed border-purple-200 dark:border-white/10 rounded-3xl p-12 flex flex-col items-center justify-center text-center">
                                    <div className="size-16 rounded-full bg-purple-100 dark:bg-white/5 flex items-center justify-center mb-4 text-purple-400 dark:text-white/20">
                                        <Search size={32} />
                                    </div>
                                    <h3 className="text-xl font-bold text-purple-950 dark:text-white mb-2">No funds found</h3>
                                    <p className="text-purple-900/60 dark:text-white/40 max-w-md mx-auto">Try adjusting your search terms or create a new savings goal to get started.</p>
                                </div>
                            )}
                        </div>
                    </div>

                </div>
            </main>

            {deletingGoal && <GoalDeleteModal key={deletingGoal.id} goal={deletingGoal} onClose={() => setDeletingGoalId(null)} />}
            {fundingGoalId && goals.find(goal => goal.id === fundingGoalId) && <GoalContributionModal key={fundingGoalId} goal={goals.find(goal => goal.id === fundingGoalId)!} onClose={() => setFundingGoalId(null)} />}
            {/* MODAL OVERLAY */}
            {isCreating && (
                <CreateFundModal
                    isEdit={editingId !== null}
                    editingFund={editingFund}
                    onSave={handleSave}
                    onCancel={handleCancelEdit}
                />
            )}
        </>
    );
};

export default SinkingFundsScreen;
