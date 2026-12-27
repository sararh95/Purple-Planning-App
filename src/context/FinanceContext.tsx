import React, { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from 'react';
import { Transaction, Budget, Goal, FinanceState, Account, Subscription, Debt, IncomeSource, SinkingFund, Invoice, BNPLPlan, LoanAllocation, Snapshot, MonthlyClosure } from '../types';
import { useAuth } from './AuthContext';
import { db } from '../config/firebase';
import { collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, deleteField, query, writeBatch, getDocs, getDocsFromServer, where, collectionGroup } from 'firebase/firestore';
import { readyForTypedBalance, runTransaction } from '../services/typedBalance';
import { deleteGoalCommand } from '../services/goalDelete';
import { updateIncomeSourceCommand } from '../services/incomeSourceRename';
import toast from 'react-hot-toast';
import {
    transactionSchema,
    budgetSchema,
    goalSchema,
    accountSchema,
    subscriptionSchema,
    debtSchema,
    debtFieldsSchema,
    incomeSourceSchema,
    legacyZeroInvoiceSchema,
    sinkingFundSchema,
    loanAllocationSchema,
    bnplPlanSchema,
    bnplInstallmentsSchema
} from '../schemas/finance.schemas';
import { formatCurrency } from '../utils';
import { parseLocalDate, getTodayLocalDateString, getMonthDateRange, formatLocalDateString, getCurrentMonthId } from '../utils/dateUtils';
import { futureBalanceProblem } from '../utils/futureDate';
import { resolveBudgetDocumentId, encodeIdSegment } from '../utils/budgetId';
import { calculateAccruedInterest } from '../utils/debtCalculations';
import { allocationMonths, loanAllocationPlan } from '../utils/loanAllocation';
import { reconcileBnplPlanEdit } from '../utils/bnplPlanEdit';
import { bnplPaymentId, bnplRefundId } from '../utils/paymentCommandId';
import { splitPlanRefund, refundFingerprint, refundRows, refundRowIds, paymentIdsFor, destinationKey, type RefundDestination, type RefundPaymentRow } from '../utils/bnplRefund';
import { cashAvailability } from '../utils/cashAvailability';
import { isLiabilityAccount } from '../utils/netWorth';
import { debtsForSpending, type SpendingDebt } from '../utils/spendingTotals';
import { finalizeMonthCommand, reopenMonthCommand, saveMonthDraftCommand } from '../services/monthClosure';
import { correctDebtBalanceCommand, editDebtCommand, graduateStudentLoanCommand, type DebtDetailsEdit } from '../services/debtCorrection';
import { editAccountBalanceCommand } from '../services/accountEdit';
import type { UserSettings } from '../utils/settingsMapping';
import { subscriptionPaymentStatus, subscriptionPaymentCategory, subscriptionOwnsPayment } from '../utils/subscriptionMatching';
import { dashboardBudgets } from '../utils/dashboardData';
import { subscriptionLifecyclePatch, SubscriptionLifecycleAction } from '../utils/subscriptionStatus';
import { getDaysUntilRenewal, subscriptionOccurrences } from '../utils/subscriptionUtils';





interface PendingRecurring {
    remaining: number;
    subscription: Subscription;
    date: string;
}
type PayerField = 'sourceAccountId' | 'sourceDebtId';

/**
 * Outcome of a write that a caller must branch on.
 *
 * Deliberately an object rather than a bare boolean: `strict` is off in this
 * project, so a forgotten `await` on a `Promise<boolean>` is silently truthy
 * and the compiler says nothing. `Promise<WriteResult>` makes the same mistake
 * a type error, because `.ok` does not exist on a Promise.
 */
export type WriteResult =
    | { ok: true }
    | { ok: false; reason: 'month-locked' | 'future-date' | 'write-failed' | 'not-found' };

export interface BudgetIncomeBasis { incomeSource: 'current' | 'average' | 'lowest'; manualIncome: number | null; }

interface FinanceContextType extends FinanceState {
    /** Live debts plus deleted cards. Only for the spending sums (BL-O449). */
    spendingDebts: readonly SpendingDebt[];
    budgetIncomeByMonth: Record<string, BudgetIncomeBasis>;
    saveBudgetIncome: (month: string, basis: BudgetIncomeBasis) => Promise<boolean>;
    loading: boolean;
    syncError: string | null;
    /** Returns false if the write was rejected (e.g. closed month) so callers can abort compound updates. */
    /** `ok: false` if the write was rejected (closed month, or Firestore) — never throws. */
    addTransaction: (transaction: Omit<Transaction, 'id'>, transactionId?: string) => Promise<WriteResult>;
    updateTransaction: (id: string, updates: Partial<Transaction>) => Promise<WriteResult>;
    deleteTransaction: (id: string) => Promise<boolean>;
    updateBudget: (budget: Budget) => Promise<boolean>;
    addBudget: (budget: Budget) => Promise<boolean>;
    deleteBudget: (id: string) => Promise<boolean>;
    addGoal: (goal: Goal) => Promise<boolean>;
    updateGoal: (id: string, updates: Partial<Goal>, expectedSavedAmount?: number, expectedMonthlyContribution?: number) => Promise<boolean>;
    contributeToGoal: (id: string, amount: number, commandId: string, monthlyIncrease?: number) => Promise<WriteResult>;
    deleteGoal: (id: string, confirmedAmount: number) => Promise<boolean>;
    /** Logs the expense first; the goal balance only moves if that write landed. */
    setBudgetStrategy: (strategy: string) => Promise<boolean>;
    setBudgetActive: (active: boolean) => Promise<boolean>;
    addAccount: (account: Account) => Promise<boolean>;
    updateAccount: (id: string, updates: Partial<Account>, expectedBalance?: number) => Promise<boolean>;
    deleteAccount: (id: string) => void;
    addSubscription: (sub: Subscription) => Promise<boolean>;
    changeSubscriptionLifecycle: (id: string, action: SubscriptionLifecycleAction) => Promise<boolean>;
    // Both of these return patchData's boolean. Declaring them void meant no
    // consumer outside the provider could apply the contract — a caller writing
    // `if (!await updateSubscription(...))` got an always-true branch.
    updateSubscription: (id: string, updates: Partial<Subscription>, edit?: {
        opened: Subscription;
        lifecyclePatch: Pick<Subscription, 'endDate' | 'inactivePeriods'>;
    }) => Promise<boolean>;
    deleteSubscription: (id: string) => Promise<boolean>;
    addDebt: (debt: Debt) => Promise<boolean>;
    updateDebt: (id: string, updates: Partial<Debt>) => Promise<boolean>;
    deleteDebt: (id: string) => Promise<void>;
    setDebtStrategy: (strategy: 'snowball' | 'avalanche' | 'hybrid') => void;
    saveDebtPlan: (plan: NonNullable<UserSettings['payoffPlan']>) => Promise<boolean>;
    correctDebtBalance: (id: string, balance: number, expectedBalance: number, commandId: string) => Promise<boolean>;
    editDebt: (loaded: Debt, edit: DebtDetailsEdit, correction: { balance: number; commandId: string } | null) => Promise<boolean>;
    addIncomeSource: (source: Omit<IncomeSource, 'id'>) => Promise<boolean>;
    updateIncomeSource: (id: string, updates: Partial<IncomeSource>) => Promise<boolean>;
    deleteIncomeSource: (id: string) => void;
    /** `ok: false` if the write was rejected (closed month, or Firestore) — do not report success. */
    logIncome: (sourceId: string, amount: number, date: string, description: string, overrideCategory?: string, sourceAccountId?: string, transactionId?: string) => Promise<WriteResult>;
    addInvoice: (sourceId: string, invoice: Omit<Invoice, 'id'>, invoiceId?: string) => Promise<boolean>;
    /** `ok: false` if the write was rejected (closed month, or Firestore) — the invoice stays unpaid. */
    payInvoice: (sourceId: string, invoiceId: string, date: string, sourceAccountId?: string) => Promise<WriteResult>;
    // Supplied by the provider since invoices were added, but never declared here,
    // so MonthEndWizard's use of it was unchecked. See BL-O79.
    updateInvoice: (sourceId: string, invoiceId: string, updates: Partial<Invoice>) => Promise<boolean>;
    deleteInvoice: (sourceId: string, invoiceId: string) => void;
    // NOTE: this signature previously omitted linkedSubscriptionDate and
    // sourceAccountId, both of which the implementation reads and forwards to
    // the transaction. Callers passing them as an object literal were silently
    // dropping them. Widened to match the implementation — see BL-O78.
    addExpense: (expense: { amount: number; principalAmount?: number; transactionId?: string; category: string; date: string; description: string; isRecurring?: boolean; linkedDebtId?: string; linkedPlanId?: string; linkedInstallmentId?: string; linkedSubscriptionId?: string; linkedSubscriptionDate?: string; sourceAccountId?: string; sourceDebtId?: string }) => Promise<WriteResult>;
    /** Logs the expense first; the fund balance only moves if that write landed. */
    onboardingCompleted: boolean;
    onboardingConfirmed: boolean;
    completeOnboarding: () => Promise<void>;
    refreshBudgetSpend: () => Promise<void>;
    projectedSafeToSpend: number;
    cashAvailabilityBreakdown: ReturnType<typeof cashAvailability>;
    addBNPLPlan: (debtId: string, plan: any) => Promise<boolean>;
    updateBNPLPlan: (planId: string, currentProviderId: string, updates: Partial<BNPLPlan>, newProviderId?: string) => Promise<boolean>;
    payBNPLInstallment: (debtId: string, planId: string, installmentId: string, paymentDate?: string, sourceAccountId?: string, sourceDebtId?: string) => Promise<WriteResult>;
    /**
     * Returns the goods: cancels what is still owed, and sends each payment back
     * to the account or card it came from (B6). `unrecordedTo` is where paid
     * money with no recorded source goes; without it, none comes back.
     * `expected` is the dialog's `refundFingerprint`: the command refuses if
     * the payments it reads would split differently.
     */
    refundBNPLPlan: (debtId: string, planId: string, refundDate?: string, options?: { unrecordedTo?: RefundDestination | null; expected?: string }) => Promise<WriteResult>;
    /** Moves one installment's due date. Nothing else about the plan changes. */
    rescheduleBNPLInstallment: (debtId: string, planId: string, installmentId: string, newDueDate: string) => Promise<WriteResult>;
    deleteBNPLPlan: (debtId: string, planId: string) => Promise<void>;
    subscribeToBNPLPlans: (debtId: string, callback: (plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void) => () => void;
    /** Refund previews must wait for server snapshots, including payment rows. */
    bnplRefundReady: boolean;
    loanAllocations: LoanAllocation[];
    addLoanAllocation: (allocation: Omit<LoanAllocation, 'id'>) => Promise<boolean>;
    // Snapshots
    createSnapshot: (name: string, description?: string) => Promise<void>;
    restoreSnapshot: (snapshotId: string) => Promise<void>;
    deleteSnapshot: (snapshotId: string) => Promise<void>;
    // Recurring Auto-Log (Safe Mode)
    pendingRecurringConfirmations: PendingRecurring[];
    confirmRecurringTransaction: (subId: string, date: string, payer: { kind: 'account' | 'debt'; id: string }) => Promise<void>;
    ignoreRecurringTransaction: (subId: string, date: string) => Promise<void>;
    snoozeRecurringTransaction: () => void;
    monthlyClosures: MonthlyClosure[];
    finalizeMonth: (closure: MonthlyClosure, commandId: string) => Promise<WriteResult>;
    reopenMonth: (id: string) => Promise<WriteResult>;
    saveMonthDraft: (closure: MonthlyClosure) => Promise<boolean>;
    prepareMonthlyBudgets: (month: string, budgets: Budget[]) => Promise<boolean>;
    isMonthLocked: (date: string | Date) => boolean;
    /** Returns false if the write did not land (auth, validation, or Firestore rejection). Never throws. */
    saveData: (collectionName: string, item: any) => Promise<boolean>;
    user: any;
    allBNPLPlans: BNPLPlan[];
    bnplPlansIncludingHistory: BNPLPlan[];
}

const FinanceContext = createContext<FinanceContextType | undefined>(undefined);


export const FinanceProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    // Remount the entire finance scope (including forms, settings and pending
    // recurring actions) before a different UID can observe or migrate its state.
    return <FinanceSession key={user?.uid ?? 'signed-out'}>{children}</FinanceSession>;
};

/** How many times in a row refused reads open again before the error screen shows. */
const MAX_READ_RETRIES = 3;

const FinanceSession: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const [loading, setLoading] = useState(true);
    const [syncError, setSyncError] = useState<string | null>(null);
    const [migrationReady, setMigrationReady] = useState(false);
    const [readAttempt, setReadAttempt] = useState(0);
    const readRetries = useRef(0);

    // Initial Empty State (Populated by Firestore)
    const [transactions, setTransactions] = useState<Transaction[]>([]);
    const [goals, setGoals] = useState<Goal[]>([]);
    const [budgets, setBudgets] = useState<Budget[]>([]);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [budgetIncomeByMonth, setBudgetIncomeByMonth] = useState<Record<string, BudgetIncomeBasis>>({});
    const [budgetStrategy, setBudgetStrategy] = useState<string>('');
    const [budgetActive, setBudgetActive] = useState<boolean>(false);
    const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
    const [debts, setDebts] = useState<Debt[]>([]);
    const [deletedCards, setDeletedCards] = useState<SpendingDebt[]>([]);
    const spendingDebts = React.useMemo(() => debtsForSpending(debts, deletedCards), [debts, deletedCards]);
    const [debtStrategy, setDebtStrategy] = useState<'snowball' | 'avalanche' | 'hybrid'>('avalanche');
    const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
    const [sinkingFunds, setSinkingFunds] = useState<SinkingFund[]>([]);
    const [loanAllocations, setLoanAllocations] = useState<LoanAllocation[]>([]);
    const allocatingLoans = useRef(new Set<string>());
    const [monthlyClosures, setMonthlyClosures] = useState<MonthlyClosure[]>([]);
    const [onboardingCompleted, setOnboardingCompleted] = useState<boolean>(false);
    const [onboardingConfirmed, setOnboardingConfirmed] = useState(false);
    const [bnplPlanRecords, setBNPLPlanRecords] = useState<BNPLPlan[]>([]);
    // Preserve the active-only contract for schedule and forecast consumers.
    const allBNPLPlans = React.useMemo(() => bnplPlanRecords.filter(plan => plan.status === 'active'), [bnplPlanRecords]);

    // Auto-Log Safe Mode State
    const [pendingRecurringConfirmations, setPendingRecurringConfirmations] = useState<PendingRecurring[]>([]);
    const [hasSnoozedRecurring, setHasSnoozedRecurring] = useState(false);

    // Firestore Sync Effect
    useEffect(() => {
        if (!user) {
            setTransactions([]);
            setLoading(false);
            return;
        }

        const userId = user.uid;
        let active = true;
        let retry: ReturnType<typeof setTimeout> | undefined;
        const unsubscribers: (() => void)[] = [];

        // Track which collections have had their initial load
        const collectionsToLoad = new Set([
            'transactions', 'goals', 'budgets', 'accounts',
            'subscriptions', 'debts', 'incomeSources', 'sinkingFunds', 'loanAllocations', 'settings', 'monthlyClosures', 'bnpl_plans', 'deletedCards'
        ]);
        const loadedCollections = new Set<string>();
        const serverLoadedCollections = new Set<string>();

        const markLoaded = (name: string, fromCache: boolean) => {
            if (!active) return;
            loadedCollections.add(name);
            if (fromCache) serverLoadedCollections.delete(name);
            else serverLoadedCollections.add(name);
            const serverLoaded = serverLoadedCollections.size === collectionsToLoad.size;
            if (serverLoaded) readRetries.current = 0;
            setMigrationReady(serverLoaded);
            // Only set loading to false when ALL collections have fired their first snapshot
            if (loadedCollections.size >= collectionsToLoad.size) {
                setSyncError(null);
                setLoading(false);
            }
        };

        const syncFailed = (name: string, error: unknown) => {
            if (!active) return;
            loadedCollections.delete(name);
            serverLoadedCollections.delete(name);
            setMigrationReady(false);
            setLoading(true); // Incomplete reads must never unlock migrations.
            if (retry) return;
            // Tabs share one Firestore connection, and the tab that owns it reads
            // with its own sign-in. That tab learns of a sign-in made here up to a
            // second later. Until then the server refuses these reads, and a refused
            // listener never recovers, so open every read again (BL-088).
            const refused = error instanceof Error && 'code' in error && error.code === 'permission-denied';
            if (refused && readRetries.current < MAX_READ_RETRIES) {
                readRetries.current += 1;
                retry = setTimeout(() => setReadAttempt(attempt => attempt + 1), readRetries.current * 1000);
                return;
            }
            setSyncError('Could not load your finances. Refresh to try again.');
            console.error(`[Finance sync] ${name}:`, error);
        };

        // Helper to subscribe to a collection
        const subscribe = (collectionName: string, setter: React.Dispatch<React.SetStateAction<any[]>>) => {
            const q = query(collection(db, 'users', userId, collectionName));
            const unsub = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
                if (!active) return;
                const data = snapshot.docs.map(doc => ({
                    ...doc.data(),
                    id: doc.id
                }));
                setter(data);
                markLoaded(collectionName, snapshot.metadata.fromCache);

                // MIGRATION CHECK: If cloud is empty but local exists, migrate once.
                if (snapshot.empty && localStorage.getItem(`finance_${collectionName.replace(/([A-Z])/g, "_$1").toLowerCase()}`)) {
                    if (import.meta.env.DEV) console.log(`Migrating ${collectionName} to Cloud...`);
                }
            }, (error) => syncFailed(collectionName, error));
            unsubscribers.push(unsub);
        };

        // Subscribe to Collections
        subscribe('transactions', setTransactions);
        subscribe('goals', setGoals);
        subscribe('budgets', setBudgets);
        subscribe('accounts', setAccounts);
        subscribe('subscriptions', setSubscriptions);
        subscribe('debts', setDebts);
        subscribe('deletedCards', setDeletedCards);
        subscribe('incomeSources', setIncomeSources);
        subscribe('sinkingFunds', setSinkingFunds);
        subscribe('loanAllocations', setLoanAllocations);

        // Settings (Doc)
        const unsubSettings = onSnapshot(doc(db, 'users', userId, 'settings', 'preferences'), { includeMetadataChanges: true }, (docSnap) => {
            if (!active) return;
            const data = docSnap.exists() ? docSnap.data() : undefined;
            if (data) {
                setBudgetIncomeByMonth(data.budgetIncomeByMonth || {});
                setBudgetStrategy(data.budgetStrategy || '');
                setBudgetActive(data.budgetActive || false);
                setDebtStrategy(data.debtStrategy || 'avalanche');
            } else {
                setBudgetIncomeByMonth({});
                setBudgetStrategy('');
                setBudgetActive(false);
                setDebtStrategy('avalanche');
            }
            // Setup routing uses server-confirmed values, including a later reset.
            if (!docSnap.metadata.fromCache && !docSnap.metadata.hasPendingWrites) {
                setOnboardingCompleted(data?.onboardingCompleted === true);
                setOnboardingConfirmed(true);
            }
            markLoaded('settings', docSnap.metadata.fromCache);
        }, (error) => syncFailed('settings', error));
        unsubscribers.push(unsubSettings);

        const queryMonthlyClosures = query(collection(db, 'users', userId, 'monthlyClosures'));
        unsubscribers.push(onSnapshot(queryMonthlyClosures, { includeMetadataChanges: true }, (snapshot) => {
            if (!active) return;
            const data = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })) as MonthlyClosure[];
            setMonthlyClosures(data);
            markLoaded('monthlyClosures', snapshot.metadata.fromCache);
        }, (error) => syncFailed('monthlyClosures', error)));

        // Retain settled records too: their existence supersedes legacy embedded plans.
        try {
            const qPlans = query(
                collectionGroup(db, 'bnpl_plans'),
                where('userId', '==', userId)
            );

            unsubscribers.push(onSnapshot(qPlans, { includeMetadataChanges: true }, (snapshot) => {
                if (!active) return;
                const plans = snapshot.docs.map(doc => {
                    const data = doc.data() as BNPLPlan;
                    return {
                        ...data,
                        id: doc.id,
                        debtId: doc.ref.parent.parent?.id // Important for linking back to provider
                    };
                });
                setBNPLPlanRecords(plans);
                markLoaded('bnpl_plans', snapshot.metadata.fromCache);
            }, (error) => {
                syncFailed('bnpl_plans', error);
            }));
        } catch (err) {
            syncFailed('bnpl_plans', err);
        }

        return () => {
            active = false;
            clearTimeout(retry);
            unsubscribers.forEach(unsub => unsub());
        };
    }, [user?.uid, readAttempt]);

    // --- MIGRATION: sinking funds are goals (BL-O102) ---
    //
    // "Sinking funds" lived in TWO collections. `/#/sinking-funds` reads and writes
    // `goals` and always has; a separate `sinkingFunds` collection was written by
    // Planning's widget and by MonthEndWizard's "allocate surplus" step, and shown
    // nowhere else. So the month-end wizard credited a fund the Sinking Funds page
    // could not display, and its fund picker was empty for anyone who had only ever
    // created funds on that page.
    //
    // Sara's decision (2026-08-19): a fund IS a goal — one store. The page keeps
    // showing exactly what it showed before; the widget and the wizard are pointed
    // at the same place, and anything stranded in `sinkingFunds` is moved across
    // here so nothing is lost.
    //
    // Idempotent: it only acts on documents that still exist in `sinkingFunds`, and
    // deletes each one as it is copied. The id is preserved, so a re-run that
    // somehow overlapped would rewrite the same goal rather than duplicate it.
    useEffect(() => {
        if (!user || loading || !migrationReady || sinkingFunds.length === 0) return;

        const migrateFundsToGoals = async () => {
            const batch = writeBatch(db);
            let count = 0;

            sinkingFunds.forEach(f => {
                const asGoal: Goal = {
                    id: f.id,
                    name: f.name,
                    targetAmount: f.targetAmount,
                    savedAmount: f.savedAmount,
                    deadline: f.targetDate || undefined,
                    type: 'short-term',
                    monthlyContribution: f.monthlyContribution,
                    icon: f.icon || 'savings',
                    color: f.color || 'text-purple-500'
                };
                batch.set(doc(db, 'users', user.uid, 'goals', f.id), asGoal);
                batch.delete(doc(db, 'users', user.uid, 'sinkingFunds', f.id));
                count++;
            });

            if (count === 0) return;
            try {
                await batch.commit();
                console.log(`[Sinking Fund Migration] Moved ${count} fund(s) into goals.`);
                toast.success(`Merged ${count} sinking fund${count === 1 ? '' : 's'} into your goals.`);
            } catch (error) {
                // Left in place on failure — the next load retries. Never delete the
                // source before the copy is known to have landed.
                console.error("[Sinking Fund Migration] Failed:", error);
            }
        };

        void migrateFundsToGoals();
    }, [user, loading, migrationReady, sinkingFunds]);

    // Existing budgets keep their actual document IDs. New budgets use one
    // canonical ID; compatibility must not rename or delete historical rows.

    // Save Actions (Wrappers for Firestore) - Now with validation

    /**
     * How long to wait for the server to acknowledge a write before treating it
     * as queued. See commitWrite.
     */
    const WRITE_ACK_TIMEOUT_MS = 2500;

    /** Queue acceptance is not confirmation. Keep callers pending until the
     * server settles, while explaining the local pending state to the user. */
    const commitWrite = async (write: Promise<void>, describe: string, explainRefusal = false): Promise<boolean> => {
        let queuedToast: string | undefined;
        const timer = setTimeout(() => {
            queuedToast = toast.loading('Waiting for server confirmation. Your change is not confirmed yet.');
        }, WRITE_ACK_TIMEOUT_MS);
        try {
            await write;
            return true;
        } catch (error) {
            console.error('[commitWrite] Finance write failed');
            const refused = error instanceof Error && 'code' in error && error.code === 'permission-denied';
            toast.error(refused ? 'The server refused this save. If the month is closed, reopen it and try again.'
                : explainRefusal && error instanceof Error && !('code' in error) ? error.message : 'Failed to save. Your change may not have been stored.');
            return false;
        } finally {
            clearTimeout(timer);
            if (queuedToast) toast.dismiss(queuedToast);
        }
    };
    /**
     * Writes one document. Returns whether the server confirmed it; delayed
     * writes remain pending with explicit queue feedback.
     *
     * It deliberately does NOT rethrow: `patchData` already did, and its six
     * fire-and-forget callers turned that into unhandled rejections. Adding 31
     * more from here would be worse than the problem being fixed. Callers get a
     * boolean and branch on it; the user-facing toast still happens here.
     */
    const saveData = async (collectionName: string, item: any, payerFieldToClear?: PayerField): Promise<boolean> => {
        if (!user) {
            toast.error('You must be logged in to save data');
            return false;
        }

        try {
            // STRIP UNDEFINED: Firestore throws on undefined fields
            const cleanItem = JSON.parse(JSON.stringify(item));

            // Validate data before saving using Zod schemas
            let validatedItem = cleanItem;
            switch (collectionName) {
                case 'transactions':
                    validatedItem = transactionSchema.parse(item);
                    break;
                case 'budgets':
                    // If item is an array (for bulk update), validate each
                    if (Array.isArray(item)) {
                        validatedItem = item.map(b => budgetSchema.parse(b));
                    } else {
                        validatedItem = budgetSchema.parse(item);
                    }
                    break;
                case 'goals':
                    validatedItem = goalSchema.parse(item);
                    break;
                case 'accounts':
                    validatedItem = accountSchema.parse(item);
                    break;
                case 'subscriptions':
                    validatedItem = subscriptionSchema.parse(item);
                    break;
                case 'debts':
                    validatedItem = debtSchema.parse(item);
                    break;
                case 'incomeSources':
                    validatedItem = incomeSourceSchema.parse(item);
                    break;
                case 'sinkingFunds':
                    validatedItem = sinkingFundSchema.parse(item);
                    break;
                case 'loanAllocations':
                    validatedItem = loanAllocationSchema.parse(item);
                    break;
                // For settings and other collections, skip validation
            }

            // Ensure no undefined values persist after validation (Firestore rejection fix)
            validatedItem = JSON.parse(JSON.stringify(validatedItem));

            // If item doesn't have an ID, use key field or generate one
            const id = validatedItem.id || validatedItem.category;
            if (!id) {
                if (import.meta.env.DEV) console.error("Cannot save item without ID", validatedItem);
                toast.error('Failed to save: missing identifier');
                return false;
            }

            // Budget IDs are encoded once at creation. Existing physical IDs
            // (including older double encoding) remain valid without migration.
            let documentId = String(id);
            if (collectionName === 'budgets') {
                documentId = resolveBudgetDocumentId(validatedItem, budgets);
                validatedItem.category = validatedItem.category.trim();
            } else if (documentId.includes('/')) {
                documentId = encodeIdSegment(documentId);
            }
            validatedItem.id = documentId;
            const docRef = doc(db, 'users', user.uid, collectionName, documentId);
            // A concurrent confirmation can target the same row with another payer.
            if (payerFieldToClear) validatedItem[payerFieldToClear] = deleteField();

            return await commitWrite(
                setDoc(docRef, validatedItem, { merge: true }),
                `setDoc ${collectionName}/${id}`
            );
        } catch (error: any) {
            if (import.meta.env.DEV) console.error('Validation/Save error:', error);

            // User-friendly error messages
            if (error.name === 'ZodError') {
                const firstError = error.issues?.[0];
                console.error('Zod validation failed');
                toast.error(`Invalid data: ${firstError?.message || 'Check the entered values'}`);
            } else {
                toast.error(`Failed to save data: ${error.message || 'Unknown error'}`);
            }
            return false;
        }
    };

    /**
     * Helper for Partial Updates (Prevents "Stale Overwrite" Bug).
     *
     * Returns whether the update landed; it does NOT rethrow. It used to (see
     * commit 28cc6dd), but six of its eight callers are fire-and-forget
     * (`:525, :585, :646, :676, :714, :898`), so every rejection became an
     * unhandled promise rejection that no one saw and nothing recovered from.
     * The user-facing toast still happens here; callers branch on the boolean.
     */
    const patchData = async (
        collectionName: string,
        id: string,
        updates: Record<string, any>
    ): Promise<boolean> => {
        if (!user) return false;

        try {
            // 1. Get Schema
            let schema: any;
            switch (collectionName) {
                case 'transactions': schema = transactionSchema; break;
                case 'budgets': schema = budgetSchema; break;
                case 'goals': schema = goalSchema; break;
                case 'accounts': schema = accountSchema; break;
                case 'subscriptions': schema = subscriptionSchema; break;
                case 'debts':
                    schema = debtFieldsSchema;
                    debtSchema.parse({ ...debts.find(debt => debt.id === id), ...updates, id });
                    break;
                case 'incomeSources': schema = incomeSourceSchema; break;
                case 'sinkingFunds': schema = sinkingFundSchema; break;
                case 'loanAllocations': schema = loanAllocationSchema; break;
            }

            // An explicitly cleared optional link must remove the persisted
            // field; JSON stripping alone leaves the previous payer attached.
            const clearedLinks = collectionName === 'transactions'
                ? ['principalAmount', 'linkedDebtId', 'linkedPlanId', 'linkedInstallmentId', 'linkedSubscriptionId', 'linkedSubscriptionDate', 'sourceAccountId', 'sourceDebtId', 'sourceId']
                    .filter(key => Object.hasOwn(updates, key) && updates[key] === undefined)
                : collectionName === 'budgets' && Object.hasOwn(updates, 'dueDate') && updates.dueDate === undefined ? ['dueDate'] : [];
            // 2. Validate Partial Updates
            if (schema) {
                // partial() makes all fields optional, strict() rejects unknown fields
                // We use parse to validate the updates specifically
                const partialSchema = schema.partial();
                updates = partialSchema.parse(updates);
            }

            // 3. Remove undefined values (Firestore Rejection Fix)
            updates = JSON.parse(JSON.stringify(updates));
            for (const key of clearedLinks) updates[key] = deleteField();

            // 4. Update Doc (Atomic)
            const docRef = doc(db, 'users', user.uid, collectionName, id);
            return await commitWrite(
                updateDoc(docRef, updates),
                `updateDoc ${collectionName}/${id}`
            );

        } catch (error: any) {
            console.error('[patchData] Failed to update document');
            if (error.code === 'not-found') {
                toast.error('Item not found, cannot update.');
            } else if (error.name === 'ZodError') {
                toast.error(`Invalid update data: ${error.issues?.[0]?.message || 'Check the entered values'}`);
            } else {
                toast.error('Failed to update item.');
            }
            return false;
        }
    };

    /**
     * Returns whether the delete landed. It previously had no catch at all, so
     * a rejection surfaced as an unhandled rejection with no toast — the user
     * saw the row vanish from the optimistic UI and nothing else.
     */
    const deleteData = async (collectionName: string, id: string): Promise<boolean> => {
        if (!user) return false;
        return commitWrite(
            deleteDoc(doc(db, 'users', user.uid, collectionName, id)),
            `deleteDoc ${collectionName}/${id}`
        );
    };

    // migrateToCloud REMOVED (BL-031): it uploaded localStorage-era data over
    // live Firestore docs by id. Logout wipes those legacy keys (BL-001 era),
    // so the migration could only ever be a no-op or a stale-data overwrite.


    // Simplified Persistence Removal (Handled by Firestore listeners)


    // --- SAFE MODE: Locked Month Check ---
    const isMonthLocked = (dateOrStr: string | Date): boolean => {
        let d: Date;
        if (typeof dateOrStr === 'string') {
            // Check for YYYY-MM format
            if (/^\d{4}-\d{2}$/.test(dateOrStr)) {
                d = parseLocalDate(`${dateOrStr}-01`);
            } else {
                d = parseLocalDate(dateOrStr);
            }
        } else {
            d = dateOrStr;
        }

        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const monthId = `${y}-${m}`;

        const closure = monthlyClosures.find(c => c.id === monthId);

        // Locked if legacy isClosed is true OR status is explicitly 'finalized'
        // If status is present, use it. If not, fallback to isClosed.
        if (closure?.status) {
            return closure.status === 'finalized';
        }
        return closure?.isClosed || false;
    };

    // Actions
    const addTransaction = async (transaction: Omit<Transaction, 'id'>, transactionId?: string, payerFieldToClear?: PayerField): Promise<WriteResult> => {
        if (transaction.principalAmount !== undefined && (!Number.isFinite(transaction.principalAmount) || transaction.principalAmount < 0 || transaction.principalAmount > transaction.amount)) {
            toast.error('Principal must be between zero and the payment total.');
            return { ok: false, reason: 'write-failed' };
        }
        if (isMonthLocked(transaction.date)) {
            toast.error("Cannot add transaction to a closed month.");
            return { ok: false, reason: 'month-locked' };
        }
        const futureProblem = futureBalanceProblem(transaction, getTodayLocalDateString());
        if (futureProblem) {
            toast.error(futureProblem);
            return { ok: false, reason: 'future-date' };
        }
        const newTransaction = { ...transaction, id: transactionId ?? crypto.randomUUID() };
        // Optimistic UI updates are handled by the snapshot listener automatically.
        // This MUST stay awaited: callers below undo nothing, they simply decline
        // to write companion state, so they need the real outcome — not just the
        // closed-month verdict this used to return.
        return (await saveData('transactions', newTransaction, payerFieldToClear))
            ? { ok: true }
            : { ok: false, reason: 'write-failed' };
    };

    const updateTransaction = async (id: string, updates: Partial<Transaction>): Promise<WriteResult> => {
        const existing = transactions.find(t => t.id === id);
        if (existing?.linkedInstallmentId || existing?.isPlanRefund) {
            const changesPayment = (Object.hasOwn(updates, 'amount') && updates.amount !== existing.amount)
                || (Object.hasOwn(updates, 'principalAmount') && (updates.principalAmount ?? existing.amount) !== (existing.principalAmount ?? existing.amount))
                || (['type', 'linkedDebtId', 'linkedPlanId', 'linkedInstallmentId', 'isPlanRefund'] as const).some(key => Object.hasOwn(updates, key) && updates[key] !== existing[key]);
            if (changesPayment) {
                toast.error(existing.isPlanRefund ? 'Undo this refund and record it again to change its amount or plan.' : 'Installment amounts and links are fixed. Delete the payment and edit the pending schedule first.');
                return { ok: false, reason: 'write-failed' };
            }
        }
        const next = { ...existing, ...updates };
        if (next.principalAmount !== undefined && (!Number.isFinite(next.principalAmount) || next.principalAmount < 0 || next.principalAmount > (next.amount ?? 0))) {
            toast.error('Principal must be between zero and the payment total.');
            return { ok: false, reason: 'write-failed' };
        }
        if (existing) {
            // SAFE MODE
            if (isMonthLocked(existing.date)) {
                toast.error("Cannot edit transaction in a closed month.");
                return { ok: false, reason: 'month-locked' };
            }
            if (updates.date && isMonthLocked(updates.date)) {
                toast.error("Cannot move transaction to a closed month.");
                return { ok: false, reason: 'month-locked' };
            }
            const futureProblem = futureBalanceProblem(next, getTodayLocalDateString(), existing);
            if (futureProblem) {
                toast.error(futureProblem);
                return { ok: false, reason: 'future-date' };
            }

            // FIXED: Use patchData to prevent overwriting concurrent updates
            //
            // Reported rather than discarded: AddExpenseModal's edit path used to
            // advance a subscription's renewalDate after calling this, and with a
            // void return it could not tell that the edit had been refused.
            //
            // Backend Cloud Function (onTransactionWrite) now handles all side-effects:
            // - Updating Linked Debt/Account balances (Amount changes)
            // - Updating BNPL Plan balances
            // - Updating BNPL Installment dates
            return (await patchData('transactions', id, updates))
                ? { ok: true }
                : { ok: false, reason: 'write-failed' };
        } else {
            console.error('Transaction not found for update');
            toast.error("Failed to update: Transaction not found");
            return { ok: false, reason: 'not-found' };
        }
    };

    // BL-O18: returned void, so both callers announced "deleted" whether or not
    // anything was. On a closed month the user saw the refusal toast and a success
    // toast side by side, saying opposite things about the same click.
    const deleteTransaction = async (id: string): Promise<boolean> => {
        if (!user) return false;
        const existing = transactions.find(row => row.id === id);
        if (existing && isMonthLocked(existing.date)) {
            toast.error('Cannot delete transaction from a closed month.');
            return false;
        }
        try {
            const moneyRef = doc(db, 'users', user.uid, 'transactions', id);
            await runTransaction(db, async transaction => {
                const money = await transaction.get(moneyRef);
                if (!money.exists()) return;
                const row = money.data() as Transaction;
                if (isMonthLocked(row.date)) throw new Error('Cannot delete transaction from a closed month.');
                const siblings: ReturnType<typeof doc>[] = [];
                const refundMonths = new Set([row.date?.slice(0, 7)]);
                if (row.isPlanRefund) {
                    if (!row.linkedDebtId || !row.linkedPlanId) throw new Error('Refund identity changed. Reload before retrying.');
                    const planRef = doc(db, 'users', user.uid, 'debts', row.linkedDebtId, 'bnpl_plans', row.linkedPlanId);
                    const snapshot = await transaction.get(planRef);
                    if (snapshot.exists()) {
                        const plan = snapshot.data() as BNPLPlan;
                        // B6: a refund can have one row per account or card. Undo
                        // takes them all back together, so each is reversed exactly.
                        const refundIds = refundRowIds(plan);
                        if (!refundIds.includes(id)) throw new Error('This refund no longer matches the plan.');
                        for (const otherId of refundIds.filter(other => other !== id)) {
                            const otherRef = doc(db, 'users', user.uid, 'transactions', otherId);
                            const other = await transaction.get(otherRef);
                            if (!other.exists()) continue;
                            const otherRow = other.data() as Transaction;
                            if (!otherRow.isPlanRefund || otherRow.linkedDebtId !== row.linkedDebtId || otherRow.linkedPlanId !== row.linkedPlanId) throw new Error('This refund no longer matches the plan.');
                            if (isMonthLocked(otherRow.date)) throw new Error('Cannot delete transaction from a closed month.');
                            refundMonths.add(otherRow.date?.slice(0, 7));
                            siblings.push(otherRef);
                        }
                        if (refundMonths.size > 15) throw new Error('This refund spans more than 15 months. Edit its refund rows to use the same month, then undo it again. Nothing was removed.');
                        const cancelled = new Set(plan.refundPendingInstallmentIds || []);
                        const installments = plan.installments.map(installment => cancelled.has(installment.id) && installment.status === 'cancelled'
                            ? { ...installment, status: 'pending' as const } : installment);
                        const remainingBalance = plan.refundRemainingBalance ?? installments.filter(installment => installment.status === 'pending').reduce((sum, installment) => sum + Math.round(installment.amount * 100), 0) / 100;
                        transaction.update(planRef, { installments, remainingBalance, status: remainingBalance > 0 ? 'active' : 'completed',
                            refundedDate: deleteField(), refundTransactionId: deleteField(), refundTransactionIds: deleteField(), refundPendingInstallmentIds: deleteField(), refundRemainingBalance: deleteField() });
                    }
                } else if (row.linkedInstallmentId && row.linkedDebtId && row.linkedPlanId) {
                    const plan = await transaction.get(doc(db, 'users', user.uid, 'debts', row.linkedDebtId, 'bnpl_plans', row.linkedPlanId));
                    if (plan.data()?.status === 'refunded') throw new Error('Undo the plan refund before deleting its payments.');
                }
                for (const sibling of siblings) transaction.delete(sibling);
                transaction.delete(moneyRef);
            });
            return true;
        } catch (error: any) {
            toast.error(error?.code ? 'Could not delete transaction. Please retry.' : error?.message || 'Could not delete transaction.');
            return false;
        }
    };
    const updateBudget = (updatedBudget: Budget): Promise<boolean> => {
        const category = updatedBudget.category.trim().toLowerCase();
        if (budgets.some(row => row.id !== updatedBudget.id && row.category.trim().toLowerCase() === category
            && (row.month || '') === (updatedBudget.month || ''))) {
            toast.error('This month already has that category. Edit its existing budget instead.');
            return Promise.resolve(false);
        }
        if (updatedBudget.month && isMonthLocked(updatedBudget.month)) {
            toast.error("Cannot edit budget in a closed month.");
            return Promise.resolve(false);
        }
        return updatedBudget.id ? patchData('budgets', updatedBudget.id, updatedBudget) : saveData('budgets', updatedBudget);
    };

    const addBudget = async (budget: Budget): Promise<boolean> => {
        if (budget.month && isMonthLocked(budget.month)) {
            toast.error("Cannot add budget to a closed month.");
            return false;
        }
        // BL-O53: this used to be void and dropped saveData's promise, so callers
        // could not tell a refused write from a stored one — which is how
        // auto-allocate came to announce success unconditionally.
        return saveData('budgets', budget);
    };

    const deleteBudget = async (id: string) => {
        const b = budgets.find(b => b.id === id);
        if (b?.month && isMonthLocked(b.month)) {
            toast.error("Cannot delete budget from a closed month.");
            return false;
        }

        // Optimistic UI update — keep the removed rows so a failed delete can
        // put back exactly those, and nothing else.
        const removed = budgets.filter(b => b.id === id || b.category === id);
        setBudgets(prev => prev.filter(b => b.id !== id && b.category !== id));

        if (!await deleteData('budgets', id)) {
            // Nothing changed in Firestore, so the snapshot listener will never
            // fire to correct this. Without restoring here the budget stays
            // missing from the UI until reload, looking successfully deleted.
            //
            // Restore only the removed rows, not a whole-array snapshot taken
            // before the await: the onTransactionWrite cascade rewrites
            // budget.spent constantly, so replacing the array would silently
            // roll back any budget the listener refreshed in the meantime.
            setBudgets(prev => {
                const missing = removed.filter(r => !prev.some(p => p.id === r.id));
                return missing.length ? [...prev, ...missing] : prev;
            });
            return false;
        }
        return true;
    };

    const addGoal = async (goal: Goal) => await saveData('goals', goal);

    const updateGoal = async (id: string, updates: Partial<Goal>, expectedSavedAmount?: number, expectedMonthlyContribution?: number): Promise<boolean> => {
        if ((expectedSavedAmount !== undefined && updates.savedAmount !== undefined)
            || (expectedMonthlyContribution !== undefined && updates.monthlyContribution !== undefined)) {
            if (!user) return false;
            const checked = goalSchema.partial().safeParse(updates);
            if (!checked.success) { toast.error('Check the goal values and date.'); return false; }
            const goalRef = doc(db, 'users', user.uid, 'goals', id);
            return commitWrite(runTransaction(db, async tx => {
                const goal = await tx.get(goalRef);
                if (!goal.exists()
                    || (updates.savedAmount !== undefined && expectedSavedAmount !== undefined && Math.round(goal.data().savedAmount * 100) !== Math.round(expectedSavedAmount * 100))
                    || (updates.monthlyContribution !== undefined && expectedMonthlyContribution !== undefined && Math.round((goal.data().monthlyContribution || 0) * 100) !== Math.round(expectedMonthlyContribution * 100))) {
                    throw new Error('Goal funding changed. Reopen the editor before correcting its balance.');
                }
                tx.update(goalRef, JSON.parse(JSON.stringify(checked.data)));
            }), 'correct goal balance');
        }
        return patchData('goals', id, updates);
    };

    const deleteGoal = async (id: string, confirmedAmount: number): Promise<boolean> => !!user
        && commitWrite(deleteGoalCommand(db, user.uid, id, confirmedAmount), 'delete goal', true);

    /** Earmark existing cash. The receipt makes a retried intent apply only once. */
    const contributeToGoal = async (id: string, amount: number, commandId: string, monthlyIncrease = 0): Promise<WriteResult> => {
        if (!user || !commandId || commandId.includes('/') || !Number.isFinite(amount) || !Number.isFinite(monthlyIncrease)
            || amount < 0 || monthlyIncrease < 0 || amount + monthlyIncrease <= 0) {
            toast.error('Enter a positive contribution or monthly increase.');
            return { ok: false, reason: 'write-failed' };
        }
        const amountCents = Math.round(amount * 100);
        const monthlyCents = Math.round(monthlyIncrease * 100);
        if (amountCents + monthlyCents <= 0) return { ok: false, reason: 'write-failed' };
        const goalRef = doc(db, 'users', user.uid, 'goals', id);
        const commandRef = doc(db, 'users', user.uid, 'goalCommands', commandId);
        const ok = await commitWrite(runTransaction(db, async tx => {
            const [goal, command] = await Promise.all([tx.get(goalRef), tx.get(commandRef)]);
            if (command.exists()) {
                const prior = command.data();
                if (prior.goalId !== id || prior.amountCents !== amountCents || prior.monthlyCents !== monthlyCents) throw new Error('Contribution command changed.');
                return;
            }
            if (!goal.exists()) throw new Error('Goal no longer exists.');
            const current = goal.data();
            const savedAmount = (Math.round(current.savedAmount * 100) + amountCents) / 100;
            const monthlyContribution = (Math.round((current.monthlyContribution || 0) * 100) + monthlyCents) / 100;
            goalSchema.pick({ savedAmount: true, monthlyContribution: true }).parse({ savedAmount, monthlyContribution });
            tx.update(goalRef, { savedAmount, monthlyContribution });
            tx.set(commandRef, { goalId: id, amountCents, monthlyCents });
        }), 'earmark goal contribution');
        return ok ? { ok: true } : { ok: false, reason: 'write-failed' };
    };

    // Goal contributions earmark existing cash; they intentionally create no money transaction.
    const finalizeMonth = async (closure: MonthlyClosure, commandId: string): Promise<WriteResult> => {
        const ok = !!user && await commitWrite(finalizeMonthCommand(db, user.uid, closure, commandId), 'close month', true);
        return ok ? { ok: true } : { ok: false, reason: 'write-failed' };
    };
    const reopenMonth = async (id: string): Promise<WriteResult> => {
        const ok = !!user && await commitWrite(reopenMonthCommand(db, user.uid, id), 'reopen month', true);
        return ok ? { ok: true } : { ok: false, reason: 'write-failed' };
    };
    const saveMonthDraft = (closure: MonthlyClosure): Promise<boolean> => user
        ? commitWrite(saveMonthDraftCommand(db, user.uid, closure), 'save month draft', true) : Promise.resolve(false);
    /** Nothing to wait for when the person did not change the number. */
    const typedBalanceReady = (kind: 'debts' | 'accounts', id: string, typed: number | undefined, loaded: number | undefined): Promise<void> =>
        typed === undefined || (loaded !== undefined && Math.round(typed * 100) === Math.round(loaded * 100)) ? Promise.resolve() : readyForTypedBalance(db, kind, id);
    const correctDebtBalance = (id: string, balance: number, expectedBalance: number, commandId: string): Promise<boolean> => user
        ? commitWrite(typedBalanceReady('debts', id, balance, expectedBalance).then(() => correctDebtBalanceCommand(db, user.uid, id, balance, expectedBalance, commandId, getTodayLocalDateString())), 'correct balance', true) : Promise.resolve(false);
    const editDebt = (loaded: Debt, edit: DebtDetailsEdit, correction: { balance: number; commandId: string } | null): Promise<boolean> => user
        ? commitWrite(editDebtCommand(db, user.uid, loaded, edit, correction, getTodayLocalDateString(),
            () => typedBalanceReady('debts', loaded.id, correction?.balance, loaded.balance)), 'edit debt', true) : Promise.resolve(false);
    const saveDebtPlan = async (plan: NonNullable<UserSettings['payoffPlan']>): Promise<boolean> => {
        if (!user || !['snowball', 'avalanche', 'hybrid'].includes(plan.strategy)
            || ![plan.extraPayment, plan.oneTimePayment].every(value => Number.isFinite(value) && value >= 0)) return false;
        return commitWrite(setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'),
            { debtStrategy: plan.strategy, payoffPlan: plan }, { merge: true }), 'save debt plan');
    };
    const prepareMonthlyBudgets = async (month: string, planned: Budget[]): Promise<boolean> => {
        if (!user || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false;
        const checked = planned.map(budget => budgetSchema.safeParse(budget));
        if (checked.some(result => !result.success)) { toast.error('Check the proposed budget limits.'); return false; }
        return commitWrite(runTransaction(db, async tx => {
            const closure = await tx.get(doc(db, 'users', user.uid, 'monthlyClosures', month));
            if (closure.data()?.isClosed || closure.data()?.status === 'finalized') throw new Error('Next month is already closed.');
            const rows = await Promise.all(planned.map(async budget => {
                const ref = doc(db, 'users', user.uid, 'budgets', resolveBudgetDocumentId({ ...budget, month }, budgets));
                return { ref, budget, snapshot: await tx.get(ref) };
            }));
            for (const row of rows) if (!row.snapshot.exists()) tx.set(row.ref, JSON.parse(JSON.stringify({ ...row.budget, id: row.ref.id })));
        }), 'prepare next month budgets', true);
    };

    const addAccount = async (account: Account): Promise<boolean> => {
        // Gated for the same reason updateAccount is: creating the linked Debt
        // for an account that was never stored leaves a liability on the books
        // with nothing behind it. This is reachable, not theoretical —
        // accountSchema caps `name` at 50 characters while debtSchema does not
        // and the modal input has no maxLength, so a 51-character card name
        // refuses the account and used to create the debt anyway.
        // DEBT_SPEC Part 6: no mirror is created any more.
        //
        // A liability account used to auto-create a matching Debt here
        // ("AUTO-SYNC: If account is a liability, create a corresponding Debt"),
        // so one obligation existed as two documents kept in step by best-effort
        // companion writes. That is the root cause BL-O54 papered over, and it
        // is what made deleting either side hazardous (BL-O120).
        //
        // Nothing replaces it: `ACCOUNT_TYPES` no longer offers a liability, so
        // an account reaching this function is money held, not money owed.
        // Existing mirrors are retired by `reconcileAccountDebtMirrors`, not
        // here — a repair a user runs deliberately, not a silent rewrite on the
        // next unrelated account save.
        return saveData('accounts', account);
    };

    const updateAccount = async (id: string, updates: Partial<Account>, expectedBalance?: number): Promise<boolean> => {
        if (!user) return false;
        if (updates.balance !== undefined) {
            return commitWrite(typedBalanceReady('accounts', id, updates.balance, expectedBalance)
                .then(() => editAccountBalanceCommand(db, user.uid, id, updates, expectedBalance)), 'update account', true);
        }

        if (!accounts.some(a => a.id === id)) {
            console.error('updateAccount: Account not found');
            return false;
        }

        // Retired account/debt mirrors are handled by reconcileAccountDebtMirrors.
        return Object.keys(updates).length === 0 || patchData('accounts', id, updates);
    };

    const deleteAccount = (id: string) => {
        // AUTO-SYNC: a linked debt goes with its account, by the one delete that
        // also takes its plans and keeps the note of a card (BL-O449).
        const linkedDebt = debts.find(d => d.linkedAccountId === id);
        if (linkedDebt) void deleteDebt(linkedDebt.id);
        else void deleteData('accounts', id);
    };

    const addSubscription = (sub: Subscription) => saveData('subscriptions', sub);

    const updateSubscription: FinanceContextType['updateSubscription'] = (id, updates, edit) => {
        const scheduleKeys = ['renewalDate', 'frequency', 'cost', 'startDate', 'endDate'] as const;
        if (!edit && !scheduleKeys.some(key => Object.hasOwn(updates, key))) return patchData('subscriptions', id, updates);
        if (!user) return Promise.resolve(false);
        // Save the old schedule and the edit together; a stale form cannot erase history.
        return commitWrite(runTransaction(db, async tx => {
            const ref = doc(db, 'users', user.uid, 'subscriptions', id);
            const snapshot = await tx.get(ref);
            const current = snapshot.exists() ? { ...snapshot.data(), id } as Subscription : null;
            if (edit) {
                // Compare values on every transaction attempt. Firestore reads return new arrays and maps.
                const sameValue = (opened: unknown, stored: unknown): boolean => {
                    if (Object.is(opened, stored)) return true;
                    if (!opened || !stored || typeof opened !== 'object' || typeof stored !== 'object'
                        || Array.isArray(opened) !== Array.isArray(stored)) return false;
                    const entries = Object.entries(opened);
                    return entries.length === Object.keys(stored).length && entries.every(([key, value]) =>
                        Object.hasOwn(stored, key) && sameValue(value, (stored as Record<string, unknown>)[key]));
                };
                if (!current || !sameValue(edit.opened, current)) {
                    throw new Error('This subscription changed while you were editing, so reopen Edit and try again.');
                }
            }
            if (!current) throw new Error('Subscription no longer exists.');
            const patch = subscriptionSchema.partial().parse({ ...updates, ...edit?.lifecyclePatch });
            if (scheduleKeys.some(key => Object.hasOwn(patch, key) && patch[key] !== current[key])) {
                let effectiveUntil = getTodayLocalDateString();
                // Never change an already-settled future bill either. Keep the old
                // schedule through it; all older months (closed or open) stay frozen.
                // Explicit links nominate their due month; legacy payments can
                // settle only in their own month. Never project an unbounded future.
                const today = effectiveUntil;
                const paidMonths = new Set(transactions.filter(t => subscriptionOwnsPayment(current, t, subscriptions))
                    .map(t => (t.linkedSubscriptionDate || t.date).slice(0, 7)).filter(month => month >= today.slice(0, 7)));
                for (const month of paidMonths) {
                    const d = parseLocalDate(`${month}-01`);
                    for (const status of subscriptionPaymentStatus(current, transactions, d.getFullYear(), d.getMonth(), subscriptions)) {
                        if (!status.isPaid || status.projectedDate < today) continue;
                        const due = parseLocalDate(status.projectedDate);
                        const after = formatLocalDateString(new Date(due.getFullYear(), due.getMonth(), due.getDate() + 1));
                        if (after > effectiveUntil) effectiveUntil = after;
                    }
                }
                for (const closure of monthlyClosures.filter(c => c.status ? c.status === 'finalized' : c.isClosed)) {
                    const after = `${closure.id}-01`;
                    const d = parseLocalDate(after);
                    const nextMonth = formatLocalDateString(new Date(d.getFullYear(), d.getMonth() + 1, 1));
                    if (nextMonth > effectiveUntil) effectiveUntil = nextMonth;
                }
                const history = current.scheduleHistory || [];
                if (history.at(-1)?.effectiveUntil && history.at(-1)!.effectiveUntil > effectiveUntil) effectiveUntil = history.at(-1)!.effectiveUntil;
                const { renewalDate, frequency, cost, startDate, endDate } = current;
                patch.scheduleHistory = history.at(-1)?.effectiveUntil === effectiveUntil ? history
                    : [...history, { effectiveUntil, renewalDate, frequency, cost, startDate, endDate }];
            }
            tx.update(ref, JSON.parse(JSON.stringify(patch)));
        }), 'update subscription schedule', true);
    };

    const changeSubscriptionLifecycle = (id: string, action: SubscriptionLifecycleAction): Promise<boolean> => {
        if (!user) return Promise.resolve(false);
        return commitWrite(runTransaction(db, async tx => {
            const ref = doc(db, 'users', user.uid, 'subscriptions', id);
            const snapshot = await tx.get(ref);
            if (!snapshot.exists()) throw new Error('Subscription no longer exists.');
            const patch = subscriptionSchema.partial().parse(subscriptionLifecyclePatch(snapshot.data(), action, getTodayLocalDateString()));
            tx.update(ref, patch);
        }), 'change subscription lifecycle', true);
    };

    const deleteSubscription = (id: string) => deleteData('subscriptions', id);

    const addDebt = (debt: Debt) => saveData('debts', debt);

    const updateDebt = async (id: string, updates: Partial<Debt>) => {
        // FIXED: Use patchData to prevent stale overwrites (Atomic Update)
        return await patchData('debts', id, updates);
    };

    const deleteDebt = async (id: string) => {
        // Find existing debt to check for linked account
        const existingDebt = debts.find(d => d.id === id);
        if (!user || !existingDebt) return; // Already gone, for example in another tab.

        // BL-O109: take the plans with it.
        //
        // Firestore does not delete a subcollection with its parent, and nothing
        // else did either — so deleting a BNPL provider left its plans behind,
        // still matching the collection-group query (`userId`, `status: active`)
        // that feeds the calendar, the obligations card and Safe-to-Spend. They
        // rendered forever as "<merchant> (Unknown Provider)" with no UI
        // anywhere that could reach them: undeletable ghosts holding real money.
        //
        // One batch: the plans, the debt, its linked account and the note of a
        // card go together or not at all.
        const batch = writeBatch(db);
        if (existingDebt.type === 'bnpl') {
            try {
                const plansSnap = await getDocs(
                    collection(db, 'users', user.uid, 'debts', id, 'bnpl_plans')
                );
                plansSnap.docs.forEach(d => batch.delete(d.ref));
            } catch (error) {
                console.error('[deleteDebt] could not read BNPL plans', error);
                toast.error('Could not delete this provider’s plans — nothing was removed.');
                return;
            }
        }

        batch.delete(doc(db, 'users', user.uid, 'debts', id));
        if (existingDebt.linkedAccountId) batch.delete(doc(db, 'users', user.uid, 'accounts', existingDebt.linkedAccountId));
        // BL-O449: the payments of a deleted card stay card payments. Their rows
        // cannot be marked, because a closed month refuses the change.
        if (existingDebt.type === 'credit_card') batch.set(doc(db, 'users', user.uid, 'deletedCards', id), { id, type: 'credit_card' });
        void commitWrite(batch.commit(), `delete debt ${id}`);
    };

    const addIncomeSource = (source: Omit<IncomeSource, 'id'>) => {
        const newSource = { ...source, id: crypto.randomUUID() };
        return saveData('incomeSources', newSource);
    };

    const updateIncomeSource = async (id: string, updates: Partial<IncomeSource>) => {
        if (!user) return false;
        try {
            // Invoice arrays have their own transactional mutation path.
            const { pendingInvoices: _invoices, id: _id, ...fields } = incomeSourceSchema.partial().parse(updates);
            const clean = JSON.parse(JSON.stringify(fields));
            return await commitWrite(updateIncomeSourceCommand(db, user.uid, id, clean, isMonthLocked), 'update income source', true);
        } catch (error: any) {
            toast.error(error?.message || 'Could not update income source.');
            return false;
        }
    };
    const deleteIncomeSource = (id: string) => deleteData('incomeSources', id);

    const logIncome = async (sourceId: string, amount: number, date: string, description: string, overrideCategory?: string, sourceAccountId?: string, transactionId?: string): Promise<WriteResult> => {
        if (!user) return { ok: false, reason: 'write-failed' };
        if (isMonthLocked(date)) {
            toast.error('Cannot add transaction to a closed month.');
            return { ok: false, reason: 'month-locked' };
        }
        const futureProblem = futureBalanceProblem({ type: 'income', date, sourceAccountId }, getTodayLocalDateString());
        if (futureProblem) {
            toast.error(futureProblem);
            return { ok: false, reason: 'future-date' };
        }
        const source = incomeSources.find(s => s.id === sourceId);
        try {
            const row = JSON.parse(JSON.stringify(transactionSchema.parse({
                id: transactionId ?? crypto.randomUUID(), date, amount,
                description: description || `${source?.name || 'Income'} Payment`,
                category: overrideCategory || source?.name || 'Income',
                type: 'income', sourceId: source?.id, sourceAccountId
            })));
            const batch = writeBatch(db);
            batch.set(doc(db, 'users', user.uid, 'transactions', row.id), row);
            if (source) batch.update(doc(db, 'users', user.uid, 'incomeSources', source.id), { lastReceived: date });
            return await commitWrite(batch.commit(), 'log income')
                ? { ok: true } : { ok: false, reason: 'write-failed' };
        } catch {
            toast.error('Could not record income. Check the values and try again.');
            return { ok: false, reason: 'write-failed' };
        }
    };
    const addExpense = async (expense: { amount: number; principalAmount?: number; transactionId?: string; category: string; date: string; description: string; isRecurring?: boolean; linkedDebtId?: string; linkedPlanId?: string; linkedInstallmentId?: string; linkedSubscriptionId?: string; linkedSubscriptionDate?: string; sourceAccountId?: string; sourceDebtId?: string }): Promise<WriteResult> => {
        return addTransaction({
            date: expense.date,
            amount: expense.amount,
            principalAmount: expense.principalAmount,
            description: expense.description,
            category: expense.category,
            type: 'expense',
            isRecurring: expense.isRecurring,
            linkedDebtId: expense.linkedDebtId,
            linkedPlanId: expense.linkedPlanId,
            linkedInstallmentId: expense.linkedInstallmentId,
            linkedSubscriptionId: expense.linkedSubscriptionId,
            linkedSubscriptionDate: expense.linkedSubscriptionDate,
            sourceAccountId: expense.sourceAccountId,
            // Spec B8: charged TO a liability rather than paid FROM an asset.
            sourceDebtId: expense.sourceDebtId
        }, expense.transactionId);

        // Handle Linked Debt Payment
        // Handle Linked Debt Payment
        // MOVED TO BACKEND: onTransactionWrite trigger now handles this logic automatically.
    };

    const mutateInvoices = async (sourceId: string, change: (invoices: Invoice[]) => Invoice[]): Promise<boolean> => {
        if (!user) return false;
        try {
            const ref = doc(db, 'users', user.uid, 'incomeSources', sourceId);
            await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(ref);
                if (!snapshot.exists()) throw new Error('Income source no longer exists');
                const existing: Invoice[] = snapshot.data().pendingInvoices || [];
                const invoices = change(existing);
                const invoiceSchema = incomeSourceSchema.shape.pendingInvoices.unwrap().element;
                const validated = invoices.map(invoice => {
                    const storedZero = invoice.amount === 0 &&
                        existing.some(saved => saved.id === invoice.id && saved.amount === 0);
                    return (storedZero ? legacyZeroInvoiceSchema : invoiceSchema).parse(invoice);
                });
                transaction.update(ref, { pendingInvoices: validated });
            });
            return true;
        } catch (error: any) {
            toast.error(error?.message || 'Could not save invoice. Please retry.');
            return false;
        }
    };

    const addInvoice = (sourceId: string, invoice: Omit<Invoice, 'id'>, invoiceId: string = crypto.randomUUID()) => {
        const { amount, description, dueDate } = invoice;
        return mutateInvoices(sourceId, invoices => invoices.some(i => i.id === invoiceId) ? invoices : [
            ...invoices, { id: invoiceId, amount, description, dueDate, status: 'pending' },
        ]);
    };
    const payInvoice = async (sourceId: string, invoiceId: string, date: string, sourceAccountId?: string): Promise<WriteResult> => {
        if (!user) return { ok: false, reason: 'write-failed' };
        if (isMonthLocked(date)) {
            toast.error('Cannot add transaction to a closed month.');
            return { ok: false, reason: 'month-locked' };
        }
        const futureProblem = futureBalanceProblem({ type: 'income', date, sourceAccountId }, getTodayLocalDateString());
        if (futureProblem) {
            toast.error(futureProblem);
            return { ok: false, reason: 'future-date' };
        }
        try {
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([sourceId, invoiceId])));
            const id = `invoice_${Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')}`;
            const sourceRef = doc(db, 'users', user.uid, 'incomeSources', sourceId);
            const paymentRef = doc(db, 'users', user.uid, 'transactions', id);
            await runTransaction(db, async transaction => {
                const sourceSnap = await transaction.get(sourceRef);
                const paymentSnap = await transaction.get(paymentRef);
                const source = sourceSnap.data() as IncomeSource | undefined;
                const invoice = source?.pendingInvoices?.find(i => i.id === invoiceId);
                if (!source || !invoice) throw new Error('Invoice no longer exists');
                // Existing/legacy paid invoices cannot generate another deposit.
                if (paymentSnap.exists() || invoice.status === 'paid') return;
                const row = JSON.parse(JSON.stringify(transactionSchema.parse({
                    id, date, amount: invoice.amount, description: invoice.description,
                    category: source.name, type: 'income', sourceId, linkedInvoiceId: invoiceId, sourceAccountId
                })));
                transaction.set(paymentRef, row);
                transaction.update(sourceRef, { lastReceived: date, pendingInvoices: source.pendingInvoices!.map(i =>
                    i.id === invoiceId ? { ...i, status: 'paid', paidAmount: row.amount, transactionId: id, paidDate: date } : i) });
            });
            return { ok: true };
        } catch {
            toast.error('Could not record invoice payment. Please retry.');
            return { ok: false, reason: 'write-failed' };
        }
    };
    const updateInvoice = (sourceId: string, invoiceId: string, updates: Partial<Invoice>) =>
        mutateInvoices(sourceId, invoices => invoices.map(invoice => {
            if (invoice.id !== invoiceId) return invoice;
            if (invoice.status === 'paid') throw new Error('Edit the linked income entry to correct a paid invoice.');
            return { ...invoice, description: updates.description ?? invoice.description,
                amount: updates.amount ?? invoice.amount, dueDate: updates.dueDate ?? invoice.dueDate };
        }));

    const deleteInvoice = (sourceId: string, invoiceId: string) =>
        mutateInvoices(sourceId, invoices => {
            if (invoices.find(i => i.id === invoiceId)?.status === 'paid') throw new Error('Delete the linked income entry before removing a paid invoice.');
            return invoices.filter(i => i.id !== invoiceId);
        });
    // BL-O102: `addSinkingFund`, `updateSinkingFund` and `deleteSinkingFund` lived
    // here, writing the separate `sinkingFunds` collection. They were the last
    // writers to it once SinkingFundsList and MonthEndWizard were pointed at
    // `goals`, and they had no callers outside this file even before that. Removed
    // so nothing can put a document back into a collection the migration above is
    // draining. Sinking funds are goals; use addGoal / updateGoal / deleteGoal.
    //
    // The `sinkingFunds` SUBSCRIPTION is deliberately kept: the migration needs to
    // see anything still stranded there. It can go once no account has any left.

    // BL-O17: `contributeToFund` lived here — same story as contributeToGoal above.

    const saveBudgetIncome = async (month: string, basis: BudgetIncomeBasis): Promise<boolean> => {
        if (!user || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
            || !['current', 'average', 'lowest'].includes(basis.incomeSource)
            || (basis.manualIncome !== null && (!Number.isFinite(basis.manualIncome) || basis.manualIncome < 0))) return false;
        return commitWrite(setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
            budgetIncomeByMonth: { [month]: basis }
        }, { merge: true }), 'save budget income');
    };

    const handleSetBudgetStrategy = async (strategy: string): Promise<boolean> => {
        if (!user) return false;
        return commitWrite(setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
            budgetStrategy: strategy
        }, { merge: true }), 'save budget strategy');
    };

    const handleSetBudgetActive = async (active: boolean): Promise<boolean> => {
        if (!user) return false;
        return commitWrite(setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
            budgetActive: active
        }, { merge: true }), 'save budget status');
    };

    const handleSetDebtStrategy = async (strategy: 'snowball' | 'avalanche' | 'hybrid') => {
        if (!user) return;
        setDebtStrategy(strategy);
        await setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
            debtStrategy: strategy
        }, { merge: true });
    };

    // Complete Onboarding - Mark user as having completed onboarding
    const completeOnboarding = async () => {
        if (!user) return;

        try {
            await setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
                onboardingCompleted: true
            }, { merge: true });

            setOnboardingCompleted(true);
            if (import.meta.env.DEV) console.log("Onboarding marked as complete");
        } catch (error) {
            if (import.meta.env.DEV) console.error("Error completing onboarding:", error);
            toast.error('Failed to save onboarding status');
            throw error;
        }
    };

    // Auto-Sync Budget Spend (Fix for "Already Paid" items)
    /**
     * Asks the SERVER to recompute this user's budget.spent.
     *
     * BL-O69 / BL-O42: this used to be a THIRD writer, running its own
     * batch.commit() with its own matching rule (category OR description,
     * lowercased, always the CURRENT month regardless of which month was on
     * screen). It fought the trigger and the nightly reconcile.
     *
     * It now calls the same `reconcileBudgetsForUser` the 03:10 schedule runs,
     * so there is still exactly ONE rule — it just no longer has to wait until
     * 3am. That gap was real: values stored under the old rules are wrong, and
     * Budget.tsx now READS the stored field rather than recomputing it, so
     * without this a stale figure would sit on screen all day.
     */
    const refreshBudgetSpend = async (): Promise<void> => {
        if (!user) return;
        try {
            const { httpsCallable } = await import('firebase/functions');
            const { functions } = await import('../config/firebase');
            const reconcile = httpsCallable(functions, 'reconcileMyBudgets');
            await reconcile();
            // The snapshot listener picks up whatever it corrected.
        } catch (error) {
            // Deliberately quiet: this is a background freshening the user did
            // not ask for. The stored figure stays as it is and the nightly run
            // will heal it.
            if (import.meta.env.DEV) console.error('[refreshBudgetSpend] reconcile failed', error);
        }
    };

    // BL-O3: the auto-recalc-on-every-transaction-change effect is GONE.
    // The onTransactionWrite trigger owns incremental spent updates; the
    // nightly reconcileBudgetsDaily function heals drift and handles the
    // monthly scope for global budgets (see BUG_LEDGER BL-O3 trap note).
    // refreshBudgetSpend stays available for explicit on-demand refresh
    // (Budget page mount, AddExpenseModal) — low-volume, user-triggered.

    /**
     * Phase 8: Auto-Graduation Trigger
     * Checks if any "In School" loans have passed their Graduation Date
     */
    useEffect(() => {
        if (!user || loading || !migrationReady || debts.length === 0) return;

        // Lazy load the import to avoid circular dependencies if any, or just use the logic directly?
        // Actually, we need to import it at the top. But since I can't easily edit top and bottom in one go without full file read...
        // I will implement the check logic inline here for safety and simplicity, mirroring the util.
        // OR I can use the util request in a previous step?
        // Let's rely on importing it. I will add the import in a separate tool call if needed, but `replace_file_content` can't do two disparate blocks.
        // To be safe and atomic, I'll inline the simple date check logic here. It's only 10 lines.

        const checkGraduation = async () => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const todayStr = getTodayLocalDateString();
            const updates: Promise<boolean>[] = [];
            let graduatedCount = 0;

            debts.forEach(debt => {
                if (debt.type === 'student_loan' && debt.studentLoanDetails?.status === 'in_school') {
                    const gradDateStr = debt.studentLoanDetails.graduationDate;
                    if (gradDateStr) {
                        // Parse "YYYY-MM-DD" strictly to avoid timezone shifts
                        const [y, m, d] = gradDateStr.split('-').map(Number);
                        const gradDate = new Date(y, m - 1, d);
                        gradDate.setHours(0, 0, 0, 0);

                        if (gradDate <= today) {
                            // B7 (BL-O146): this saved the whole debt from this
                            // copy, balance and loan map included, so a payment or
                            // interest that reached the server after the copy was
                            // read was undone. The command changes the status only,
                            // and decides again from the stored loan.
                            updates.push(commitWrite(
                                graduateStudentLoanCommand(db, user.uid, debt.id, todayStr).then(changed => { if (changed) graduatedCount++; }),
                                `graduate debts/${debt.id}`,
                                true
                            ));
                        }
                    }
                }
            });

            if (updates.length > 0) {
                // Only celebrate the loans that actually changed. commitWrite
                // has already toasted anything that failed.
                await Promise.all(updates);
                const saved = graduatedCount;
                if (saved > 0) {
                    toast.success(`🎓 ${saved} Student Loan${saved > 1 ? 's' : ''} graduated to Repayment!`, {
                        icon: '🎉',
                        duration: 6000
                    });
                }
            }
        };

        // Run once on load (debts change shouldn't trigger this infinitely because we change status inside)
        // We rely on status check to prevent loops (once status is 'repayment', it won't trigger again)
        void checkGraduation();

    }, [debts, loading, migrationReady, user]);


    // Both spending surfaces use current cash, earmarks and unpaid obligations.
    const cashAvailabilityBreakdown = React.useMemo(() => cashAvailability({
        accounts, subscriptions, debts, goals, transactions, bnplPlans: bnplPlanRecords, today: new Date()
    }), [accounts, subscriptions, debts, goals, transactions, bnplPlanRecords]);
    const projectedSafeToSpend = cashAvailabilityBreakdown.available;
    // --- BNPL HELPER FUNCTIONS ---


    // --- BNPL HELPER FUNCTIONS (V2: Sub-collections) ---

    // 1. Recalculate Debt Balance (Aggregation)
    // Sums all ACTIVE plans to update debt.balance
    // Sums all CURRENT MONTH installments to update debt.minPayment
    // 1. Recalculate Debt Balance (Aggregation) - REMOVED (Moved to Backend Trigger: onBNPLPlanWrite)
    // const recalculateDebtBalance = async (debtId: string) => { ... }

    /**
     * BL-O114: BNPL plans were the one collection that bypassed validation.
     *
     * Every other collection goes through `saveData`/`patchData`, which run the
     * Zod schema before writing. The three BNPL writers called `setDoc` and
     * `updateDoc` directly, so a plan could reach Firestore with a negative
     * remaining balance, a malformed date, or a missing merchant — money data
     * with no gate in front of it. `bnplPlanSchema` existed the whole time and
     * was only ever reached indirectly, through `debtSchema`'s LEGACY array.
     *
     * These throw on invalid input rather than stripping it: the callers below
     * are inside try/catch and report failure to the user, which is the right
     * outcome for a write that would have stored something untrue.
     */
    const validatePlan = (plan: unknown) => bnplPlanSchema.parse(plan);
    const validateInstallments = (installments: unknown) =>
        bnplInstallmentsSchema.parse(installments);
    /** A partial plan payload — an edit need not carry every field. */
    const validatePlanPatch = (patch: unknown) => bnplPlanSchema.partial().parse(patch);

    // 2. Add Plan (Sub-collection)
    const addBNPLPlan = async (debtId: string, plan: any) => {
        if (!user) {
            toast.error("User not found");
            return false;
        }

        const planId = plan.id || crypto.randomUUID();
        const newPlan = {
            ...plan,
            id: planId,
            status: 'active',
            userId: user.uid // Critical for Collection Group Queries
        };

        try {
            // Write to sub-collection
            await setDoc(doc(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans', planId), validatePlan(newPlan));

            // Recalculate parent totals -> Handled by Backend Trigger

            toast.success("Plan added successfully");
            return true;
        } catch (error) {
            console.error("Failed to add BNPL plan", error);
            toast.error("Failed to add plan");
            return false;
        }
    };

    // 3. Subscribe (Real-time listener for UI)
    const subscribeToBNPLPlans = useCallback((debtId: string, callback: (plans: BNPLPlan[] | null, ready: boolean, failed?: boolean) => void) => {
        if (!user) return () => { };

        const q = query(collection(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans'));
        let active = true;
        const unsubscribe = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
            if (!active) return;
            const plans = snapshot.docs.map(d => d.data() as BNPLPlan);
            callback(plans, !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites);
        }, () => {
            if (active) callback(null, false, true);
        });
        return () => { active = false; unsubscribe(); };
    }, [user?.uid]);

    // 4. Pay Installment
    const payBNPLInstallment = async (debtId: string, planId: string, installmentId: string, paymentDate?: string, sourceAccountId?: string, sourceDebtId?: string): Promise<WriteResult> => {
        if (!user) return { ok: false, reason: 'write-failed' };
        const date = paymentDate || getTodayLocalDateString();
        if (isMonthLocked(date)) {
            toast.error('Cannot add transaction to a closed month.');
            return { ok: false, reason: 'month-locked' };
        }
        const futureProblem = futureBalanceProblem(
            { type: 'expense', date, linkedDebtId: debtId, sourceAccountId, sourceDebtId },
            getTodayLocalDateString()
        );
        if (futureProblem) {
            toast.error(futureProblem);
            return { ok: false, reason: 'future-date' };
        }
        try {
            const id = await bnplPaymentId(debtId, planId, installmentId);
            const planRef = doc(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans', planId);
            const paymentRef = doc(db, 'users', user.uid, 'transactions', id);
            await runTransaction(db, async transaction => {
                const planSnap = await transaction.get(planRef);
                const paymentSnap = await transaction.get(paymentRef);
                const plan = planSnap.data() as BNPLPlan | undefined;
                const installment = plan?.installments.find(row => row.id === installmentId);
                if (!plan || !installment) throw new Error('Installment no longer exists.');
                if (paymentSnap.exists() || installment.status === 'paid') return;
                if (plan.status !== 'active' || installment.status !== 'pending') throw new Error('This installment is not payable.');
                const row = JSON.parse(JSON.stringify(transactionSchema.parse({
                    id, type: 'expense', amount: installment.amount, date,
                    description: `BNPL Payment: ${plan.merchant}`, category: 'Debt',
                    linkedDebtId: debtId, linkedPlanId: planId, linkedInstallmentId: installmentId,
                    sourceAccountId, sourceDebtId
                })));
                transaction.set(paymentRef, row);
            });
            toast.success('Payment recorded');
            return { ok: true };
        } catch (error: any) {
            toast.error(error?.code ? 'Could not record installment payment. Please retry.' : error?.message || 'Payment failed. Please retry.');
            return { ok: false, reason: 'write-failed' };
        }
    };
    /**
     * The refund's money rows and the cancellation commit together.
     *
     * B6 (`BL-O145`): one row per account or card the paid money came from,
     * read from the payment rows inside this transaction, never from the
     * browser's copy. A paid installment with no recorded source sends nothing
     * back unless `unrecordedTo` says where. Every row id is stable per
     * destination, so a retry, or a second tab, cannot write a part twice.
     */
    const refundBNPLPlan = async (
        debtId: string, planId: string, refundDate?: string,
        options: { unrecordedTo?: RefundDestination | null; expected?: string } = {}
    ): Promise<WriteResult> => {
        if (!user) return { ok: false, reason: 'write-failed' };
        const date = refundDate || getTodayLocalDateString();
        if (!transactionSchema.shape.date.safeParse(date).success) {
            toast.error('Pick a valid refund date.');
            return { ok: false, reason: 'write-failed' };
        }
        if (isMonthLocked(date)) {
            toast.error('Cannot add transaction to a closed month.');
            return { ok: false, reason: 'month-locked' };
        }
        const futureProblem = futureBalanceProblem(
            { date, linkedDebtId: debtId, isPlanRefund: true },
            getTodayLocalDateString()
        );
        if (futureProblem) {
            toast.error(futureProblem);
            return { ok: false, reason: 'future-date' };
        }
        try {
            const planRef = doc(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans', planId);
            const transactionRef = (id: string) => doc(db, 'users', user.uid, 'transactions', id);
            const recorded = await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(planRef);
                if (!snapshot.exists()) throw new Error('Plan not found.');
                const plan = snapshot.data() as BNPLPlan;
                if (plan.status === 'refunded') return false;
                if (plan.status === 'cancelled') throw new Error('This plan is already cancelled.');
                for (const installment of plan.installments.filter(row => row.status === 'pending')) {
                    const paymentId = await bnplPaymentId(debtId, planId, installment.id);
                    const payment = await transaction.get(transactionRef(paymentId));
                    if (payment.exists()) throw new Error('A payment is still processing. Wait for its balance to update before refunding.');
                }
                const payments: Record<string, RefundPaymentRow[]> = {};
                for (const installment of plan.installments.filter(row => row.status === 'paid')) {
                    const rows: RefundPaymentRow[] = [];
                    for (const paymentId of paymentIdsFor(installment, debtId, planId, transactions)) {
                        const payment = await transaction.get(transactionRef(paymentId));
                        const row = payment.data() as Transaction | undefined;
                        if (!row || row.type !== 'expense' || row.linkedPlanId !== planId || row.linkedDebtId !== debtId || row.linkedInstallmentId !== installment.id) throw new Error('A payment is still processing. Wait for its balance to update before refunding.');
                        rows.push(row);
                    }
                    payments[installment.id] = rows; // Empty: a historical paid entry without a ledger row.
                }
                // Money only goes to an account or card that exists now. Sara's
                // own pick must be a cash account or a credit card.
                const candidates = new Map<string, RefundDestination>();
                for (const row of Object.values(payments).flat()) {
                    if (row.sourceAccountId) candidates.set(`account:${row.sourceAccountId}`, { kind: 'account', id: row.sourceAccountId });
                    if (row.sourceDebtId) candidates.set(`card:${row.sourceDebtId}`, { kind: 'card', id: row.sourceDebtId });
                }
                if (options.unrecordedTo) candidates.set(destinationKey(options.unrecordedTo), options.unrecordedTo);
                const existing = new Set<string>();
                for (const [key, destination] of candidates) {
                    const target = await transaction.get(doc(db, 'users', user.uid, destination.kind === 'account' ? 'accounts' : 'debts', destination.id));
                    if (target.exists()) existing.add(key);
                    if (options.unrecordedTo && key === destinationKey(options.unrecordedTo)) {
                        // A stale pick is refused here, from this read, before anything is written.
                        const data = target.data();
                        if (!data) throw new Error('The place you picked for the unrecorded payments no longer exists. Pick again.');
                        if (destination.kind === 'account' ? isLiabilityAccount(data as Account) : (data as Debt).type !== 'credit_card') {
                            throw new Error('Pick a cash account or a credit card for the unrecorded payments.');
                        }
                    }
                }
                const split = splitPlanRefund(plan.installments, payments, { unrecordedTo: options.unrecordedTo, sourceExists: destination => existing.has(destinationKey(destination)) });
                if (options.expected !== undefined && refundFingerprint(split) !== options.expected) {
                    throw new Error('Payments on this plan changed while the refund was open. Close it and open Refund again to see where the money goes.');
                }
                const rows = refundRows(split, { debtId, planId, merchant: plan.merchant, date });
                const ids = await Promise.all(rows.map(({ key }) => bnplRefundId(debtId, planId, key)));
                // Every id a refund of this plan can use is free, or a write is refused.
                for (const id of new Set([...ids, await bnplRefundId(debtId, planId)])) {
                    if ((await transaction.get(transactionRef(id))).exists()) throw new Error('An earlier refund of this plan is still being undone. Reload and try again.');
                }
                // Validate every part before scheduling even the first write.
                const validatedRows = rows.map(({ row }, index) => {
                    const parsed = transactionSchema.safeParse({ ...row, id: ids[index] });
                    if (!parsed.success) throw new Error('The refund details are invalid. Check the date and payment amounts before trying again.');
                    return JSON.parse(JSON.stringify(parsed.data));
                });
                validatedRows.forEach((row, index) => transaction.set(transactionRef(ids[index]), row));
                transaction.update(planRef, {
                    installments: plan.installments.map(installment => installment.status === 'pending' ? { ...installment, status: 'cancelled' } : installment),
                    refundPendingInstallmentIds: plan.installments.filter(installment => installment.status === 'pending').map(installment => installment.id),
                    refundTransactionId: ids[0], refundTransactionIds: ids,
                    refundRemainingBalance: plan.remainingBalance, refundedDate: date, remainingBalance: 0, status: 'refunded', userId: user.uid
                });
                return true;
            });
            if (recorded) toast.success('Refund recorded. Remaining installments cancelled.');
            return { ok: true };
        } catch (error: any) {
            toast.error(error?.code ? 'Could not record refund. Please retry.' : error?.message || 'Refund failed. Please retry.');
            return { ok: false, reason: 'write-failed' };
        }
    };
    /** Move a pending date against the current schedule, preserving other edits. */
    const rescheduleBNPLInstallment = async (
        debtId: string, planId: string, installmentId: string, newDueDate: string
    ): Promise<WriteResult> => {
        if (!user) return { ok: false, reason: 'write-failed' };
        if (!transactionSchema.shape.date.safeParse(newDueDate).success) {
            toast.error('Pick a valid date');
            return { ok: false, reason: 'write-failed' };
        }
        try {
            const planRef = doc(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans', planId);
            const paymentId = await bnplPaymentId(debtId, planId, installmentId);
            await runTransaction(db, async transaction => {
                const planSnap = await transaction.get(planRef);
                const payment = await transaction.get(doc(db, 'users', user.uid, 'transactions', paymentId));
                const plan = planSnap.data() as BNPLPlan | undefined;
                const target = plan?.installments.find(row => row.id === installmentId);
                if (!plan || !target) throw new Error('Installment not found');
                if (payment.exists()) throw new Error('A payment is still processing. Wait for its balance to update before rescheduling.');
                if (plan.status !== 'active' || target.status !== 'pending') throw new Error('Only pending installments in an active plan can be rescheduled.');
                if (target.dueDate === newDueDate) return;
                const installments = plan.installments.map(row => row.id === installmentId
                    ? { ...row, dueDate: newDueDate, originalDueDate: row.originalDueDate || row.dueDate } : row);
                transaction.update(planRef, { installments: validateInstallments(installments) });
            });
            toast.success('Installment rescheduled');
            return { ok: true };
        } catch (error: any) {
            toast.error(error?.code ? 'Could not reschedule that installment. Please retry.' : error?.message || 'Could not reschedule that installment');
            return { ok: false, reason: 'write-failed' };
        }
    };
    const addLoanAllocation = async (allocation: Omit<LoanAllocation, 'id'>) => {
        if (!user || allocatingLoans.current.has(allocation.debtId)) return false;
        allocatingLoans.current.add(allocation.debtId);
        try {
            // Do not trust React state or the offline cache just after a save.
            // Read all income rows (no new query/index), then re-read linked docs
            // inside the transaction, like invoice/BNPL payment guards above.
            // Read history BEFORE income so a concurrent save cannot give stale
            // income a newer history suffix. History only prevents ID reuse after
            // edits/deletions return the allocated cents to a previous value.
            const history = await getDocsFromServer(collection(db, 'users', user.uid, 'loanAllocations'));
            const generation = history.docs.filter(row => row.data().debtId === allocation.debtId).length;
            const stored = await getDocsFromServer(collection(db, 'users', user.uid, 'transactions'));
            const matching = stored.docs.filter(row => row.data().linkedDebtId === allocation.debtId);
            const previous = matching.map(row => ({ ...row.data(), id: row.id }) as Transaction);
            const cursor = loanAllocationPlan({ id: allocation.debtId, balance: 0 }, previous, allocation.startMonth, allocation.endMonth).allocated;
            if (!Number.isFinite(cursor)) throw new Error('An earlier allocation needs review before you can allocate more.');
            // Concurrent submissions from the same remainder share one ID.
            // Reading its absence in a transaction prevents a phantom insert
            // between the collection read above and the atomic write below.
            const id = `loan_${encodeIdSegment(allocation.debtId)}_${Math.round(cursor * 100)}_${generation}`;
            const ref = doc(db, 'users', user.uid, 'loanAllocations', id);
            const count = allocationMonths(allocation.startMonth, allocation.endMonth);
            const requested = allocation.lastMonthAmount === undefined ? allocation.monthlyAmount * count
                : allocation.monthlyAmount * (count - 1) + allocation.lastMonthAmount;
            let savedAllocation: LoanAllocation | undefined;
            const saved = await commitWrite(runTransaction(db, async tx => {
                const debtDoc = await tx.get(doc(db, 'users', user.uid, 'debts', allocation.debtId));
                const existing = await tx.get(ref);
                const incomeDocs = await Promise.all(matching.map(row => tx.get(row.ref)));
                if (existing.exists()) throw new Error('This loan allocation was already saved. Review the amount left before confirming again.');
                if (!debtDoc.exists()) throw new Error('This loan no longer exists.');
                const debt = { ...debtDoc.data(), id: allocation.debtId } as Debt;
                if (debt.type !== 'student_loan' && !debt.studentLoanDetails) throw new Error('Choose a student loan.');
                const current = incomeDocs.filter(row => row.exists()).map(row => ({ ...row.data(), id: row.id }) as Transaction);
                const plan = loanAllocationPlan(debt, current, allocation.startMonth, allocation.endMonth, requested);
                if (plan.allocated !== cursor) throw new Error('The allocations changed. Review the amount left and try again.');
                if (plan.error) throw new Error(plan.error);
                savedAllocation = loanAllocationSchema.parse({ ...allocation, id, totalAmount: plan.amount,
                    monthlyAmount: plan.monthlyAmount, lastMonthAmount: plan.lastMonthAmount });
                const [year, month] = allocation.startMonth.split('-').map(Number);
                const rows = plan.amounts.map((amount, i) => {
                    const ordinal = month - 1 + i;
                    const y = year + Math.floor(ordinal / 12);
                    const m = ordinal % 12 + 1;
                    const date = `${y}-${String(m).padStart(2, '0')}-01`;
                    if (isMonthLocked(date)) throw new Error('Cannot add income to a closed month.');
                    return transactionSchema.parse({ id: `${id}_${i}`, date, amount,
                        description: `${allocation.description} (${m}/${y})`, category: 'Student Loan Income',
                        type: 'income', linkedDebtId: allocation.debtId, isRecurring: false });
                });
                // Record and income are all-or-nothing. Existing records and
                // income retain their fields and readers; no balance write.
                tx.set(ref, savedAllocation, { merge: true });
                for (const row of rows) tx.set(doc(db, 'users', user.uid, 'transactions', row.id), row, { merge: true });
            }), 'allocate student loan', true);
            if (!saved || !savedAllocation) return false;
            const confirmed = savedAllocation;
            setLoanAllocations(current => {
                const merged = new Map(current.map(row => [row.id, row]));
                merged.set(confirmed.id, confirmed);
                return [...merged.values()];
            });
            toast.success('Loan allocated and income scheduled!');
            return true;
        } catch (error) {
            toast.error(error instanceof Error && !('code' in error) ? error.message : 'Could not allocate this loan. Please retry.');
            return false;
        } finally {
            allocatingLoans.current.delete(allocation.debtId);
        }
    };




    // BL-O24: `migrateDebtToPlan` lived here — convert a legacy debt into a BNPL
    // plan, then delete the original. Its only caller was MigrateDebtModal, which
    // was never rendered anywhere, so the whole feature had no way in. Deleted
    // with the modal (Sara, 2026-08-19). Both are in git history if it is ever
    // wanted: `git log -S migrateDebtToPlan`.

    const updateBNPLPlan = async (planId: string, currentProviderId: string, updates: Partial<BNPLPlan>, newProviderId?: string): Promise<boolean> => {
        if (!user) return false;

        // CASE 1: Moving Providers
        if (newProviderId && newProviderId !== currentProviderId) {
            const oldPlanRef = doc(db, 'users', user.uid, 'debts', currentProviderId, 'bnpl_plans', planId);
            const planSnap = await import('firebase/firestore').then(mod => mod.getDoc(oldPlanRef));

            if (planSnap.exists()) {
                const planData = planSnap.data();
                // Same ownership rule as CASE 2 below (BL-O122): the uid is
                // stamped here, never taken from the caller's payload.
                const newPlan = { ...planData, ...updates, id: planId, userId: user.uid }; // Ensure ID matches

                // Atomic Move: Add new, Delete old
                const batch = writeBatch(db);
                const newPlanRef = doc(db, 'users', user.uid, 'debts', newProviderId, 'bnpl_plans', planId);

                batch.set(newPlanRef, validatePlan(newPlan));
                batch.delete(oldPlanRef);
                await batch.commit();

                // Recalculate BOTH -> Handled by Backend Trigger
                toast.success("Plan moved successfully");
                return true;
            }
            return false;
        }
        // CASE 2: Same Provider Update
        else {
            const planRef = doc(db, 'users', user.uid, 'debts', currentProviderId, 'bnpl_plans', planId);
            // BL-O122: `userId` is stamped here, not accepted from the caller.
            // AddDebtModal used to send `userId: 'temp'` in this payload and
            // this line wrote it through verbatim, dropping the plan out of the
            // collection-group query that every dashboard view depends on.
            // Fixing the modal alone would leave the same hole open for the
            // next caller, so ownership sits here: addBNPLPlan already stamps
            // it on create, and now the edit path does too.
            await runTransaction(db, async transaction => {
                const snapshot = await transaction.get(planRef);
                if (!snapshot.exists()) throw new Error('Plan not found');
                const current = snapshot.data() as BNPLPlan;
                // A payment may be committed before the server has marked its
                // installment paid. Read its command in this transaction so an
                // amount edit cannot race that pending reconciliation.
                for (const installment of current.installments.filter(row => row.status === 'pending')) {
                    const paymentId = await bnplPaymentId(currentProviderId, planId, installment.id);
                    const payment = await transaction.get(doc(db, 'users', user.uid, 'transactions', paymentId));
                    if (payment.exists()) throw new Error('A payment is still processing. Wait for its balance to update before editing this plan.');
                }
                const plan = reconcileBnplPlanEdit(current, updates);
                transaction.update(planRef, validatePlan({ ...plan, id: planId, userId: user.uid }));
            });
            // Recalculate -> Handled by Backend Trigger
            toast.success("Plan updated");
            return true;
        }
    };

    const deleteBNPLPlan = async (debtId: string, planId: string) => {
        if (!user) return;
        try {
            await deleteDoc(doc(db, 'users', user.uid, 'debts', debtId, 'bnpl_plans', planId));
            // Recalculate -> Handled by Backend Trigger
            toast.success("Plan deleted");
        } catch (error) {
            console.error("Failed to delete plan", error);
            toast.error("Failed to delete plan");
        }
    };





    // --- Student Loan Interest Ticker ---
    // Runs daily to silently accrue interest for "In School" / "Grace" loans
    useEffect(() => {
        if (!user || loading || !migrationReady || debts.length === 0) return;

        const checkInterest = async () => {
            const todayStr = getTodayLocalDateString();

            for (const debt of debts) {
                // Filter for eligible loans
                if (debt.type === 'student_loan' &&
                    debt.studentLoanDetails &&
                    (debt.studentLoanDetails.status === 'in_school' || debt.studentLoanDetails.status === 'grace')
                ) {
                    const lastCheck = debt.studentLoanDetails.lastInterestDate;

                    // Skip if already updated today
                    if (lastCheck === todayStr) continue;

                    // Determine start date for calculation (Last Check > Disbursement > Today)
                    const startDateStr = lastCheck || debt.studentLoanDetails.disbursementDate || todayStr;

                    // BL-O4 fix: local-date parsing, DST-safe day count, and no
                    // backwards accrual (unit-tested in debtCalculations.test.ts)
                    const { interest: interestAccrued, days: diffDays } =
                        calculateAccruedInterest(debt.balance, debt.rate, startDateStr, todayStr);

                    if (diffDays > 0) {
                        const balanceWithInterest = debt.balance + interestAccrued;
                        const cents = Math.abs(balanceWithInterest) * 100;
                        let newBalance = Math.sign(balanceWithInterest) * Math.round(cents) / 100;

                        // Near a half cent, use the decimal inputs to distinguish a true tie
                        // from nearby amounts that binary arithmetic can move across the tie.
                        const halfCent = Math.floor(cents) + 0.5;
                        if (Number.isFinite(balanceWithInterest) &&
                            (!Number.isFinite(cents) || Math.abs(cents - halfCent) <= cents * Number.EPSILON * 4)) {
                            const decimalRatio = (value: number) => {
                                const [mantissa, exponent = '0'] = value.toString().split('e');
                                const places = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
                                const digits = BigInt(mantissa.replace('.', ''));
                                return places < 0
                                    ? [digits * 10n ** BigInt(-places), 1n]
                                    : [digits, 10n ** BigInt(places)];
                            };
                            const [principal, principalScale] = decimalRatio(debt.balance);
                            const [apr, aprScale] = decimalRatio(debt.rate);
                            const annualDivisor = 36500n * aprScale;
                            const denominator = principalScale * annualDivisor;
                            const scaledSum = principal * (annualDivisor + apr * BigInt(diffDays)) * 100n;
                            const magnitude = scaledSum < 0n ? -scaledSum : scaledSum;
                            const roundedCents = (2n * magnitude + denominator) / (2n * denominator);
                            newBalance = Math.sign(balanceWithInterest) * Number(`${roundedCents}e-2`);
                        }

                        if (import.meta.env.DEV) {
                            console.log(`[InterestTicker] Accruing ${formatCurrency(interestAccrued)} on ${debt.name} (${diffDays} days)`);
                        }

                        await updateDebt(debt.id, {
                            balance: newBalance,
                            studentLoanDetails: {
                                ...debt.studentLoanDetails,
                                lastInterestDate: todayStr
                            }
                        });
                    }
                }
            }
        };

        void checkInterest();
    }, [user, loading, migrationReady, debts.length]);

    // --- Phase 8: Recurring Auto-Log (Safe Mode) ---
    // Checks for subscriptions that are OVERDUE (yesterday or older) and unpaid
    useEffect(() => {
        if (!user || loading || subscriptions.length === 0 || hasSnoozedRecurring) return;

        const checkRecurring = async () => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const newPending: PendingRecurring[] = [];

            for (const sub of subscriptions) {
                if (sub.autoPayEnabled) {
                    const occurrences: string[] = [];

                    // Check previous month (for edge cases where we missed end of month)
                    const prevMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
                    occurrences.push(...subscriptionOccurrences(sub, prevMonth.getFullYear(), prevMonth.getMonth()));

                    // Check current month
                    occurrences.push(...subscriptionOccurrences(sub, today.getFullYear(), today.getMonth()));

                    for (const dateStr of occurrences) {
                        // Rule 0: Ignore dates before the subscription "Start Date" (Renewal Date serves as anchor)
                        if (!sub.scheduleHistory?.length && dateStr < sub.renewalDate) continue;

                        // Rule 0.5: Ignore dates AFTER the "End Date" (if set)
                        // `>=`, not `>`: the end date is the day the subscription
                        // STOPS, so an occurrence falling on it is not logged. Cancel
                        // sets this to today, and has to take effect today — see
                        // src/utils/subscriptionStatus.ts for the whole rule.
                        if (sub.endDate && dateStr >= sub.endDate) continue;

                        const dateObj = parseLocalDate(dateStr);

                        // Rule 1: Must be strictly in the past (< Today)
                        // "Once it reaches the day is due... open up a modal on the day after"
                        if (dateObj < today) {
                            // Payment status, not the last confirmation date, owns the remainder.
                            if (!sub.skippedAutoPayDates?.includes(dateStr)) {
                                const status = subscriptionPaymentStatus(sub, transactions, dateObj.getFullYear(), dateObj.getMonth(), subscriptions).find(m => m.projectedDate === dateStr);
                                if (status && !status.isPaid) {
                                    // Add to pending
                                    if (!newPending.some(p => p.subscription.id === sub.id && p.date === dateStr)) {
                                        newPending.push({ subscription: sub, date: dateStr, remaining: status.remaining });
                                    }
                                }
                            }
                        }
                    }
                }
            }

            {
                // Determine if we need to update state (avoid loops if identical)
                const isDiff = newPending.length !== pendingRecurringConfirmations.length ||
                    newPending.some(np => !pendingRecurringConfirmations.find(p => p.subscription.id === np.subscription.id && p.date === np.date && p.remaining === np.remaining));

                if (isDiff) {
                    setPendingRecurringConfirmations(newPending);
                    if (import.meta.env.DEV) console.log(`[Auto-Log] Found ${newPending.length} overdue subscriptions needing review.`);
                }
            }
        };

        const timeout = setTimeout(checkRecurring, 2000); // 2s delay for load
        return () => clearTimeout(timeout);
    }, [user, loading, subscriptions, hasSnoozedRecurring, transactions]); // Deep dependency check

    // Actions
    const confirmRecurringTransaction: FinanceContextType['confirmRecurringTransaction'] = async (subId, date, payer) => {
        const sourceAccountId = payer?.kind === 'account' ? payer.id : undefined;
        const sourceDebtId = payer?.kind === 'debt' ? payer.id : undefined;
        const hasPayer = sourceAccountId
            ? accounts.some(account => account.id === sourceAccountId && (account.type === 'checking' || account.type === 'savings'))
            : !!sourceDebtId && debts.some(debt => debt.id === sourceDebtId && debt.type === 'credit_card');
        if (!hasPayer) return;
        const item = pendingRecurringConfirmations.find(p => p.subscription.id === subId && p.date === date);
        if (!item) return;

        const { subscription } = item;

        const due = parseLocalDate(date);
        const status = subscriptionPaymentStatus(subscription, transactions, due.getFullYear(), due.getMonth(), subscriptions).find(m => m.projectedDate === date);
        const remaining = status?.remaining ?? 0;
        if (!remaining) { setPendingRecurringConfirmations(prev => prev.filter(p => !(p.subscription.id === subId && p.date === date))); return; }
        let transactionId = `subscription_${encodeIdSegment(subscription.id)}_${date}`;
        if (status!.payments.length) {
            const state = status!.payments.map(payment => [payment.id, Math.round(payment.amount * 100)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(state)));
            transactionId += '_' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
        }
        // Pin each matched legacy expense before adding an explicit top-up.
        // Otherwise explicit-link priority drops it or gives it to another week.
        // Only link metadata changes; the existing expense and cash stay intact.
        if (isMonthLocked(date)) { toast.error('Cannot add transaction to a closed month.'); return; }
        const futureProblem = futureBalanceProblem(
            { type: 'expense', date, sourceAccountId, sourceDebtId },
            getTodayLocalDateString()
        );
        if (futureProblem) {
            toast.error(futureProblem);
            return;
        }
        for (const payment of status!.payments.filter(payment => !payment.linkedSubscriptionDate)) {
            const linked = await updateTransaction(payment.id, { linkedSubscriptionId: subscription.id, linkedSubscriptionDate: date });
            if (!linked.ok) return;
        }
        // 1. Create Transaction (Date = Due Date)
        const logged = await addTransaction({
            date: date,
            amount: remaining,
            description: `${subscription.name} (Auto-Pay)`,
            category: subscriptionPaymentCategory(subscription, dashboardBudgets(budgets, transactions, date.slice(0, 7), getCurrentMonthId())),
            type: 'expense',
            isRecurring: true,
            linkedSubscriptionId: subscription.id,
            linkedSubscriptionDate: date,
            sourceAccountId,
            sourceDebtId
        }, transactionId, sourceAccountId ? 'sourceDebtId' : 'sourceAccountId');
        // A stable ID per observed payment state makes duplicate confirmations
        // idempotent, while a corrected payment can receive a separate top-up.
        // Leave the card pending if the expense was refused.
        if (!logged.ok) return;

        // 2. Update Subscription
        const stamped = await updateSubscription(subscription.id, { lastAutoPaidDate: date });

        // 3. Remove from local pending state — EITHER WAY.
        //
        // The expense is already written; payment status owns settlement.
        // lastAutoPaidDate is only the most recently confirmed occurrence.
        setPendingRecurringConfirmations(prev => prev.filter(p => !(p.subscription.id === subId && p.date === date)));

        if (stamped) {
            toast.success(`Paid ${subscription.name}`);
        } else {
            toast(`${subscription.name} was charged, but we could not save its last confirmation date.`, {
                duration: 8000
            });
        }
    };

    const ignoreRecurringTransaction = async (subId: string, date: string) => {
        const item = pendingRecurringConfirmations.find(p => p.subscription.id === subId && p.date === date);
        if (!item) return;

        // A skip dismisses this occurrence only; it never claims older bills were paid.
        if (!user || !await commitWrite(runTransaction(db, async tx => {
            const ref = doc(db, 'users', user.uid, 'subscriptions', subId);
            const snapshot = await tx.get(ref);
            if (!snapshot.exists()) throw new Error('Subscription no longer exists.');
            tx.update(ref, { skippedAutoPayDates: [...new Set([...(snapshot.data().skippedAutoPayDates || []), date])] });
        }), 'skip recurring occurrence', true)) return;

        setPendingRecurringConfirmations(prev => prev.filter(p => !(p.subscription.id === subId && p.date === date)));
        toast('Skipped payment');
    };

    const snoozeRecurringTransaction = () => {
        setPendingRecurringConfirmations([]);
        setHasSnoozedRecurring(true);
        toast('Snoozed for this session');
    };

    return (
        <FinanceContext.Provider value={{
            loading,
            syncError,
            transactions, budgets, goals, accounts, budgetStrategy, budgetActive, budgetIncomeByMonth, saveBudgetIncome,
            subscriptions, debts, spendingDebts, debtStrategy, incomeSources, sinkingFunds,
            projectedSafeToSpend,
            cashAvailabilityBreakdown,
            addTransaction, updateTransaction, deleteTransaction, updateBudget, addBudget, deleteBudget,
            addGoal, updateGoal, deleteGoal, contributeToGoal,
            addAccount, updateAccount, deleteAccount,
            addSubscription, updateSubscription, deleteSubscription, changeSubscriptionLifecycle,
            addDebt, updateDebt, deleteDebt, setDebtStrategy: handleSetDebtStrategy,
            addIncomeSource, updateIncomeSource, deleteIncomeSource, logIncome, addInvoice, payInvoice, updateInvoice, deleteInvoice, addExpense,
            setBudgetStrategy: handleSetBudgetStrategy,
            setBudgetActive: handleSetBudgetActive,
            onboardingCompleted,
            onboardingConfirmed,
            completeOnboarding,
            // BNPL Exports
            addBNPLPlan,
            updateBNPLPlan,
            payBNPLInstallment,
            refundBNPLPlan,
            rescheduleBNPLInstallment,
            deleteBNPLPlan,
            subscribeToBNPLPlans, // Exported for UI
            bnplRefundReady: migrationReady,
            loanAllocations,
            addLoanAllocation,
            refreshBudgetSpend,

            // Snapshot Functionality (Phase 9)
            createSnapshot: async (name, description) => {
                if (!user) return;
                const snapshotId = crypto.randomUUID();

                try {
                    // BL-O99: `debts` comes straight from context state, and BNPL plans
                    // are NOT on those objects — they live in a `bnpl_plans` subcollection
                    // and reach the app through a separate collection-group subscription
                    // that is filtered to `status == 'active'`. So a snapshot used to omit
                    // every plan: active ones because nothing read the subcollection at
                    // capture time, and completed/cancelled ones twice over.
                    //
                    // Read straight from the subcollection instead, with no status filter,
                    // so the snapshot is a complete record. `debtSchema.bnplPlans` already
                    // allows this shape. Every debt is checked rather than only
                    // `type === 'bnpl'`: plans can be moved between providers
                    // (updateBNPLPlan), and a handful of extra reads on a manual action is
                    // cheaper than a snapshot that quietly loses data.
                    const debtsWithPlans = await Promise.all(debts.map(async (d) => {
                        const plansSnap = await getDocs(
                            collection(db, 'users', user.uid, 'debts', d.id, 'bnpl_plans')
                        );
                        if (plansSnap.empty) return d;
                        return {
                            ...d,
                            bnplPlans: plansSnap.docs.map(pd => ({ ...(pd.data() as any), id: pd.id }))
                        };
                    }));

                    const snapshotData: Snapshot = {
                        id: snapshotId,
                        name,
                        description,
                        createdAt: new Date().toISOString(),
                        data: {
                            transactions, budgets, goals, accounts, subscriptions,
                            debts: debtsWithPlans,
                            incomeSources, sinkingFunds, loanAllocations, monthlyClosures,
                            budgetStrategy, budgetActive, debtStrategy
                        }
                    };

                    await setDoc(doc(db, 'users', user.uid, 'snapshots', snapshotId), snapshotData);
                    toast.success('Snapshot created! 📸');
                } catch (e) {
                    // Deliberately inside the try: if the plan reads fail, NO snapshot is
                    // written. An incomplete record that looks complete is the bug being
                    // fixed here — better to save nothing and say so.
                    console.error("Snapshot failed", e);
                    toast.error("Failed to create snapshot");
                }
            },
            restoreSnapshot: async (snapshotId) => {
                if (!user) return;
                try {
                    // BL-O2: restore runs SERVER-SIDE now (restoreSnapshotCall).
                    // The old client WriteBatch hard-failed past 500 writes, so
                    // restore broke silently once an account grew. The callable
                    // uses BulkWriter (no limit) with identical semantics:
                    // ghost cleanup + _isRestore flag (cascade suppression).
                    const { httpsCallable } = await import('firebase/functions');
                    const { functions } = await import('../config/firebase');
                    const restore = httpsCallable(functions, 'restoreSnapshotCall');
                    await restore({ snapshotId });
                    toast.success('Snapshot restored ↺');
                } catch (error) {
                    console.error("Restore failed", error);
                    toast.error("Failed to restore snapshot");
                }
            },
            deleteSnapshot: async (snapshotId) => {
                if (!user) return;
                try {
                    await deleteDoc(doc(db, 'users', user.uid, 'snapshots', snapshotId));
                    toast.success('Snapshot deleted 🗑️');
                } catch (e) {
                    toast.error("Failed to delete snapshot");
                }
            },
            // Recurring Auto-Log
            pendingRecurringConfirmations,
            confirmRecurringTransaction,
            ignoreRecurringTransaction,
            snoozeRecurringTransaction,
            monthlyClosures,
            isMonthLocked,
            saveData,
            finalizeMonth, reopenMonth, saveMonthDraft, prepareMonthlyBudgets,
            saveDebtPlan, correctDebtBalance, editDebt,
            user,
            allBNPLPlans, bnplPlansIncludingHistory: bnplPlanRecords
        }}>
            {children}
        </FinanceContext.Provider>
    );
};

export const useFinance = () => {
    const context = useContext(FinanceContext);
    if (context === undefined) {
        throw new Error('useFinance must be used within a FinanceProvider');
    }
    return context;
};








