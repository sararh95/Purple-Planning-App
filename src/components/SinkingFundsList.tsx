import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '../context/FinanceContext';
import SinkingFundCard from './SinkingFundCard';
import GoalPlanSummary from './GoalPlanSummary';
import GoalContributionModal from './GoalContributionModal';
import { SinkingFund } from '../types';
import { X, Target, Calendar, DollarSign, Plus } from 'lucide-react';
import toast from 'react-hot-toast';

const SinkingFundsList: React.FC = () => {
    const navigate = useNavigate();
    // BL-O102: this used to read the separate `sinkingFunds` collection, which no
    // page except this widget ever showed. Sara's decision: a fund IS a goal, so
    // it reads the same store /#/sinking-funds has always read. FinanceContext
    // migrates anything stranded in the old collection on load.
    const { goals, addGoal } = useFinance();
    const sinkingFunds: SinkingFund[] = React.useMemo(
        () => goals.map(g => ({
            id: g.id,
            name: g.name,
            targetAmount: g.targetAmount,
            savedAmount: g.savedAmount,
            targetDate: g.deadline || '',
            monthlyContribution: g.monthlyContribution || 0,
            icon: g.icon || 'savings',
            color: g.color || 'text-purple-500'
        })),
        [goals]
    );
    const [isAdding, setIsAdding] = useState(false);
    const [creating, setCreating] = useState(false);
    const createId = useRef(crypto.randomUUID());

    // Quick Add Form State
    const [name, setName] = useState('');
    const [targetAmount, setTargetAmount] = useState('');
    const [targetDate, setTargetDate] = useState('');
    const [monthlyContribution, setMonthlyContribution] = useState(0);

    // Contribute Modal State
    const [contributeFundId, setContributeFundId] = useState<string | null>(null);

    // Handlers
    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (creating || !name || !targetAmount) return;
        setCreating(true);
        try {

        const newFund: SinkingFund = {
            id: createId.current,
            name,
            targetAmount: parseFloat(targetAmount),
            savedAmount: 0,
            targetDate,
            monthlyContribution,
            icon: 'savings',
            color: 'bg-indigo-500' // TODO: Allow color selection
        };

        // Reports a refusal instead of throwing, and toasts it itself. Bail before
        // the reset so the typed goal survives for a retry.
        if (!await addGoal({
            id: newFund.id,
            name: newFund.name,
            targetAmount: newFund.targetAmount,
            savedAmount: 0,
            deadline: newFund.targetDate || undefined,
            type: 'short-term',
            monthlyContribution,
            icon: 'savings',
            color: 'text-purple-500'
        })) return;

        toast.success('Savings Goal Created!');
        setIsAdding(false);
        setName('');
        setTargetAmount('');
        setTargetDate('');
        setMonthlyContribution(0);
        createId.current = crypto.randomUUID();
        } finally { setCreating(false); }
    };

    const handleContributeClick = (id: string) => {
        setContributeFundId(id);

    };

    // The Edit button on each card is real — SinkingFundCard renders a pencil icon
    // that appears on hover, so it is easy to miss when reading the JSX. It used to
    // call a placeholder that only did `console.log("Edit", fund)`: the user clicked
    // and nothing happened.
    //
    // It now goes to /#/sinking-funds, which already has a full edit form. Building a
    // second inline form here would mean two implementations of one thing, which is
    // the shape of most of the bugs in this ledger.
    const handleEdit = (fund: SinkingFund) => {
        void navigate('/sinking-funds');
    };

    return (
        <div className="flex flex-col gap-4">
            <div className="flex justify-between items-center">
                <h2 className="text-lg font-bold flex items-center gap-2">
                    <span className="material-symbols-outlined text-purple-500">savings</span>
                    Sinking Funds
                </h2>
                <button
                    onClick={() => setIsAdding(true)}
                    className="text-xs font-bold text-primary flex items-center gap-1 hover:bg-purple-500/10 px-2 py-1 rounded-lg transition-colors"
                >
                    <Plus size={14} /> New Goal
                </button>
            </div>

            {/* List Grid */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-4">
                {sinkingFunds.map(fund => (
                    <SinkingFundCard
                        key={fund.id}
                        fund={fund}
                        onContribute={(id) => handleContributeClick(id)}
                        onEdit={handleEdit}
                    />
                ))}

                {/* Empty State / Add Card */}
                {sinkingFunds.length === 0 && !isAdding && (
                    <button
                        onClick={() => setIsAdding(true)}
                        className="border border-dashed border-[var(--color-surface-border)] rounded-2xl p-6 flex flex-col items-center justify-center gap-2 text-[var(--color-text-muted)] hover:border-primary hover:text-primary transition-all group min-h-[160px]"
                    >
                        <div className="p-3 rounded-full bg-[var(--color-background-surface)] group-hover:bg-purple-500/10 transition-colors">
                            <Plus size={24} />
                        </div>
                        <span className="text-sm font-medium">Create Savings Goal</span>
                    </button>
                )}
            </div>

            {/* Create Goal Modal */}
            {isAdding && (
                <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
                    <div className="bg-[var(--color-background-main)] rounded-2xl w-full max-w-md shadow-2xl border border-[var(--color-surface-border)] animate-in fade-in zoom-in duration-200">
                        <div className="p-6">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-xl font-bold">New Savings Goal</h3>
                                <button disabled={creating} onClick={() => setIsAdding(false)} className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]">
                                    <X size={24} />
                                </button>
                            </div>

                            <form onSubmit={handleCreate} className="space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-1">Goal Name</label>
                                    <input
                                        autoFocus
                                        value={name}
                                        onChange={e => setName(e.target.value)}
                                        placeholder="e.g. Vacation, Car Repairs"
                                        className="w-full bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 font-medium outline-none focus:border-primary"
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-1">Target Amount</label>
                                        <div className="relative">
                                            <DollarSign size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                                            <input
                                                type="number" disabled={creating} min="0.01" step="0.01"
                                                value={targetAmount}
                                                onChange={e => setTargetAmount(e.target.value)}
                                                placeholder="0.00"
                                                className="w-full bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl pl-9 pr-4 py-3 font-medium outline-none focus:border-primary"
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-1">Target Date (optional)</label>
                                        <input
                                            type="date" aria-label="Target date" disabled={creating}
                                            value={targetDate}
                                            onChange={e => setTargetDate(e.target.value)}
                                            className="w-full bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 font-medium outline-none focus:border-primary"
                                        />
                                    </div>
                                </div>

                                <label className="block text-xs font-bold">Chosen monthly contribution
                                    <input aria-label="Monthly contribution" type="number" min="0" step="0.01" disabled={creating} value={monthlyContribution} onChange={e => setMonthlyContribution(Number(e.target.value))} className="block w-full border rounded-xl p-3 bg-transparent" />
                                </label>
                                <GoalPlanSummary goal={{ targetAmount: Number(targetAmount), savedAmount: 0, deadline: targetDate, monthlyContribution }} />
                                <button
                                    type="submit"
                                    disabled={creating || !name || !targetAmount}
                                    className="w-full bg-primary hover:bg-primary/90 text-white font-bold py-4 rounded-xl mt-4 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    Create Goal
                                </button>
                            </form>
                        </div>
                    </div>
                </div>
            )}

            {contributeFundId && goals.find(goal => goal.id === contributeFundId) && <GoalContributionModal
                key={contributeFundId} goal={goals.find(goal => goal.id === contributeFundId)!} onClose={() => setContributeFundId(null)} />}
        </div>
    );
};

export default SinkingFundsList;
