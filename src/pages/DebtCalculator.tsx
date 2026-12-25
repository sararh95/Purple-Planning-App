import React, { useState, useMemo, useEffect } from 'react';
import { Debt, BNPLPlan } from '../types';
import { getTodayLocalDateString } from '../utils/dateUtils';
import { useFinance } from '../context/FinanceContext';
import toast from 'react-hot-toast';
import AddDebtModal from '../components/AddDebtModal';
import DebtCard from '../components/DebtCard';
import BNPLProviderCard from '../components/BNPLProviderCard';
import BNPLScheduleCard from '../components/BNPLScheduleCard';
import ConfirmModal from '../components/modals/ConfirmModal';
import { planDeleteQuestion, providerDeleteQuestion, debtDeleteQuestion, type DeleteQuestion } from '../utils/deleteQuestion';


import {
    AreaChart,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer
} from 'recharts';
import {
    Save,
    HelpCircle,
    Zap,
    Plus,
    Trash2,
    Calendar,
    DollarSign,
    MoreVertical,
    ChevronDown
} from 'lucide-react';

import { generatePayoffPlan } from '../utils/payoffUtils';
import { analyzeDebtRisk, sortDebtsByStrategy, Strategy } from '../utils/debtCalculations';
import DebtStrategyPanel from '../components/debt/DebtStrategyPanel';
import DebtSimulator, { PayoffPlanInputs } from '../components/planning/DebtSimulator';
import { useSettings } from '../hooks/useSettings';
import SnapshotsManager from '../components/SnapshotsManager';
import { Shield, ShieldAlert, History } from 'lucide-react';

const DebtCalculator: React.FC = () => {
    // Context
    const { debts, updateDebt: contextUpdateDebt, deleteDebt: contextDeleteDebt, deleteBNPLPlan, debtStrategy: contextStrategy, saveDebtPlan, addTransaction, accounts, updateAccount, transactions, subscribeToBNPLPlans, bnplRefundReady } = useFinance();

    // State
    // const [monthlyBoost, setMonthlyBoost] = useState(450); // Moved to Simulator
    const [investmentReturn, setInvestmentReturn] = useState(5); // Default 5% for HYSA/Market conservative
    const [strategy, setStrategy] = useState<Strategy>(contextStrategy || 'avalanche');
    const loadedPlan = React.useRef(false);
    const [isSnapshotModalOpen, setIsSnapshotModalOpen] = useState(false);


    const [isAddModalOpen, setIsAddModalOpen] = useState(false);
    const [selectedProviderId, setSelectedProviderId] = useState<string | undefined>(undefined);
    const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
    const [openMenuId, setOpenMenuId] = useState<string | null>(null);
    const [editingDebt, setEditingDebt] = useState<Debt | null>(null);
    const [editingPlan, setEditingPlan] = useState<{ providerId: string; plan: any } | null>(null);
    const [expandedDebtId, setExpandedDebtId] = useState<string | null>(null);

    // BL-O116. The simulator owns these values; the header's Save Plan needs
    // them, so they are mirrored up here as they change.
    const { settings, loading: settingsLoading } = useSettings();
    useEffect(() => {
        if (settingsLoading || loadedPlan.current) return;
        loadedPlan.current = true;
        setStrategy(settings.payoffPlan?.strategy || contextStrategy || 'avalanche');
    }, [settingsLoading, settings.payoffPlan, contextStrategy]);
    const [currentPlan, setCurrentPlan] = useState<PayoffPlanInputs | null>(null);
    const [isSavingPlan, setIsSavingPlan] = useState(false);

    // Actions
    const handleAddDebt = () => {
        setEditingAccountId(null);
        setIsAddModalOpen(true);
    };

    const handleEditDebt = (debt: Debt) => {
        setEditingDebt(debt);
        setIsAddModalOpen(true);
    };

    /**
     * BL-O116. This button used to fire `toast.success('Payoff plan saved to
     * profile!')` and write nothing at all — the worst kind of failure, because
     * it looks exactly like success. The plan is derived from the debts, so what
     * is actually worth saving is the three inputs behind it; `DebtSimulator`
     * reports them here as they change, and reads them back on its next mount.
     *
     * The toast now waits on the write and reports what really happened.
     */
    const handleSavePlan = async () => {
        if (!currentPlan || isSavingPlan) return;
        setIsSavingPlan(true);
        try {
            const ok = await saveDebtPlan({ ...currentPlan, strategy });
            if (ok) toast.success('Payoff plan saved.');
            else toast.error('Could not save the plan. Nothing was changed.');
        } finally {
            setIsSavingPlan(false);
        }
    };

    // BL-O109: deleting a BNPL provider deletes its plans first, so this is
    // async. `deleteDebt` reports its own failures.
    const handleRemoveDebt = (id: string) => contextDeleteDebt(id);

    /**
     * D1, `BL-O182`: every delete on this page asks first, and the question
     * says what goes and what stays (DEBT_SPEC A7). Before, a card, a debt, a
     * plan or a whole provider went on one click, with no undo. Yes runs the
     * same command as before; Cancel changes nothing.
     */
    // Like Refund, keep identity only. A menu click can see the persistent cache;
    // balances, plan names and history counts must keep following snapshots.
    type DeleteSelection = { kind: 'debt' | 'provider' | 'plan'; debtId: string; planId?: string };
    const [pendingDelete, setPendingDelete] = useState<DeleteSelection | null>(null);
    const [deletePlans, setDeletePlans] = useState<{ selection: DeleteSelection; plans: BNPLPlan[] | null; ready: boolean; failed?: boolean } | null>(null);
    useEffect(() => {
        if (!pendingDelete || pendingDelete.kind === 'debt') return;
        let active = true;
        setDeletePlans(null);
        const unsubscribe = subscribeToBNPLPlans(pendingDelete.debtId, (plans, ready, failed) => {
            if (active) setDeletePlans({ selection: pendingDelete, plans, ready, failed });
        });
        return () => { active = false; unsubscribe(); };
    }, [pendingDelete, subscribeToBNPLPlans]);
    const linkedAccountName = (debt: Debt) => debt.linkedAccountId
        ? accounts.find(account => account.id === debt.linkedAccountId)?.name ?? ''
        : null;
    const deleteDebt = debts.find(debt => debt.id === pendingDelete?.debtId);
    const deleteReadFailed = deletePlans?.selection === pendingDelete && deletePlans?.failed;
    const deleteReadsReady = !deleteReadFailed && bnplRefundReady && (pendingDelete?.kind === 'debt'
        || (deletePlans?.selection === pendingDelete && deletePlans?.ready));
    let deleteQuestion: DeleteQuestion | null = null;
    if (pendingDelete && deleteDebt && deleteReadsReady) {
        if (pendingDelete.kind === 'debt') {
            const count = transactions.filter(row => row.linkedDebtId === deleteDebt.id || row.sourceDebtId === deleteDebt.id).length;
            const cardPayments = deleteDebt.type === 'credit_card' ? transactions.filter(row => row.type === 'expense' && row.linkedDebtId === deleteDebt.id).length : 0;
            deleteQuestion = debtDeleteQuestion(deleteDebt, count, linkedAccountName(deleteDebt), cardPayments);
        } else if (pendingDelete.kind === 'provider') {
            // deleteDebt removes every plan document and the embedded plans.
            const all = new Map<string, BNPLPlan>();
            for (const plan of [...(deleteDebt.bnplPlans ?? []), ...(deletePlans?.plans ?? [])]) all.set(plan.id, plan);
            const payments = transactions.filter(row => row.type === 'expense' && row.linkedDebtId === deleteDebt.id).length;
            deleteQuestion = providerDeleteQuestion(deleteDebt.name, [...all.values()].map(plan => plan.merchant), payments, linkedAccountName(deleteDebt));
        } else {
            const plan = deletePlans?.plans?.find(plan => plan.id === pendingDelete.planId);
            if (plan) {
                const payments = transactions.filter(row => row.type === 'expense' && row.linkedDebtId === deleteDebt.id && row.linkedPlanId === plan.id).length;
                deleteQuestion = planDeleteQuestion(plan, deleteDebt.name, payments);
            }
        }
    }

    // Close menu when clicking outside
    useEffect(() => {
        const handleClickOutside = () => setOpenMenuId(null);
        document.addEventListener('click', handleClickOutside);
        return () => document.removeEventListener('click', handleClickOutside);
    }, []);

    // --- DERIVED RESULTS ---
    // Moved to DebtSimulator.tsx
    // We only keep the basic lists for the Left Panel


    const bnplDebts = debts.filter(d => d.type === 'bnpl');
    const standardDebts = debts.filter(d => d.type !== 'bnpl');

    return (
        <>
            {/* Header */}
            <header className="flex flex-col gap-4 px-4 py-6 md:flex-row md:items-center md:justify-between md:gap-0 md:px-8 z-10 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border-b border-purple-100 dark:border-white/5 transition-colors">
                <div>
                    <h1 className="text-3xl font-black text-purple-950 dark:text-white mb-2 tracking-tight">Debt Payoff Calculator</h1>
                    <p className="text-purple-900/60 dark:text-[var(--color-text-muted)] font-medium">Compare payment plans using your current balances and chosen assumptions.</p>
                </div>
                <div className="flex flex-wrap items-center gap-3 md:flex-nowrap">
                    <button
                        onClick={handleAddDebt}
                        className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary hover:bg-primary-dark text-white font-bold transition-colors shadow-lg shadow-primary/20 text-sm"
                    >
                        <Plus size={16} /> Add Debt
                    </button>
                    {/* BL-O116. "Import Debts" has never done anything. It is gone
                        rather than left toasting "coming soon" at a button that looks
                        like the working one beside it — Add Debt is the way in, and
                        Import Statement (`/#/import`) is where bulk import lives. */}
                    <button
                        onClick={handleSavePlan}
                        disabled={isSavingPlan}
                        className="flex items-center gap-2 px-4 py-2 rounded-xl border border-purple-200 dark:border-white/10 text-purple-900 dark:text-white font-bold hover:bg-purple-50 dark:hover:bg-white/5 transition-colors text-sm disabled:opacity-50"
                    >
                        <Save size={16} /> {isSavingPlan ? 'Saving…' : 'Save Plan'}
                    </button>

                    {/* Safe Mode Toggle */}
                    <button
                        onClick={() => setIsSnapshotModalOpen(true)}
                        className="flex items-center gap-2 px-4 py-2 rounded-xl border border-purple-200 dark:border-white/10 text-purple-900 dark:text-white font-bold hover:bg-purple-50 dark:hover:bg-white/5 transition-colors text-sm relative"
                    >
                        <History size={16} /> Snapshots
                    </button>



                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-8 lg:p-10"><fieldset className="max-md:min-w-0" disabled={isSavingPlan || settingsLoading}>
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 max-w-[1600px] mx-auto">

                    {/* LEFT PANEL: Controls */}
                    <div className="xl:col-span-4 flex flex-col gap-6">

                        {/* Strategy Selector & Investment Panel */}
                        <DebtStrategyPanel
                            strategy={strategy}
                            setStrategy={setStrategy}
                            investmentReturn={investmentReturn}
                            setInvestmentReturn={setInvestmentReturn}

                        />

                        {/* Monthly Boost (Moved to Simulator) */}
                        {/* We could keep investment panel or strategy here */}


                        {/* BNPL Providers Section */}
                        {bnplDebts.length > 0 && (
                            <div className="flex flex-col gap-4">
                                {/*
                                  * Spec C8, and it goes ABOVE the provider cards
                                  * deliberately. Per-provider is the view the
                                  * providers' own apps already give you; the
                                  * reason to track BNPL here is the one number
                                  * none of them can show — everything due next,
                                  * across all of them, in date order.
                                  */}
                                <BNPLScheduleCard />
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white">Active BNPL Providers</h3>
                                {bnplDebts.map(debt => (
                                    <BNPLProviderCard
                                        key={debt.id}
                                        debt={debt}
                                        showPayButton={false}
                                        onAddPlan={() => {
                                            setSelectedProviderId(debt.id);
                                            setEditingPlan(null);
                                            setEditingDebt(null);
                                            setIsAddModalOpen(true);
                                        }}
                                        onEdit={() => {
                                            setEditingDebt(debt);
                                            setSelectedProviderId(undefined);
                                            setEditingPlan(null);
                                            setIsAddModalOpen(true);
                                        }}
                                        onDelete={() => setPendingDelete({ kind: 'provider', debtId: debt.id })}
                                        onEditPlan={(plan) => {
                                            setEditingPlan({ providerId: debt.id, plan });
                                            setSelectedProviderId(undefined);
                                            setEditingDebt(null);
                                            setIsAddModalOpen(true);
                                        }}
                                        // BL-O108: this used to filter the LEGACY `bnplPlans` array and
                                        // write the result back with a recomputed balance. For a provider
                                        // on the subcollection that array is `[]` — and `[]` is truthy —
                                        // so the filter yielded `[]`, the sum yielded `0`, and this wrote
                                        // `balance: 0` while the plan sat untouched in the subcollection,
                                        // under a "Plan deleted successfully!" toast. Since every provider
                                        // created by AddDebtModal starts with `bnplPlans: []`, that was the
                                        // normal path, not an edge case.
                                        //
                                        // `deleteBNPLPlan` deletes the actual document; `onBNPLPlanWrite`
                                        // then recomputes the provider's balance from what is left, which
                                        // is the only writer that should ever set it (BL-O71).
                                        // D1: asks first; yes calls deleteBNPLPlan as before.
                                        onDeletePlan={(planId) => setPendingDelete({ kind: 'plan', debtId: debt.id, planId })}
                                    />
                                ))}
                            </div>
                        )}

                        {/* Standard Debt List - Grouped by Strategy Category */}
                        <div className="flex flex-col gap-6">
                            <div className="flex justify-between items-center">
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white">Debts by Interest Cost ({standardDebts.length})</h3>
                                <button onClick={handleAddDebt} className="text-xs font-bold bg-[#2d1f3f] hover:bg-primary-dark text-white px-3 py-1.5 rounded-lg flex items-center gap-1 transition-colors">
                                    <Plus size={14} /> Add New
                                </button>
                            </div>

                            {(() => {
                                const toxicDebts = standardDebts.filter(d => analyzeDebtRisk(d.rate, investmentReturn).status === 'toxic');
                                const neutralDebts = standardDebts.filter(d => analyzeDebtRisk(d.rate, investmentReturn).status === 'neutral');
                                const leverageDebts = standardDebts.filter(d => analyzeDebtRisk(d.rate, investmentReturn).status === 'leverage');

                                // Target Change Handler
                                const handleTargetChange = async (debtId: string, newTarget: number) => {
                                    if (!Number.isFinite(newTarget) || newTarget < 0) return false;
                                    return contextUpdateDebt(debtId, { targetPayment: Math.round(newTarget * 100) / 100 });
                                };

                                return (
                                    <div className="flex flex-col gap-8">
                                        {toxicDebts.length > 0 && (
                                            <div className="space-y-4">
                                                <div className="flex items-center gap-2 border-b border-red-100 dark:border-red-900/30 pb-2">
                                                    <span className="material-symbols-outlined text-red-500">warning</span>
                                                    <h4 className="font-bold text-red-600 dark:text-red-400">Toxic Debts (Focus Here)</h4>
                                                    <span className="text-xs text-red-600/60 dark:text-red-400/60 font-medium">Cost {'>'} Investment Return</span>
                                                </div>
                                                {toxicDebts.map(debt => (
                                                    <DebtCard
                                                        key={debt.id}
                                                        debt={debt}
                                                        strategy={strategy}
                                                        onEdit={() => handleEditDebt(debt)}
                                                        onDelete={() => setPendingDelete({ kind: 'debt', debtId: debt.id })}
                                                        onTargetChange={handleTargetChange}
                                                        showPayoffPlan={true}
                                                    />
                                                ))}
                                            </div>
                                        )}

                                        {neutralDebts.length > 0 && (
                                            <div className="space-y-4">
                                                <div className="flex items-center gap-2 border-b border-purple-100 dark:border-white/10 pb-2">
                                                    <h4 className="font-bold text-purple-950 dark:text-white">Neutral Debts</h4>
                                                </div>
                                                {neutralDebts.map(debt => (
                                                    <DebtCard
                                                        key={debt.id}
                                                        debt={debt}
                                                        strategy={strategy}
                                                        onEdit={() => handleEditDebt(debt)}
                                                        onDelete={() => setPendingDelete({ kind: 'debt', debtId: debt.id })}
                                                        onTargetChange={handleTargetChange}
                                                        showPayoffPlan={true}
                                                    />
                                                ))}
                                            </div>
                                        )}

                                        {leverageDebts.length > 0 && (
                                            <div className="space-y-4">
                                                <div className="flex items-center gap-2 border-b border-emerald-100 dark:border-emerald-900/30 pb-2">
                                                    <span className="material-symbols-outlined text-emerald-500">trending_up</span>
                                                    <h4 className="font-bold text-emerald-600 dark:text-emerald-400">Cheap Leverage (Pay Minimums)</h4>
                                                    <span className="text-xs text-emerald-600/60 dark:text-emerald-400/60 font-medium">Cost &lt; Investment Return</span>
                                                </div>
                                                {leverageDebts.map(debt => (
                                                    <DebtCard
                                                        key={debt.id}
                                                        debt={debt}
                                                        strategy={strategy}
                                                        onEdit={() => handleEditDebt(debt)}
                                                        onDelete={() => setPendingDelete({ kind: 'debt', debtId: debt.id })}
                                                        onTargetChange={handleTargetChange}
                                                        showPayoffPlan={true}
                                                    />
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>


                    </div>

                    {/* RIGHT PANEL: Visualization */}
                    <div className="xl:col-span-8 h-full">
                        {!settingsLoading && <DebtSimulator
                            sharedStrategy={strategy}
                            onStrategyChange={setStrategy}
                            initialPlan={settings.payoffPlan}
                            onPlanChange={setCurrentPlan}
                        />}
                    </div>

                </div>
            </fieldset></main>

            {/* Snapshots Modal */}
            {isSnapshotModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm" onClick={() => setIsSnapshotModalOpen(false)}>
                    <div className="bg-[var(--color-background-surface)] w-full max-w-2xl rounded-3xl shadow-2xl max-h-[80vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                        <div className="p-6 border-b border-[var(--color-surface-border)] flex justify-between items-center sticky top-0 bg-[var(--color-background-surface)] z-10">
                            <h2 className="text-xl font-bold text-[var(--color-text-main)]">Snapshot Manager</h2>
                            <button onClick={() => setIsSnapshotModalOpen(false)} className="p-2 hover:bg-[var(--color-surface-border)] rounded-full transition-colors">
                                <span className="material-symbols-outlined">close</span>
                            </button>
                        </div>
                        <div className="p-6">
                            <SnapshotsManager />
                        </div>
                    </div>
                </div>
            )}

            {/* D1: every delete on this page asks first. */}
            <ConfirmModal
                isOpen={pendingDelete !== null}
                onClose={() => setPendingDelete(null)}
                onConfirm={async () => {
                    if (!pendingDelete || !deleteQuestion) return false;
                    if (pendingDelete.kind === 'plan') await deleteBNPLPlan(pendingDelete.debtId, pendingDelete.planId!);
                    else await handleRemoveDebt(pendingDelete.debtId);
                }}
                title={deleteQuestion?.title ?? 'Delete?'}
                message={deleteQuestion?.message ?? (deleteReadFailed
                    ? 'Could not load this plan. Close this and try again.'
                    : deleteReadsReady
                    ? 'This item is no longer available. Cancel and refresh your list.'
                    : 'Loading the latest balances, plans and history before showing what will be deleted.')}
                confirmText={pendingDelete?.kind === 'plan' ? 'Delete plan' : pendingDelete?.kind === 'provider' ? 'Delete provider' : 'Delete debt'}
                confirmDisabled={!deleteQuestion}
                cancelText="Cancel"
                isDestructive
            />

            {/* Add Debt Modal */}
            {isAddModalOpen && (
                <AddDebtModal
                    isOpen={isAddModalOpen}
                    onClose={() => {
                        setIsAddModalOpen(false);
                        setEditingDebt(null);
                        setEditingAccountId(null);
                        setEditingPlan(null);
                        setSelectedProviderId(undefined);
                    }}
                    editingDebt={editingDebt}
                    initialAccountId={editingAccountId}
                    initialProviderId={selectedProviderId}
                    editingPlan={editingPlan}
                />
            )}
        </>
    );
};

export default DebtCalculator;
