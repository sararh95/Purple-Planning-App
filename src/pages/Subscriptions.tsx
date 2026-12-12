import React, { useState, useMemo, useRef } from 'react';
import toast from 'react-hot-toast';
import {
    CreditCard,
    Calendar,
    Zap,
    AlertTriangle,
    Ban,
    Filter,
    ArrowRight,
    TrendingDown,
    Search,
    Bell,
    X,
    Edit2,
    Plus,
    CheckCircle2,
    ChevronDown
} from 'lucide-react';
import { getCurrentMonthId, formatCurrency } from '../utils';
import { formatDateForDisplay, getTodayLocalDateString, parseLocalDate } from '../utils/dateUtils';
import { activeSubscriptions, isSubscriptionActiveOn, subscriptionStateOn, monthlyCostOf } from '../utils/subscriptionStatus';
import { useFinance } from '../context/FinanceContext';
import { Subscription } from '../types';
import { getDaysUntilRenewal } from '../utils/subscriptionUtils';
import { subscriptionPaymentStatus } from '../utils/subscriptionMatching';
import ConfirmModal from '../components/modals/ConfirmModal';

// Local UI extensions if needed
interface SubscriptionUI extends Subscription {
    warning?: string;
    renewalDays?: number; // Days until renewal
}

const SubscriptionsScreen: React.FC = () => {
    const { subscriptions, deleteSubscription, updateSubscription, addSubscription, changeSubscriptionLifecycle, transactions } = useFinance();
    const [activeTab, setActiveTab] = useState('All Subscriptions');
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedMonth, setSelectedMonth] = useState(new Date());
    const [showMonthPicker, setShowMonthPicker] = useState(false);

    const [pendingAction, setPendingAction] = useState<{ kind: 'cancel' | 'remove' | 'pause'; subscription: Subscription } | null>(null);

    // Edit Modal State
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [editingSubscription, setEditingSubscription] = useState<Subscription | null>(null);

    // Add Modal State
    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [newSubscription, setNewSubscription] = useState<Omit<Subscription, 'id' | 'logoBg' | 'logoColor' | 'logoText'>>({
        name: '',
        cost: 0,
        category: 'Entertainment',
        renewalDate: getTodayLocalDateString(),
        usage: 'Medium',
        frequency: 'Monthly',

        renewalType: 'Automatic',
        autoPayEnabled: false
    });

    const createId = useRef<string | null>(null);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const handleAdd = async (e: React.FormEvent) => {
        e.preventDefault();
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        createId.current ||= crypto.randomUUID();
        const logoText = newSubscription.name.substring(0, 2).toUpperCase();
        const colors = [
            { bg: '#FF5733', text: '#FFFFFF' },
            { bg: '#33FF57', text: '#000000' },
            { bg: '#3357FF', text: '#FFFFFF' },
            { bg: '#F333FF', text: '#FFFFFF' },
            { bg: '#33FFF6', text: '#000000' }
        ];
        const randomColor = colors[Math.floor(Math.random() * colors.length)];

        const saved = await addSubscription({
            id: createId.current,
            ...newSubscription,
            startDate: newSubscription.renewalDate,
            logoBg: randomColor.bg,
            logoColor: randomColor.text,
            logoText: logoText
        });

        savingRef.current = false;
        setSaving(false);
        if (!saved) return;
        createId.current = null;
        setIsAddModalOpen(false);
        setNewSubscription({
            name: '',
            cost: 0,
            category: 'Entertainment',
            renewalDate: getTodayLocalDateString(),
            usage: 'Medium',
            frequency: 'Monthly',

            renewalType: 'Automatic',
            autoPayEnabled: false
        });
        toast.success('Subscription added successfully');
    };

    const handleRemove = (id: string) => {
        const subscription = subscriptions.find(sub => sub.id === id);
        if (subscription) setPendingAction({ kind: 'remove', subscription });
    };

    const handleCancel = (subscription: Subscription) => {
        setPendingAction({ kind: 'cancel', subscription });
    };

    const confirmAction = async () => {
        if (!pendingAction) return false;
        const { kind, subscription } = pendingAction;
        const saved = kind === 'remove'
            ? await deleteSubscription(subscription.id)
            : await changeSubscriptionLifecycle(subscription.id, kind);
        if (!saved) return false;
        toast.success(kind === 'remove' ? 'Subscription removed' : `${subscription.name} ${kind === 'pause' ? 'paused' : 'cancelled'} from today`);
        return true;
    };

    const handleReactivate = async (sub: Subscription) => {
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        try {
            if (await changeSubscriptionLifecycle(sub.id, 'resume')) toast.success(`${sub.name} is active again`);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    const handleEdit = (sub: Subscription) => {
        setEditingSubscription(sub);
        setIsEditModalOpen(true);
    };

    const saveEdit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (editingSubscription) {
            // A refused write changes nothing in Firestore, so the snapshot
            // listener never fires: closing the editor here would leave the old
            // values on screen under a "Subscription updated" toast. patchData
            // has already reported the failure, so just keep the editor open.
            const { name, cost, category, renewalDate, startDate, endDate, usage, frequency, renewalType, autoPayEnabled } = editingSubscription;
            if (!await updateSubscription(editingSubscription.id, { name, cost, category, renewalDate, startDate, endDate, usage, frequency, renewalType, autoPayEnabled })) return;

            setIsEditModalOpen(false);
            setEditingSubscription(null);
            toast.success('Subscription updated');
        }
    };

    // Helper to normalize cost to monthly
    const getMonthlyCost = monthlyCostOf;

    // Stats
    //
    // Every figure here counts only what is still LIVE. `endDate` used to be
    // respected by the auto-log alone, so a cancelled subscription stayed in the
    // monthly total, the annual projection and the "active" count forever — the
    // page went on billing you, on paper, for things you had stopped paying for.
    const todayStr = getTodayLocalDateString();
    const liveSubscriptions = useMemo(
        () => activeSubscriptions(subscriptions, todayStr),
        [subscriptions, todayStr]
    );
    const cancelledSubscriptions = useMemo(
        () => subscriptions.filter(s => !isSubscriptionActiveOn(s, todayStr)),
        [subscriptions, todayStr]
    );

    const totalSpend = useMemo(() => liveSubscriptions.reduce((sum, s) => sum + getMonthlyCost(s), 0), [liveSubscriptions]);
    // Annual is simply monthly * 12
    const projAnnual = totalSpend * 12;
    const activeCount = liveSubscriptions.length;

    const renewingThisWeek = useMemo(() => {
        return liveSubscriptions.filter(s => {
            const days = getDaysUntilRenewal(s.renewalDate, s.frequency);
            return days >= 0 && days <= 7;
        }).length;
    }, [liveSubscriptions]);

    const potentialSavings = useMemo(() => liveSubscriptions.filter(s => s.usage === 'Low').reduce((sum, s) => sum + getMonthlyCost(s), 0), [liveSubscriptions]);
    const yearlySavings = potentialSavings * 12;

    const getUsageColor = (usage: string) => {
        switch (usage) {
            case 'High': return 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20';
            case 'Medium': return 'bg-yellow-500/10 text-yellow-500 border-yellow-500/20';
            case 'Low': return 'bg-red-500/10 text-red-500 border-red-500/20';
            default: return 'bg-slate-500/10 text-slate-500 border-slate-500/20';
        }
    };

    // Filter & Sort Logic
    const filteredSubscriptions = useMemo(() => {
        let result = subscriptions.filter(sub =>
            sub.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
            sub.category.toLowerCase().includes(searchQuery.toLowerCase())
        );

        switch (activeTab) {
            case 'Highest Cost':
                result.sort((a, b) => getMonthlyCost(b) - getMonthlyCost(a));
                break;
            case 'Lowest Usage':
                result.sort((a, b) => {
                    const usageScore = { 'Low': 0, 'Medium': 1, 'High': 2, 'Critical': 3 };
                    return (usageScore[a.usage] || 0) - (usageScore[b.usage] || 0);
                });
                break;
            case 'Next Renewal':
                result.sort((a, b) => {
                    const daysA = getDaysUntilRenewal(a.renewalDate, a.frequency);
                    const daysB = getDaysUntilRenewal(b.renewalDate, b.frequency);
                    return daysA - daysB;
                });
                break;
            default:
                // All / Default
                break;
        }

        // Cancelled ones sink to the bottom whatever the sort, so the list reads
        // as "what you pay for" first and "what you used to" after. They are kept
        // rather than hidden — the record and its history are the point of
        // cancelling instead of removing — but they no longer sit between two
        // live subscriptions pretending to be one.
        return [
            ...result.filter(sub => isSubscriptionActiveOn(sub, todayStr)),
            ...result.filter(sub => !isSubscriptionActiveOn(sub, todayStr))
        ];
    }, [subscriptions, searchQuery, activeTab, todayStr]);

    // Dynamic AI Insight
    const unusedSubscription = useMemo(() => {
        // Live ones only — suggesting you cancel something you already cancelled
        // is the kind of thing that makes advice stop being trusted.
        return liveSubscriptions.find(s => s.usage === 'Low' && s.cost > 10) || liveSubscriptions.find(s => s.usage === 'Low');
    }, [liveSubscriptions]);

    const checkIsPaid = (sub: Subscription) => {
        const matches = subscriptionPaymentStatus(sub, transactions, selectedMonth.getFullYear(), selectedMonth.getMonth(), subscriptions);
        return matches.length > 0 && matches.every(m => m.isPaid);
    };

    return (
        <>
            <ConfirmModal
                isOpen={pendingAction !== null}
                onClose={() => setPendingAction(null)}
                onConfirm={confirmAction}
                title={pendingAction?.kind === 'remove' ? 'Remove subscription?' : pendingAction?.kind === 'pause' ? 'Pause subscription?' : 'Cancel subscription?'}
                message={pendingAction?.kind === 'remove'
                    ? `Remove ${pendingAction.subscription.name} from the app? This does not cancel the service with the provider.`
                    : pendingAction?.kind === 'pause' ? `Pause ${pendingAction.subscription.name} from today? Payments during the pause will not be projected. Resume keeps this history. This does not pause the service with the provider.` : `Stop tracking payments for ${pendingAction?.subscription.name ?? ''} from today? The record stays in your list, but stops counting toward your monthly total, Safe-to-Spend and future calendar bills. Cancel the service directly with the provider as well.`}
                confirmText={pendingAction?.kind === 'remove' ? 'Remove subscription' : pendingAction?.kind === 'pause' ? 'Pause subscription' : 'Cancel subscription'}
                cancelText="Keep subscription"
                isDestructive
            />
            <header className="flex items-center justify-between px-8 py-6 z-10 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border-b border-[var(--color-surface-border)]">
                <div>
                    <h1 className="text-3xl font-black text-[var(--color-text-main)] tracking-tight mb-1">My Subscriptions</h1>
                    <p className="text-[var(--color-text-muted)] font-medium">Manage your recurring expenses and find hidden savings.</p>
                </div>
                <div className="flex items-center gap-3">
                    {/* Month Picker */}
                    <div className="flex items-center gap-1 mr-4">
                        <button
                            onClick={() => {
                                const newMonth = new Date(selectedMonth);
                                newMonth.setMonth(selectedMonth.getMonth() - 1);
                                setSelectedMonth(newMonth);
                            }}
                            className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                        >
                            <ChevronDown size={14} className="text-[var(--color-text-muted)] rotate-90" />
                        </button>
                        <button
                            onClick={() => setShowMonthPicker(!showMonthPicker)}
                            className="px-3 py-1.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-xs font-bold text-[var(--color-text-main)] hover:bg-[var(--color-surface-border)]/50 transition-colors flex items-center gap-2"
                        >
                            <Calendar size={12} />
                            {selectedMonth.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                        </button>
                        <button
                            onClick={() => {
                                const newMonth = new Date(selectedMonth);
                                newMonth.setMonth(selectedMonth.getMonth() + 1);
                                setSelectedMonth(newMonth);
                            }}
                            className="p-1.5 hover:bg-[var(--color-surface-border)]/50 rounded-lg transition-colors"
                        >
                            <ChevronDown size={14} className="text-[var(--color-text-muted)] -rotate-90" />
                        </button>
                    </div>

                    <div className="relative">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                        <input
                            type="text"
                            placeholder="Search"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg pl-9 pr-4 py-2 text-xs font-bold text-[var(--color-text-main)] placeholder-[var(--color-text-muted)] focus:outline-none focus:border-purple-500 transition-colors w-64"
                        />
                    </div>
                    <button
                        onClick={() => setIsAddModalOpen(true)}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold transition-colors shadow-lg shadow-purple-600/20"
                    >
                        <Plus size={16} /> New Subscription
                    </button>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-8 lg:p-10 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                <div className="max-w-5xl mx-auto space-y-8">

                    {/* Stats Grid */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {/* Total Monthly Spend */}
                        {/* Total Monthly Spend */}
                        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden">
                            <div className="flex items-center gap-3 mb-4">
                                <CreditCard size={18} className="text-purple-600 dark:text-purple-400" />
                                <span className="text-xs font-bold text-[var(--color-text-muted)]">Total Monthly Spend</span>
                            </div>
                            <div className="text-4xl font-black text-[var(--color-text-main)] tracking-tight mb-1">${totalSpend.toFixed(2)}</div>
                            <div className="text-xs font-bold text-[var(--color-text-muted)]">Proj. Annual: <span className="text-[var(--color-text-main)]">${projAnnual.toLocaleString()}</span></div>
                        </div>

                        {/* Active Subs */}
                        {/* Active Subs */}
                        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden">
                            <div className="flex items-center gap-3 mb-4">
                                <Calendar size={18} className="text-purple-600 dark:text-purple-400" />
                                <span className="text-xs font-bold text-[var(--color-text-muted)]">Active Subscriptions</span>
                            </div>
                            <div className="text-4xl font-black text-[var(--color-text-main)] tracking-tight mb-1">{activeCount}</div>
                            <div className="text-xs font-bold text-[var(--color-text-muted)]">{renewingThisWeek} renewing this week</div>
                        </div>

                        {/* Potential Savings */}
                        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden group">
                            <div className="absolute right-0 top-0 p-24 bg-purple-600/5 rounded-full -translate-y-1/2 translate-x-1/2 group-hover:bg-purple-600/10 transition-colors"></div>

                            <div className="flex items-center gap-3 mb-4 relative z-10">
                                <Zap size={18} className="text-purple-600 dark:text-purple-400" />
                                <span className="text-xs font-bold text-[var(--color-text-muted)]">Potential Savings</span>
                            </div>
                            <div className="flex items-baseline gap-1 mb-1 relative z-10">
                                <div className="text-4xl font-black text-purple-600 dark:text-purple-400 tracking-tight">${potentialSavings.toFixed(2)}</div>
                                <div className="text-sm font-bold text-purple-600/60 dark:text-purple-400/60">/mo</div>
                            </div>
                            <div className="flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 relative z-10">
                                <TrendingDown size={14} /> Save ${yearlySavings}/year
                            </div>
                        </div>
                    </div>

                    {/* AI Insight Banner */}
                    {/* AI Insight Banner */}
                    <div className="p-1 rounded-3xl bg-gradient-to-r from-purple-600/20 to-blue-600/20 border border-[var(--color-surface-border)]">
                        <div className="bg-[var(--color-background-surface)] rounded-[22px] p-6 flex flex-col md:flex-row items-center justify-between gap-6">
                            <div className="flex items-start gap-4">
                                <div className="size-12 rounded-2xl bg-purple-600/20 flex items-center justify-center shrink-0">
                                    <Zap size={24} className="text-purple-600 fill-purple-600 dark:text-purple-400 dark:fill-purple-400" />
                                </div>
                                <div>
                                    <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-1">AI Insight: Hidden Savings Alert</h3>
                                    <p className="text-sm font-medium text-[var(--color-text-muted)]">
                                        {unusedSubscription ? (
                                            <>
                                                You haven't used <span className="text-purple-600 dark:text-purple-400 font-bold">{unusedSubscription.name}</span> much recently. Cancel now to save <span className="text-[var(--color-text-main)] font-bold">${getMonthlyCost(unusedSubscription).toFixed(2)}/mo</span>?
                                            </>
                                        ) : (
                                            <>
                                                Great job! All your subscriptions seem to be well-utilized. Check back later for more insights.
                                            </>
                                        )}
                                    </p>
                                </div>
                            </div>
                            <div className="flex gap-3 w-full md:w-auto">
                                <button
                                    onClick={() => toast('Insight dismissed', { icon: '👁️' })}
                                    className="px-6 py-3 rounded-xl border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-text-main)]/5 transition-colors flex-1 md:flex-none"
                                >
                                    Dismiss
                                </button>
                                <button
                                    onClick={() => unusedSubscription ? handleRemove(unusedSubscription.id) : toast('No actions needed!', { icon: '✅' })}
                                    className="px-6 py-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-bold text-white transition-colors shadow-lg shadow-purple-600/20 flex-1 md:flex-none"
                                >
                                    {unusedSubscription ? 'Review & Remove' : 'All Good'}
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Action Bar */}
                    <div className="flex flex-col md:flex-row justify-between items-center gap-4">
                        <div className="flex bg-[var(--color-background-surface)] p-1 rounded-xl w-full md:w-auto overflow-x-auto">
                            {['All Subscriptions', 'Highest Cost', 'Next Renewal', 'Lowest Usage'].map(tab => (
                                <button
                                    key={tab}
                                    onClick={() => setActiveTab(tab)}
                                    className={`px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${activeTab === tab ? 'bg-purple-600 text-white shadow-md' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-text-main)]/5'}`}
                                >
                                    {tab}
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-2 text-xs font-bold text-[var(--color-text-muted)]">
                            <Filter size={14} /> Sorted by Cost (High to Low)
                        </div>
                    </div>

                    {/* List */}
                    <div className="space-y-4">
                        {filteredSubscriptions.map(sub => (
                            /* A cancelled row is dimmed and loses its hover accent: it is
                               history, not something to act on. It stays legible, and
                               Reactivate is still a click away. */
                            <div
                                key={sub.id}
                                className={`group p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-all flex flex-col md:flex-row items-center gap-6 ${isSubscriptionActiveOn(sub, todayStr)
                                    ? 'hover:border-purple-500/30'
                                    : 'opacity-60 hover:opacity-100'
                                    }`}
                            >
                                {/* Logo & Info */}
                                <div className="flex items-center gap-4 w-full md:w-1/3">
                                    <div className="size-14 rounded-2xl flex items-center justify-center text-xl font-black shrink-0 shadow-lg" style={{ backgroundColor: sub.logoBg, color: sub.logoColor }}>
                                        {sub.logoText}
                                    </div>
                                    <div>
                                        <h3 className="font-bold text-[var(--color-text-main)] text-lg leading-tight">{sub.name}</h3>
                                        <p className="text-xs font-bold text-[var(--color-text-muted)]">{sub.category}</p>
                                    </div>
                                </div>

                                {/* Usage Badge */}
                                <div className="hidden md:flex flex-col items-center justify-center w-1/6 gap-1">
                                    <span className={`px-3 py-1 rounded-lg text-[10px] font-bold border capitalize ${getUsageColor(sub.usage)}`}>
                                        {sub.usage} Usage
                                    </span>
                                    {sub.autoPayEnabled && (
                                        <span className="flex items-center gap-1 text-[10px] font-bold text-purple-600 bg-purple-100 dark:bg-purple-900/30 px-2 py-0.5 rounded-full border border-purple-200 dark:border-purple-800">
                                            <Zap size={10} className="fill-purple-600" /> Auto-Pay
                                        </span>
                                    )}
                                </div>

                                {/* Cost */}
                                <div className="flex items-end flex-col w-full md:w-1/6 text-right md:text-center">
                                    <div className="text-lg font-black text-[var(--color-text-main)]">${sub.cost.toFixed(2)}</div>
                                    <div className="text-[10px] font-bold text-[var(--color-text-muted)]">
                                        {sub.frequency === 'Weekly' ? 'per week' : sub.frequency === 'Yearly' ? 'per year' : 'per month'}
                                    </div>
                                </div>

                                {/* Paid Status Visualizer */}
                                < div className="w-full md:w-1/6 flex justify-center" >
                                    {checkIsPaid(sub) ? (
                                        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-500 border border-emerald-500/20">
                                            <CheckCircle2 size={14} />
                                            <span className="text-[10px] font-bold">Paid</span>
                                        </div>
                                    ) : (
                                        <div className="text-[10px] font-bold text-[var(--color-text-muted)] opacity-50">
                                            Not Paid
                                        </div>
                                    )}
                                </div>

                                {/* Renewal */}
                                <div className="w-full md:w-1/6">
                                    <div className="flex flex-col items-end md:items-start text-right md:text-left">
                                        {subscriptionStateOn(sub, todayStr) === 'paused' ? (
                                            <div className="text-sm font-bold text-[var(--color-text-muted)]">Paused</div>
                                        ) : subscriptionStateOn(sub, todayStr) === 'scheduled' ? (
                                            <div className="text-sm font-bold text-[var(--color-text-muted)]">Starts {sub.startDate}</div>
                                        ) : sub.endDate && !isSubscriptionActiveOn(sub, todayStr) ? (
                                            /* Already over. Said plainly rather than as a red warning
                                               about a date in the past — nothing is owed here. */
                                            <div className="flex items-center gap-2 text-[var(--color-text-muted)] font-bold text-xs justify-end md:justify-start">
                                                <Ban size={14} /> Cancelled {formatDateForDisplay(sub.endDate, { month: 'short', day: 'numeric' })}
                                            </div>
                                        ) : sub.endDate ? (
                                            <div className="flex items-center gap-2 text-red-500 font-bold text-xs justify-end md:justify-start">
                                                <AlertTriangle size={14} /> Ends {formatDateForDisplay(sub.endDate, { month: 'short', day: 'numeric' })}
                                            </div>
                                        ) : getDaysUntilRenewal(sub.renewalDate, sub.frequency) <= 7 && getDaysUntilRenewal(sub.renewalDate, sub.frequency) >= 0 ? (
                                            <div className="flex items-center gap-2 text-orange-400 font-bold text-xs justify-end md:justify-start">
                                                <AlertTriangle size={14} className="fill-orange-400/20" /> In {getDaysUntilRenewal(sub.renewalDate, sub.frequency)} days
                                            </div>
                                        ) : (
                                            <div className="text-sm font-bold text-[var(--color-text-muted)]">
                                                {getDaysUntilRenewal(sub.renewalDate, sub.frequency) < 0 ? 'Overdue' : `In ${getDaysUntilRenewal(sub.renewalDate, sub.frequency)} days`}
                                            </div>
                                        )}
                                        <div className="text-[10px] font-bold text-[var(--color-text-muted)]">
                                            {sub.frequency === 'Yearly' ? 'Yearly' : sub.frequency === 'Weekly' ? 'Weekly' : 'Monthly'} • {sub.renewalDate}
                                        </div>
                                    </div>
                                </div>

                                {/* Actions */}
                                <div className="w-full md:w-auto flex justify-end gap-2">
                                    <button
                                        onClick={() => handleEdit(sub)}
                                        className="p-2 rounded-xl text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-text-main)]/5 transition-colors"
                                        title="Edit Subscription"
                                    >
                                        <Edit2 size={16} />
                                    </button>
                                    {/* Cancel and Remove are different actions and both belong here.
                                        Cancel stops the money and keeps the history; Remove deletes the
                                        record entirely. Only Remove used to be on the row, so the
                                        cheaper, more common action was the hidden one. */}
                                    {['active', 'scheduled'].includes(subscriptionStateOn(sub, todayStr)) ? (
                                        <>
                                        <button disabled={saving} onClick={() => setPendingAction({ kind: 'pause', subscription: sub })}
                                            className="px-4 py-2 rounded-xl text-xs font-bold border border-[var(--color-surface-border)]">Pause</button>
                                        <button
                                            onClick={() => void handleCancel(sub)}
                                            className="px-4 py-2 rounded-xl text-xs font-bold border border-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:text-amber-500 hover:border-amber-500/30 hover:bg-amber-500/10 transition-colors"
                                            title="Stop counting this — keeps its history"
                                        >
                                            Cancel
                                        </button>
                                        </>
                                    ) : (
                                        <button
                                            disabled={saving}
                                            onClick={() => void handleReactivate(sub)}
                                            className="px-4 py-2 rounded-xl text-xs font-bold border border-emerald-500/20 text-emerald-500 hover:bg-emerald-500/10 transition-colors"
                                            title="Start counting this again"
                                        >
                                            {subscriptionStateOn(sub, todayStr) === 'paused' ? 'Resume' : 'Reactivate'}
                                        </button>
                                    )}
                                    <button
                                        onClick={() => handleRemove(sub.id)}
                                        className={`px-4 py-2 rounded-xl text-xs font-bold border border-[var(--color-surface-border)] hover:bg-[var(--color-text-main)]/5 transition-colors ${sub.usage === 'Low' ? 'bg-red-500/10 text-red-400 border-red-500/20 hover:bg-red-500/20' : 'text-[var(--color-text-muted)] hover:text-red-400'}`}
                                        title="Delete it and its history from the app"
                                    >
                                        Remove
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="flex justify-center mt-8">
                        <button
                            onClick={() => { setActiveTab('All Subscriptions'); setSearchQuery(''); }}
                            className="flex items-center gap-2 text-xs font-bold text-purple-600 dark:text-purple-400 hover:text-purple-700 dark:hover:text-purple-300 transition-colors"
                        >
                            View All Subscriptions <ArrowRight size={14} />
                        </button>
                    </div>

                </div >
            </main >

            {/* Add Modal */}
            {
                isAddModalOpen && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
                        <div className="bg-[var(--color-background-surface)] rounded-3xl border border-[var(--color-surface-border)] p-6 w-full max-w-md shadow-2xl animate-in fade-in zoom-in duration-200">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-xl font-black text-[var(--color-text-main)]">Add Subscription</h3>
                                <button
                                    disabled={saving} onClick={() => setIsAddModalOpen(false)}
                                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <form onSubmit={handleAdd} className="space-y-4" aria-busy={saving}>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Name</label>
                                    <input
                                        type="text"
                                        placeholder="e.g. Netflix, Spotify"
                                        value={newSubscription.name}
                                        onChange={e => setNewSubscription({ ...newSubscription, name: e.target.value })}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                        required
                                    />
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Cost</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            placeholder="0.00"
                                            value={newSubscription.cost}
                                            onChange={e => setNewSubscription({ ...newSubscription, cost: parseFloat(e.target.value) })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">First tracked payment</label>
                                        <input
                                            type="date"
                                            aria-label="First tracked payment"
                                            value={newSubscription.renewalDate}
                                            onChange={e => setNewSubscription({ ...newSubscription, renewalDate: e.target.value })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                            required
                                        />
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Category</label>
                                        <select
                                            value={newSubscription.category}
                                            onChange={e => setNewSubscription({ ...newSubscription, category: e.target.value })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors appearance-none"
                                        >
                                            <option value="Entertainment">Entertainment</option>
                                            <option value="Utility">Utility</option>
                                            <option value="Service">Service</option>
                                            <option value="Software">Software</option>
                                            <option value="Other">Other</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Frequency</label>
                                        <select
                                            value={newSubscription.frequency}
                                            onChange={e => setNewSubscription({ ...newSubscription, frequency: e.target.value as any })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors appearance-none"
                                        >
                                            <option value="Monthly">Monthly</option>
                                            <option value="Yearly">Yearly</option>
                                            <option value="Weekly">Weekly</option>
                                        </select>
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Usage</label>
                                    <select
                                        value={newSubscription.usage}
                                        onChange={e => setNewSubscription({ ...newSubscription, usage: e.target.value as any })}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors appearance-none"
                                    >
                                        <option value="High">High</option>
                                        <option value="Medium">Medium</option>
                                        <option value="Low">Low</option>
                                    </select>
                                </div>
                                <div className="flex items-center gap-3 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] p-4 rounded-xl border border-[var(--color-surface-border)]">
                                    <input
                                        type="checkbox"
                                        id="add-autopay"
                                        checked={newSubscription.autoPayEnabled || false}
                                        onChange={e => setNewSubscription({ ...newSubscription, autoPayEnabled: e.target.checked })}
                                        className="size-5 rounded border-[var(--color-surface-border)] text-purple-600 focus:ring-purple-500 bg-[var(--color-background-surface)]"
                                    />
                                    <div>
                                        <label htmlFor="add-autopay" className="block text-sm font-bold text-[var(--color-text-main)]">Auto-Pay in App</label>
                                        <p className="text-xs text-[var(--color-text-muted)]">Automatically create a transaction when due?</p>
                                    </div>
                                </div>
                                <div className="flex gap-3 mt-6">
                                    <button
                                        type="button"
                                        disabled={saving} onClick={() => setIsAddModalOpen(false)}
                                        className="flex-1 py-3 rounded-xl border border-[var(--color-surface-border)] text-sm font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-text-main)]/5 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        disabled={saving} type="submit"
                                        className="flex-1 py-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-sm font-bold text-white transition-colors shadow-lg shadow-purple-600/20"
                                    >
                                        Add Subscription
                                    </button>
                                </div>
                            </form>
                        </div >
                    </div >
                )
            }

            {/* Edit Modal */}
            {
                isEditModalOpen && editingSubscription && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
                        <div className="bg-[var(--color-background-surface)] rounded-3xl border border-[var(--color-surface-border)] p-6 w-full max-w-md shadow-2xl animate-in fade-in zoom-in duration-200">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-xl font-black text-[var(--color-text-main)]">Edit Subscription</h3>
                                <button
                                    onClick={() => setIsEditModalOpen(false)}
                                    className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <form onSubmit={saveEdit} className="space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Name</label>
                                    <input
                                        type="text"
                                        value={editingSubscription.name}
                                        onChange={e => setEditingSubscription({ ...editingSubscription, name: e.target.value })}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                    />
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Cost</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            value={editingSubscription.cost}
                                            onChange={e => setEditingSubscription({ ...editingSubscription, cost: parseFloat(e.target.value) })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Next Renewal</label>
                                        <input
                                            type="date"
                                            value={editingSubscription.renewalDate}
                                            onChange={e => setEditingSubscription({ ...editingSubscription, renewalDate: e.target.value })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">First tracked payment (optional)</label>
                                    <input type="date" aria-label="First tracked payment" value={editingSubscription.startDate || ''}
                                        onChange={e => setEditingSubscription({ ...editingSubscription, startDate: e.target.value })}
                                        className="w-full rounded-xl border p-3 bg-[var(--color-background-surface)]" />
                                    <p className="text-xs text-[var(--color-text-muted)]">Leave blank to include earlier repeating bills.</p>
                                </div>
                                {/* End Date Input */}
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">End Date (Optional)</label>
                                    <div className="flex gap-2">
                                        <input
                                            type="date"
                                            value={editingSubscription.endDate || ''}
                                            /* `|| ''` rather than `|| undefined`: clearing the field has to
                                               reach Firestore, and an undefined value is stripped before it
                                               gets there — see handleReactivate. */
                                            onChange={e => setEditingSubscription({ ...editingSubscription, endDate: e.target.value || '' })}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => setEditingSubscription({ ...editingSubscription, endDate: getTodayLocalDateString() })}
                                            className="px-3 rounded-xl border border-[var(--color-surface-border)] text-[10px] font-bold text-red-500 hover:bg-red-500/10 whitespace-nowrap"
                                        >
                                            Stop Today
                                        </button>
                                    </div>
                                    <p className="text-[10px] text-[var(--color-text-muted)] mt-1 ml-1">
                                        From this date it stops being auto-logged and stops counting toward your
                                        monthly total, Safe-to-Spend and the calendar.
                                    </p>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Frequency</label>
                                    <select
                                        value={editingSubscription.frequency || 'Monthly'}
                                        onChange={e => setEditingSubscription({ ...editingSubscription, frequency: e.target.value as any })}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors appearance-none"
                                    >
                                        <option value="Monthly">Monthly</option>
                                        <option value="Yearly">Yearly</option>
                                        <option value="Weekly">Weekly</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2">Usage</label>
                                    <select
                                        value={editingSubscription.usage}
                                        onChange={e => setEditingSubscription({ ...editingSubscription, usage: e.target.value as any })}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 py-3 text-[var(--color-text-main)] text-sm font-bold focus:outline-none focus:border-purple-500 transition-colors appearance-none"
                                    >
                                        <option value="High">High</option>
                                        <option value="Medium">Medium</option>
                                        <option value="Low">Low</option>
                                    </select>
                                </div>
                                <div className="flex items-center gap-3 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] p-4 rounded-xl border border-[var(--color-surface-border)]">
                                    <input
                                        type="checkbox"
                                        id="edit-autopay"
                                        checked={editingSubscription.autoPayEnabled || false}
                                        onChange={e => setEditingSubscription({ ...editingSubscription, autoPayEnabled: e.target.checked })}
                                        className="size-5 rounded border-[var(--color-surface-border)] text-purple-600 focus:ring-purple-500 bg-[var(--color-background-surface)]"
                                    />
                                    <div>
                                        <label htmlFor="edit-autopay" className="block text-sm font-bold text-[var(--color-text-main)]">Auto-Pay in App</label>
                                        <p className="text-xs text-[var(--color-text-muted)]">Automatically create a transaction when due?</p>
                                    </div>
                                </div>
                                <div className="flex gap-3 mt-6">
                                    <button
                                        type="button"
                                        onClick={() => setIsEditModalOpen(false)}
                                        className="flex-1 py-3 rounded-xl border border-[var(--color-surface-border)] text-sm font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-text-main)]/5 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        disabled={saving} type="submit"
                                        className="flex-1 py-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-sm font-bold text-white transition-colors shadow-lg shadow-purple-600/20"
                                    >
                                        Save Changes
                                    </button>
                                </div>
                            </form>
                        </div >
                    </div >
                )
            }
        </>
    );
};

export default SubscriptionsScreen;
