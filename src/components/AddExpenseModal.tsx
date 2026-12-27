import { subscriptionPaymentStatus, subscriptionPaymentCategory } from '../utils/subscriptionMatching';
import { paymentStatusFor } from '../utils/paymentStatus';
import React, { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFinance, WriteResult } from '../context/FinanceContext';
import { Transaction, Budget, Debt, Subscription, IncomeSource, Account } from '../types';
import { formatDateForDisplay, getTodayLocalDateString, parseLocalDate } from '../utils/dateUtils';
import { futureBalanceProblem } from '../utils/futureDate';
import { formatCurrency, getCurrentMonthId } from '../utils';
import { dashboardBudgets } from '../utils/dashboardData'; // or '../utils/index' if that's where it is
import { subscriptionOccurrences } from '../utils/subscriptionUtils';
import { Wallet, CreditCard, Repeat, Check, Sparkles, TrendingUp, Lock, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from './modals/Modal';
import { triggerConfetti } from '../utils/confetti';
import { incomeSourceFor } from '../utils/incomeAttribution';

// ... (inside component)



type ExpenseType = 'general' | 'budget' | 'debt' | 'subscription' | 'income';
type ReimbursementBudgetChoice = { category: string; origin: 'saved' | 'picked' };

interface AddExpenseModalProps {
    /**
     * Handlers may return a WriteResult so the modal can tell whether the
     * expense actually landed; returning nothing is still accepted and treated
     * as success, which is what Income.tsx's close-only handler does.
     */
    onSave: (expense: any) => void | Promise<WriteResult>;
    onCancel: () => void;
    onUpdate?: (id: string, updates: Partial<Transaction>) => void | Promise<WriteResult>;
    transaction?: Transaction; // For editing
    initialData?: Partial<Transaction>;
    allowedTabs?: ExpenseType[]; // NEW: Restrict available tabs
}

export const AddExpenseModal: React.FC<AddExpenseModalProps> = ({ onSave, onCancel, onUpdate, transaction, initialData, allowedTabs }) => {
    const formCommandId = useRef(crypto.randomUUID());
    const incomeSourceChanged = useRef(false);
    const { budgets, debts, subscriptions, transactions, incomeSources, logIncome, addTransaction, refreshBudgetSpend, isMonthLocked, accounts, allBNPLPlans, payBNPLInstallment } = useFinance();

    // Auto-sync budget spend on open to ensure "left" amounts are accurate
    useEffect(() => {
        refreshBudgetSpend();
    }, []);





    const [amount, setAmount] = useState(transaction?.amount.toString() || '');
    const [amountIsManual, setAmountIsManual] = useState(!!transaction);
    const typedAmount = useRef(''); // An installment locks the box to its own amount; the typed one comes back after it.
    const [description, setDescription] = useState(transaction?.description || '');
    const [date, setDate] = useState(transaction?.date || getTodayLocalDateString());
    const [category, setCategory] = useState(transaction?.category || 'General');
    const [isRecurring, setIsRecurring] = useState(transaction?.isRecurring || false);

    // Split Payment State (Debt Only)
    const [interestAmount, setInterestAmount] = useState(transaction?.principalAmount !== undefined ? String(transaction.amount - transaction.principalAmount) : '');

    // In flight while a write is awaited — see handleSave.
    const [isSubmitting, setIsSubmitting] = useState(false);

    // SAFE MODE CHECK
    const [isDateLocked, setIsDateLocked] = useState(false);
    useEffect(() => {
        setIsDateLocked(isMonthLocked(date));
    }, [date, isMonthLocked]);

    // Initial Type Logic: Respect allowedTabs, fallback to 'general' or first allowed
    const [expenseType, setExpenseType] = useState<ExpenseType>(() => {
        if (transaction?.type === 'income') return 'income';
        if (transaction?.linkedDebtId) return 'debt'; // Force if editing
        if (initialData?.type === 'income') return 'income'; // Force if preset

        if (allowedTabs && allowedTabs.length > 0) {
            return allowedTabs.includes('general') ? 'general' : allowedTabs[0];
        }
        return 'general';
    });
    const [selectedBudget, setSelectedBudget] = useState<Budget | null>(null);

    const availableCategories = React.useMemo(() =>
        dashboardBudgets(budgets, transactions, date.slice(0, 7), getCurrentMonthId())
            .sort((a, b) => a.category.localeCompare(b.category)),
        [budgets, transactions, date]);
    const [selectedDebtId, setSelectedDebtId] = useState<string | null>(transaction?.linkedDebtId || null);
    const selectedDebt = debts.find(d => d.id === selectedDebtId) || null;
    const [bnplSelection, setBnplSelection] = useState('');
    const bnplOptions = allBNPLPlans.filter(plan => plan.debtId === selectedDebt?.id && plan.status === 'active')
        .flatMap(plan => plan.installments.filter(row => row.status === 'pending').map(installment => ({ plan, installment, key: `${plan.id}/${installment.id}` })));
    const [selectedSubscription, setSelectedSubscription] = useState<Subscription | null>(null);
    const [selectedIncomeSource, setSelectedIncomeSource] = useState<IncomeSource | null>(null);
    const [reimbursementBudget, setReimbursementBudget] = useState<ReimbursementBudgetChoice | null>(null);
    // Change Source can keep a pick for unassigned income even after its budget disappears.
    const [lastPickedReimbursementCategory, setLastPickedReimbursementCategory] = useState('');
    // Resolve the selected ID against the latest snapshot without resetting the draft.
    const currentIncomeSource = selectedIncomeSource && incomeSources.find(source => source.id === selectedIncomeSource.id);
    const sourceWasReimbursement = selectedIncomeSource?.type === 'reimbursement';
    const isReimbursement = expenseType === 'income' && currentIncomeSource?.type === 'reimbursement';
    const canDeselectMissingReimbursement = expenseType === 'income' && sourceWasReimbursement && !currentIncomeSource;
    const refundBudgetIsAvailable = !!reimbursementBudget && availableCategories.some(budget => budget.category === reimbursementBudget.category);
    const canKeepSavedCategory = reimbursementBudget?.origin === 'saved' && date.slice(0, 7) === transaction?.date.slice(0, 7);
    const reimbursementCategory = reimbursementBudget && (refundBudgetIsAvailable || canKeepSavedCategory)
        ? reimbursementBudget.category : '';
    const draftCategory = expenseType === 'income' && !selectedIncomeSource
        ? lastPickedReimbursementCategory || category : category;
    const previewCategory = isReimbursement ? reimbursementCategory : draftCategory;

    useEffect(() => {
        if (currentIncomeSource && sourceWasReimbursement !== (currentIncomeSource.type === 'reimbursement')) {
            if (sourceWasReimbursement) {
                setCategory(currentIncomeSource.name);
                setLastPickedReimbursementCategory('');
            }
            // Use the label at the transition as the starting point for later ordinary renames.
            setSelectedIncomeSource(currentIncomeSource);
        }
        // A pick that disappeared must stay cleared if the category returns to the list.
        if (reimbursementBudget && (!isReimbursement || (reimbursementBudget.origin === 'picked' && !refundBudgetIsAvailable))) {
            setReimbursementBudget(null);
        }
    }, [currentIncomeSource, isReimbursement, reimbursementBudget, refundBudgetIsAvailable, sourceWasReimbursement]);
    /**
     * Where the money came from — spec `B8`, `DEBT_SPEC` Part 6.
     *
     * One discriminated value rather than two pieces of state, because an asset
     * account and a liability are mutually exclusive answers to one question and
     * two `useState`s could hold both at once.
     *
     * Credit cards used to be listed here as ACCOUNTS: a liability account
     * auto-mirrored a debt, so charging a card moved the mirror's balance and
     * the cascade hopped the opposite delta onto the debt. Now the card is the
     * debt, and the charge lands on it directly.
     */
    const [paymentSource, setPaymentSource] = useState<{ kind: 'account' | 'debt'; id: string } | null>(() => transaction?.sourceAccountId
        ? { kind: 'account', id: transaction.sourceAccountId }
        : transaction?.sourceDebtId ? { kind: 'debt', id: transaction.sourceDebtId } : null);
    const sourceAccountId = paymentSource?.kind === 'account' ? paymentSource.id : undefined;
    const sourceDebtId = paymentSource?.kind === 'debt' ? paymentSource.id : undefined;

    const parsedDraftAmount = parseFloat(amount);
    const parsedDraftInterest = parseFloat(interestAmount || '0');
    const draftAmount = Number.isFinite(parsedDraftAmount) ? parsedDraftAmount : transaction?.amount;
    const futureProblem = futureBalanceProblem({
        date,
        type: transaction ? transaction.type : (expenseType === 'income' ? 'income' : 'expense'),
        amount: draftAmount,
        principalAmount: transaction?.linkedInstallmentId
            ? transaction.principalAmount
            : expenseType === 'debt' && selectedDebt && draftAmount !== undefined
                ? draftAmount - (Number.isFinite(parsedDraftInterest) ? parsedDraftInterest : 0)
                : undefined,
        linkedDebtId: selectedDebt?.id || undefined,
        linkedPlanId: transaction?.linkedPlanId,
        linkedInstallmentId: transaction?.linkedInstallmentId,
        isPlanRefund: transaction?.isPlanRefund,
        sourceAccountId,
        sourceDebtId: !transaction && expenseType === 'income' ? undefined : sourceDebtId
    }, getTodayLocalDateString(), transaction);

    /** Liabilities a purchase can be charged to. A loan or a BNPL plan cannot. */
    const chargeableDebts = useMemo(() => debts.filter((d: Debt) => d.type === 'credit_card'), [debts]);
    // BL-O148: on the Debt tab, the card being paid is not a place the payment
    // can come from. Saved, that row charges the card and pays it down at once,
    // so the balance does not move while the card reads as paid. An existing
    // row of that shape still shows its saved source, so the form does not hide it.
    const paidFromCards = chargeableDebts.filter(d => expenseType !== 'debt' || d.id !== selectedDebt?.id
        || (d.id === sourceDebtId && d.id === transaction?.sourceDebtId));
    const assetAccounts = useMemo(() => accounts.filter((a: Account) => ['checking', 'savings'].includes(a.type)), [accounts]);
    const hasRelevantAccounts = assetAccounts.length > 0 || chargeableDebts.length > 0;

    // Explicit Linking State
    const [linkedSubscriptionDate, setLinkedSubscriptionDate] = useState<string>('');
    const [billOptions, setBillOptions] = useState<string[]>([]);

    // Calculate Bill Options when Subscription is selected
    useEffect(() => {
        if (selectedSubscription) {
            const today = parseLocalDate(date);
            const currentYear = today.getFullYear();
            const currentMonth = today.getMonth();

            const thisMonthBills = subscriptionOccurrences(selectedSubscription,
                currentYear,
                currentMonth
            );

            const nextMonthDate = new Date(currentYear, currentMonth + 1, 1);
            const nextMonthBills = subscriptionOccurrences(selectedSubscription,
                nextMonthDate.getFullYear(),
                nextMonthDate.getMonth()
            );

            const prevMonthDate = new Date(currentYear, currentMonth - 1, 1);
            const prevMonthBills = subscriptionOccurrences(selectedSubscription,
                prevMonthDate.getFullYear(),
                prevMonthDate.getMonth()
            );

            const uniqueBills = Array.from(new Set([...prevMonthBills, ...thisMonthBills, ...nextMonthBills])).sort();

            setBillOptions(uniqueBills);

            const outstanding = subscriptionPaymentStatus(selectedSubscription, transactions.filter(t => t.id !== transaction?.id), currentYear, currentMonth, subscriptions).find(m => !m.isPaid);
            const upcoming = transaction?.linkedSubscriptionId === selectedSubscription.id ? transaction.linkedSubscriptionDate : outstanding?.projectedDate || uniqueBills.find(d => d >= date);
            if (upcoming) setLinkedSubscriptionDate(upcoming);
            else if (uniqueBills.length > 0) setLinkedSubscriptionDate(uniqueBills[uniqueBills.length - 1]);

        } else {
            setBillOptions([]);
            setLinkedSubscriptionDate('');
        }
    }, [selectedSubscription, date]);

    // A live source/debt snapshot must not overwrite an in-progress edit.
    const initializedFor = useRef<string | null>(null);
    useEffect(() => {
        const identity = transaction?.id || 'new';
        if (initializedFor.current === identity) return;
        initializedFor.current = identity;
        incomeSourceChanged.current = false;
        setReimbursementBudget(null);
        setLastPickedReimbursementCategory('');
        setAmountIsManual(!!transaction);
        if (transaction) {
            setAmount(transaction.amount.toString());
            setCategory(transaction.category);
            setDate(transaction.date);
            setDescription(transaction.description);
            setIsRecurring(transaction.isRecurring || false);

            if (transaction.type === 'income') {
                setExpenseType('income');
                const source = incomeSourceFor(transaction, incomeSources);
                if (source) setSelectedIncomeSource(source);
                if (source?.type === 'reimbursement') {
                    setReimbursementBudget({ category: transaction.category, origin: 'saved' });
                }
            }
        } else if (initialData) {
            if (initialData.amount) setAmount(initialData.amount.toString());
            if (initialData.category) setCategory(initialData.category);
            if (initialData.date) setDate(initialData.date);
            if (initialData.description) setDescription(initialData.description);

            // BL-O126: `initialData.linkedDebtId` was NEVER READ.
            //
            // Every debt card's Pay button routes through `handlePayDebt`, which
            // prefills exactly this — amount, category, description AND
            // `linkedDebtId`. The first three were copied across and the link was
            // dropped on the floor, so the payment saved with no link at all.
            //
            // That is not cosmetic. `onTransactionWrite` gates the whole debt
            // cascade on `linkedDebtId`, so a payment made from a debt's own Pay
            // button never reduced that debt's balance. The money was recorded,
            // the balance was not, and nothing said so.
            //
            // Setting the debt also switches to the Debt tab, because the general
            // tab has no debt picker and would drop the link again on submit.
            if (initialData.linkedDebtId) {
                const preset = debts.find(d => d.id === initialData.linkedDebtId);
                if (preset) {
                    setSelectedDebtId(preset.id);
                    setExpenseType('debt');
                }
            }
            // @ts-ignore
            if (initialData.type === 'income') {
                setExpenseType('income');
                if (initialData.category) {
                    const source = incomeSourceFor({ category: initialData.category, sourceId: initialData.sourceId }, incomeSources);
                    if (source) setSelectedIncomeSource(source);
                }
            }
        }
    }, [transaction, initialData, incomeSources, debts]);

    // BL-O191: automatic debt amounts follow the form; typed and saved amounts belong to the person.
    // BL-O238: a layout effect, so no key or click can land between a drawing and its automatic amount.
    useLayoutEffect(() => {
        if (amountIsManual || !selectedDebt || selectedDebt.type === 'bnpl') return;
        const remaining = paymentStatusFor(selectedDebt, transactions, date.slice(0, 7)).remaining;
        setAmount(remaining ? remaining.toString() : '');
    }, [amountIsManual, selectedDebt, transactions, date]);

    // Selection Handlers
    const handleBudgetSelect = (budget: Budget) => {
        setSelectedBudget(budget);
        setSelectedDebtId(null);
        setSelectedSubscription(null);
        setSelectedIncomeSource(null);
        setCategory(budget.category);
        setDescription(`${budget.category} expense`);

        // Auto-fill amount with remaining budget (User request)
        // If remaining is negative (over budget), default to 0 to avoid confusion
        // FIX: Only auto-fill if user hasn't typed an amount yet
        if (!amount) {
            const remaining = Math.max(0, budget.limit - (budget.spent || 0));
            setAmount(remaining.toFixed(2));
        }
    };

    /** The amount of a chosen installment belongs to that installment only. Returns what the box holds now. */
    const leaveInstallment = () => {
        if (!bnplSelection) return amount;
        const own = amountIsManual ? typedAmount.current : '';
        setBnplSelection('');
        setAmount(own);
        return own;
    };

    const handleDebtSelect = (debt: Debt) => {
        const amount = leaveInstallment();
        setSelectedDebtId(debt.id);
        if (sourceDebtId === debt.id) { // BL-O148
            setPaymentSource(null);
            toast('A card cannot pay itself. Choose where this payment comes from.');
        }
        setSelectedBudget(null);
        setSelectedSubscription(null);
        setSelectedIncomeSource(null);

        // BNPL still takes its amount from the selected installment (BL-O190).
        if (!amount && debt.type === 'bnpl') {
            setAmount(debt.minPayment?.toString() || '');
        }
        setCategory(debt.name);
        setDescription(`Payment for ${debt.name}`);
    };

    const handleSubscriptionSelect = (sub: Subscription) => {
        setSelectedSubscription(sub);
        setSelectedBudget(null);
        setSelectedDebtId(null);
        setSelectedIncomeSource(null);

        if (!amount) {
            const selectedDate = parseLocalDate(date);
            const unpaid = subscriptionPaymentStatus(sub, transactions.filter(t => t.id !== transaction?.id), selectedDate.getFullYear(), selectedDate.getMonth(), subscriptions).find(match => !match.isPaid);
            setAmount((unpaid?.remaining ?? sub.cost).toString());
        }

        // Smart Category Matching:
        // If a budget exists for this specific subscription name (e.g. "Netflix"), use that.
        // Otherwise, fallback to its category (e.g. "Entertainment").
        setCategory(subscriptionPaymentCategory(sub, availableCategories));

        setDescription(sub.name);
        setIsRecurring(true);
    };

    const handleIncomeSourceSelect = (source: IncomeSource) => {
        incomeSourceChanged.current = true;
        setSelectedIncomeSource(source);
        setReimbursementBudget(null);
        setLastPickedReimbursementCategory('');
        setSelectedBudget(null);
        setSelectedDebtId(null);
        setSelectedSubscription(null);
        // A typed or saved amount belongs to the person; the expected amount is only a start.
        if (!amountIsManual || !amount) {
            setAmount(source.expectedMonthly > 0 ? source.expectedMonthly.toString() : '');
            setAmountIsManual(false);
        }

        if (source.type === 'reimbursement') {
            setCategory('');
            setDescription(`${source.name} Reimbursement`);
            toast('Select the category to reimburse', { icon: '👇' });
        } else {
            // Standard Income (Salary/Windfall)
            setCategory(source.name);
            setDescription(`${source.name} Payment`);
        }
    };

    const handleTabChange = (type: ExpenseType) => {
        // BL-O183: the clears below drop the other tab's choice when the user
        // changes tab. A click on the tab already open is not a change, and it
        // used to clear the chosen debt, so an edited payment lost its link.
        if (type === expenseType) return;
        leaveInstallment();
        setExpenseType(type);
        incomeSourceChanged.current = true;
        setSelectedBudget(null);
        setSelectedDebtId(null);
        setSelectedSubscription(null);
        setSelectedIncomeSource(null);
        setReimbursementBudget(null);
        setLastPickedReimbursementCategory('');
        // Clear fields only if switching to general/income to avoid stale data
        if (type === 'general' || type === 'income') {
            setAmount('');
            setAmountIsManual(false);
            setCategory('');
            setDescription('');
            setIsRecurring(false);
            setInterestAmount('');
        }
    };


    /**
     * Guards against a double submit.
     *
     * Before the write contract this modal closed immediately on submit, so a
     * second click had nothing to hit. It now stays mounted across the Firestore
     * round-trip so a refused write can keep the user's input — which means an
     * impatient second click would write the expense twice.
     */
    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            await performSave(e);
        } finally {
            setIsSubmitting(false);
        }
    };

    const performSave = async (e: React.FormEvent) => {
        e.preventDefault();

        if (expenseType === 'debt' && selectedDebtId && !selectedDebt) {
            toast.error('The selected debt is no longer available. Choose another debt before saving.');
            return;
        }

        if (expenseType === 'subscription' && !selectedSubscription) {
            toast.error('Choose a subscription before saving.');
            return;
        }

        if ((!amount || !category) && expenseType !== 'income') {
            if (!selectedIncomeSource && !category) {
                toast.error('Please select a source or enter a category');
                return;
            }
        }

        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            toast.error('Please enter a valid amount');
            return;
        }

        // HANDLE INCOME
        const interest = parseFloat(interestAmount || '0');
        if (expenseType === 'debt' && (!Number.isFinite(interest) || interest < 0 || interest > numAmount)) {
            toast.error('Interest and fees must be between zero and the payment total.');
            return;
        }
        // BL-O183: the Debt tab saves a payment to a debt. With none chosen it
        // used to save an ordinary expense, and an edit dropped the row's link.
        if (expenseType === 'debt' && !selectedDebt) {
            toast.error('Choose the debt this payment is for. To save it as an ordinary expense, use the Expense tab.');
            return;
        }
        if (expenseType === 'income' && selectedIncomeSource && !currentIncomeSource) {
            toast.error('This income source no longer exists. Choose another source before saving.');
            return;
        }
        if (isReimbursement && !reimbursementCategory) {
            toast.error('Choose a budget to refund before saving this reimbursement.');
            return;
        }
        // An ordinary source rename may have saved its label before all row labels.
        const pendingRename = (currentIncomeSource as (IncomeSource & { _categoryRename?: { from: string; to: string } }) | undefined)?._categoryRename;
        const ordinaryIncomeCategory = currentIncomeSource && (category === selectedIncomeSource?.name || category === pendingRename?.from)
            ? currentIncomeSource.name : draftCategory;
        const incomeCategory = isReimbursement ? reimbursementCategory : ordinaryIncomeCategory;
        if (expenseType === 'income' && !transaction) {
            // Only claim success if the write actually happened. A closed month
            // rejects it with its own error toast — showing "logged successfully"
            // on top of that told the user their income was recorded when it
            // was not, and closed the modal as if the work were done.
            let logged: WriteResult;
            if (currentIncomeSource) {
                logged = await logIncome(currentIncomeSource.id, numAmount, date, description, incomeCategory, sourceAccountId, formCommandId.current);
            } else {
                // One-off income, just add transaction directly
                logged = await addTransaction({
                    amount: numAmount,
                    category: incomeCategory || 'Income',
                    date,
                    description: description || 'Income',
                    type: 'income',
                    sourceId: '', // Explicitly unassigned; do not legacy-match a source named Income.
                    sourceAccountId
                }, formCommandId.current);
            }

            if (!logged.ok) return; // keep the modal open so the date can be corrected
            toast.success('Income logged successfully');
            onCancel();
            return;
        }

        // Payment links settle an occurrence; recording money must not move the schedule anchor.
        if (transaction && onUpdate) {
            // BL-O184: a BNPL payment pays one installment, as the create path
            // below requires. The edit cannot choose one, so it cannot make a row
            // that names a provider without one: the server moves nothing for it,
            // while every screen counts it as paid.
            if (expenseType === 'debt' && selectedDebt?.type === 'bnpl' && !transaction.linkedInstallmentId) {
                toast.error('A BNPL payment must pay an installment, and an edit cannot choose one. To pay one, press Pay on the installment in the provider\'s card on Expenses, or add a new payment on the Debt tab.');
                return;
            }
            const updated = await onUpdate(transaction.id, {
                amount: numAmount,
                principalAmount: transaction.linkedInstallmentId ? transaction.principalAmount : expenseType === 'debt' && selectedDebt ? numAmount - interest : undefined,
                category: expenseType === 'income' ? incomeCategory : category,
                date,
                description: description || `${previewCategory} expense`,
                ...(expenseType === 'income' ? {
                    sourceId: currentIncomeSource?.id ?? (incomeSourceChanged.current ? '' : transaction.sourceId),
                } : { isRecurring }),
                // @ts-ignore
                linkedDebtId: selectedDebt?.id || undefined,
                sourceAccountId,
                sourceDebtId,
                linkedSubscriptionId: expenseType === 'subscription' ? selectedSubscription?.id : transaction.linkedSubscriptionId,
                linkedSubscriptionDate: expenseType === 'subscription' ? linkedSubscriptionDate : transaction.linkedSubscriptionDate
            });
            // Keep the editor open if its write is refused.
            if (updated && !updated.ok) return;
        } else {
            // One money row contains the total and its principal portion.
            if (expenseType === 'debt' && selectedDebt) {
                const selectedInstallment = bnplOptions.find(option => option.key === bnplSelection);
                if (selectedDebt.type === 'bnpl' && !selectedInstallment) {
                    toast.error('Choose a pending BNPL installment.');
                    return;
                }
                const saved = selectedDebt.type === 'bnpl' && selectedInstallment
                    ? await payBNPLInstallment(selectedDebt.id, selectedInstallment.plan.id, selectedInstallment.installment.id, date, sourceAccountId, sourceDebtId)
                    : await onSave({ transactionId: formCommandId.current, amount: numAmount, principalAmount: numAmount - interest,
                    category: selectedDebt.name, date, description: description || `Payment for ${selectedDebt.name}`,
                    isRecurring, linkedDebtId: selectedDebt.id, sourceAccountId, sourceDebtId });
                if (saved && !saved.ok) return;
                triggerConfetti();
                toast.success('Debt payment recorded');
            } else {
                // Standard Save
                const saved = await onSave({
                    transactionId: formCommandId.current,
                    amount: numAmount,
                    category,
                    date,
                    description: description || `${category} expense`,
                    isRecurring,
                    linkedDebtId: selectedDebt?.id || undefined,
                    linkedSubscriptionId: expenseType === 'subscription' ? selectedSubscription?.id : undefined,
                    linkedSubscriptionDate: expenseType === 'subscription' ? linkedSubscriptionDate : undefined,
                    sourceAccountId,
                    sourceDebtId
                });
                if (saved && !saved.ok) return; // keep the modal open, nothing advances
            }

            // Gamification Trigger (MOVED HERE)
            if (expenseType === 'debt' && !transaction) {
                // Handled above for split, but safe to leave if not split? 
                // logic above handles the split case specifically.
            }
        }
        onCancel();
    };



    const allTabs: { id: ExpenseType; label: string; icon: React.ReactNode }[] = [
        { id: 'general', label: 'Expense', icon: <Wallet size={16} /> },
        { id: 'debt', label: 'Debt', icon: <CreditCard size={16} /> },
        { id: 'subscription', label: 'Subscription', icon: <Repeat size={16} /> },
        { id: 'income', label: 'Income', icon: <TrendingUp size={16} /> },
    ];

    const tabs = allowedTabs
        ? allTabs.filter(tab => allowedTabs.includes(tab.id))
        : allTabs;

    return (
        <Modal
            busy={isSubmitting}
            isOpen
            onClose={onCancel}
            title={transaction ? 'Edit Transaction' : (expenseType === 'income' ? 'Log Income' : 'New Expense')}
            size="lg"
            className="text-left"
            // A long form with unsaved input — a stray backdrop click should not
            // discard what the user typed. Escape still closes deliberately.
            closeOnBackdrop={false}
            header={
                <div className="flex items-center gap-3">
                    <div className={`size-10 rounded-2xl bg-gradient-to-br flex items-center justify-center shadow-lg ${expenseType === 'income' ? 'from-emerald-500 to-teal-500 shadow-emerald-500/30' : 'from-purple-600 to-pink-600 shadow-purple-600/30'
                        }`}>
                        {expenseType === 'income' ? <TrendingUp size={20} className="text-white" /> : <Sparkles size={20} className="text-white" />}
                    </div>
                    <div>
                        <h2 className="text-xl font-black text-gray-900 dark:text-white">
                            {transaction ? 'Edit Transaction' : (expenseType === 'income' ? 'Log Income' : 'New Expense')}
                        </h2>
                        <p className="text-xs text-gray-500 dark:text-purple-300/60">
                            {expenseType === 'income' ? 'Track your earnings' : 'Track your spending effortlessly'}
                        </p>
                    </div>
                </div>
            }
        >

                {/* Expense Type Tabs - Only show if > 1 tab available */}
                {tabs.length > 1 && (
                    <div className="flex gap-1.5 p-1.5 bg-gray-100/80 dark:bg-white/5 rounded-2xl mb-6 backdrop-blur-sm overflow-x-auto">
                        {tabs.map(tab => (
                            <button
                                key={tab.id}
                                onClick={() => handleTabChange(tab.id)}
                                className={`flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-xs font-bold transition-all duration-300 min-w-max ${expenseType === tab.id
                                    ? (tab.id === 'income' ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-500/40 ring-1 ring-emerald-400/30' : 'bg-purple-600 text-white shadow-lg shadow-purple-500/40 ring-1 ring-purple-400/30')
                                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white hover:bg-white/60 dark:hover:bg-white/10'
                                    }`}
                            >
                                {tab.icon}
                                <span className="hidden sm:inline">{tab.label}</span>
                            </button>
                        ))}
                    </div>
                )}

                <form onSubmit={handleSave} className="space-y-5">

                    {/* Amount */}
                    <div>
                        <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider mb-2">
                            Amount *
                        </label>
                        <div className="relative">
                            <span className={`absolute left-4 top-1/2 -translate-y-1/2 font-bold text-lg ${expenseType === 'income' ? 'text-emerald-500' : 'text-purple-500 dark:text-purple-400'}`}>$</span>
                            <input
                                type="number"
                                step="0.01"
                                value={amount}
                                readOnly={!!transaction?.linkedInstallmentId || !!transaction?.isPlanRefund || selectedDebt?.type === 'bnpl'}
                                onChange={(e) => { setAmountIsManual(true); typedAmount.current = e.target.value; setAmount(e.target.value); }}
                                placeholder="0.00"
                                className={`w-full pl-10 pr-4 py-3.5 rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white text-lg font-bold placeholder-gray-400 dark:placeholder-purple-300/30 focus:outline-none focus:ring-2 focus:border-transparent transition-all ${expenseType === 'income' ? 'focus:ring-emerald-500' : 'focus:ring-purple-500'
                                    }`}
                                autoFocus={expenseType === 'general' && !transaction}
                            />
                        </div>
                        {transaction?.isPlanRefund && <p className="mt-2 text-xs">Refund amounts are fixed. Undo this refund and record it again to change the amount or plan.</p>}
                    </div>

                    {/* Category Selection (Merged into General) */}
                    {expenseType === 'general' && (
                        <div className="space-y-3">
                            <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider">
                                Select Category
                            </label>

                            <div className="grid grid-cols-3 gap-2.5 max-h-60 overflow-y-auto custom-scrollbar p-2">
                                {availableCategories.length === 0 ? (
                                    <div className="col-span-3 text-center py-4 text-gray-400 dark:text-purple-300/50 text-xs">
                                        No budgets found for this month ({formatDateForDisplay(date, { month: 'long' })}).
                                    </div>
                                ) : availableCategories.map(budget => {
                                    const spent = budget.spent || 0;
                                    const remaining = budget.limit - spent;
                                    const isFullySpent = remaining <= 0;

                                    const isSelected = selectedBudget
                                        ? selectedBudget.id === budget.id
                                        : (category !== '' && category === budget.category);

                                    return (
                                        <button
                                            key={budget.id}
                                            type="button"
                                            onClick={() => handleBudgetSelect(budget)}
                                            style={isSelected ? { background: '#9333ea' } : undefined}
                                            className={`group relative flex flex-col items-center justify-center p-2.5 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${isSelected
                                                ? 'border-transparent shadow-lg shadow-purple-600/40 scale-[1.02] text-white'
                                                : isFullySpent
                                                    ? 'bg-gray-50 dark:bg-white/5 border-gray-100 dark:border-white/5 opacity-60 grayscale hover:grayscale-0 hover:opacity-100'
                                                    : 'bg-white dark:bg-white/5 border-gray-100 dark:border-white/10 hover:border-purple-300 dark:hover:border-purple-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                                }`}
                                        >
                                            {isSelected && (
                                                <div className="absolute top-1.5 right-1.5 size-4 rounded-full bg-white/30 flex items-center justify-center backdrop-blur-sm">
                                                    <Check size={10} className="text-white" strokeWidth={3} />
                                                </div>
                                            )}
                                            <div className={`size-8 rounded-lg flex items-center justify-center mb-1.5 transition-all ${isSelected ? 'bg-white/20 ring-2 ring-white/40' : 'bg-purple-50 dark:bg-purple-500/10'}`}>
                                                <span className={`material-symbols-outlined text-[16px] ${isSelected ? 'text-white' : 'text-purple-500 dark:text-purple-400'}`}>category</span>
                                            </div>
                                            <p className="font-bold text-[10px] text-center truncate w-full">{budget.category}</p>
                                            <p className={`text-[9px] text-center font-bold mt-0.5 ${isSelected ? 'text-white/80' : remaining > 0 ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-500'}`}>
                                                ${remaining.toFixed(0)} left
                                            </p>
                                        </button>
                                    );
                                })}

                                <button
                                    type="button"
                                    onClick={() => {
                                        setCategory('Other');
                                        setSelectedBudget(null);
                                    }}
                                    style={category === 'Other' ? { background: '#9333ea' } : undefined}
                                    className={`group relative flex flex-col items-center justify-center p-2.5 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${category === 'Other'
                                        ? 'border-transparent shadow-lg shadow-purple-600/40 scale-[1.02] text-white'
                                        : 'bg-white dark:bg-white/5 border-gray-100 dark:border-white/10 hover:border-purple-300 dark:hover:border-purple-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                        }`}
                                >
                                    {category === 'Other' && (
                                        <div className="absolute top-1 right-1 size-4 rounded-full bg-white/30 flex items-center justify-center backdrop-blur-sm">
                                            <Check size={10} className="text-white" strokeWidth={3} />
                                        </div>
                                    )}
                                    <div className={`size-8 rounded-full flex items-center justify-center mb-1.5 transition-colors ${category === 'Other' ? 'bg-white/20' : 'bg-gray-100 dark:bg-white/10'}`}>
                                        <span className={`material-symbols-outlined text-sm ${category === 'Other' ? 'text-white' : 'text-gray-500 dark:text-white'}`}>more_horiz</span>
                                    </div>
                                    <span className={`text-[10px] font-bold ${category === 'Other' ? 'text-white' : 'text-gray-500 dark:text-purple-300'}`}>Other</span>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Debt Picker */}
                    {expenseType === 'debt' && (
                        <div className="space-y-3">
                            <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider">
                                Select Debt to Pay
                            </label>
                            <div className="grid grid-cols-3 gap-2 max-h-60 overflow-y-auto custom-scrollbar p-2">
                                {debts.length === 0 ? (
                                    <div className="col-span-3 text-center py-8 text-gray-400 dark:text-purple-300/50 text-sm">
                                        No debts tracked. Add one in the Debts tab!
                                    </div>
                                ) : debts.map(debt => {
                                    const isSelected = selectedDebt?.id === debt.id;

                                    // Paid in the form's month? BL-O139: this was a seventh
                                    // copy of the BL-O121 name guess ($100 tolerance, no
                                    // type check, no charge check), so a fee charged to a
                                    // card greyed it out as paid. Use the one shared rule.
                                    // BL-O149: and sum it, as DebtCard does. Any linked
                                    // payment used to count, so $10 of a $25 minimum read as paid.
                                    const payment = paymentStatusFor(debt, transactions, date.slice(0, 7));
                                    const paymentState = payment.state;
                                    // BL-O190: a provider's minimum is what is still pending, so
                                    // $25 paid of two $25 installments matched it and read as paid.
                                    // A provider is not paid while any of its active plans has a
                                    // pending installment due by the form's month, overdue included.
                                    // With no plan here for it, the rule above stands alone.
                                    const installmentStillDue = debt.type === 'bnpl' && allBNPLPlans.some(plan => plan.debtId === debt.id
                                        && plan.installments.some(row => row.status === 'pending' && typeof row.dueDate === 'string' && row.dueDate.slice(0, 7) <= date.slice(0, 7)));
                                    const isPaid = (paymentState === 'paid' || paymentState === 'overpaid') && !installmentStillDue;

                                    return (
                                        <button
                                            key={debt.id}
                                            type="button"
                                            onClick={() => handleDebtSelect(debt)}
                                            style={isSelected ? { background: '#9333ea' } : undefined}
                                            className={`group relative flex flex-col items-center justify-center p-2.5 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${isSelected
                                                ? 'border-transparent shadow-lg shadow-purple-600/40 scale-[1.02] text-white'
                                                : isPaid
                                                    ? 'bg-gray-100 dark:bg-white/5 border-gray-200 dark:border-white/10 opacity-60 grayscale'
                                                    : 'bg-white dark:bg-white/5 border-gray-200 dark:border-white/10 hover:border-purple-300 dark:hover:border-purple-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                                }`}
                                        >
                                            {isSelected && (
                                                <div className="absolute top-1 right-1 size-4 rounded-full bg-white/30 flex items-center justify-center backdrop-blur-sm">
                                                    <Check size={10} className="text-white" strokeWidth={3} />
                                                </div>
                                            )}
                                            {isPaid && !isSelected && (
                                                <div className="absolute top-1 right-1 size-4 rounded-full bg-emerald-500/20 flex items-center justify-center">
                                                    <Check size={10} className="text-emerald-500" strokeWidth={3} />
                                                </div>
                                            )}

                                            <div className={`size-8 rounded-lg flex items-center justify-center mb-1.5 transition-colors ${isSelected
                                                ? 'bg-white/20'
                                                : (debt.type === 'bnpl' ? 'bg-orange-100 dark:bg-orange-500/20' : 'bg-red-100 dark:bg-red-500/20')
                                                }`}>
                                                <CreditCard size={14} className={isSelected ? 'text-white' : (debt.type === 'bnpl' ? 'text-orange-500 dark:text-orange-400' : 'text-red-500 dark:text-red-400')} />
                                            </div>
                                            <p className={`font-bold text-[10px] text-center truncate w-full transition-colors ${isSelected ? 'text-white' : 'text-gray-700 dark:text-white'}`}>{debt.name}</p>
                                            <p className={`text-[10px] text-center font-bold mt-0.5 ${isSelected ? 'text-white/80' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                ${debt.type === 'bnpl' ? debt.minPayment?.toFixed(0) || '—' : payment.remaining.toLocaleString()}
                                            </p>
                                        </button>
                                    );
                                })}
                            </div>

                            {selectedDebt?.type === 'bnpl' && !transaction && (
                                <label className="block mt-4 text-sm font-bold">BNPL installment
                                    <select aria-label="BNPL installment" value={bnplSelection} onChange={event => {
                                        if (!event.target.value) { leaveInstallment(); return; }
                                        setBnplSelection(event.target.value);
                                        const option = bnplOptions.find(row => row.key === event.target.value);
                                        if (option) { setAmount(String(option.installment.amount)); setInterestAmount('0'); setDescription(`BNPL Payment: ${option.plan.merchant}`); }
                                    }} className="w-full mt-2 p-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)]">
                                        <option value="">Choose a pending installment</option>
                                        {bnplOptions.map(option => <option key={option.key} value={option.key}>{option.plan.merchant} · {option.installment.dueDate} · {formatCurrency(option.installment.amount)}</option>)}
                                    </select>
                                    {bnplOptions.length === 0 && <p className="mt-2 text-xs">No pending installments are available. Open the provider to review its plans.</p>}
                                </label>
                            )}
                            {transaction?.linkedInstallmentId && <p className="mt-3 text-xs">Installment amounts are fixed. Delete this payment and edit the pending schedule to change its amount.</p>}
                            {/* Interest Split Input */}
                            {selectedDebt && selectedDebt.type !== 'bnpl' && (
                                <div className="mt-4 p-4 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20 animate-fade-in-up">
                                    <label className="block text-xs font-bold text-purple-700 dark:text-purple-300 uppercase tracking-wider mb-2 flex items-center justify-between">
                                        <span>Interest or Fees?</span>
                                        <span className="text-[10px] bg-purple-200 dark:bg-purple-500/30 text-purple-800 dark:text-purple-200 px-1.5 py-0.5 rounded-full">Optional</span>
                                    </label>
                                    <div className="relative">
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-purple-400 font-bold">$</span>
                                        <input
                                            type="number"
                                            step="0.01"
                                            placeholder="0.00"
                                            value={interestAmount}
                                            onChange={(e) => setInterestAmount(e.target.value)}
                                            className="w-full pl-8 pr-4 py-3 bg-white dark:bg-black/20 border border-purple-200 dark:border-purple-500/30 rounded-xl font-bold text-purple-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500 transition-all placeholder-purple-300/50"
                                        />
                                    </div>
                                    <p className="text-[10px] text-purple-600/70 dark:text-purple-300/50 mt-2 leading-relaxed">
                                        Of this payment, <b>${Math.max(0, (parseFloat(amount) || 0) - (parseFloat(interestAmount) || 0)).toFixed(2)}</b> will count as principal reduction.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Subscription Picker */}
                    {expenseType === 'subscription' && (
                        <div className="space-y-3">
                            <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider">
                                Select Subscription to Pay
                            </label>
                            <div className="grid grid-cols-3 gap-2 max-h-60 overflow-y-auto custom-scrollbar p-2">
                                {subscriptions.length === 0 ? (
                                    <div className="col-span-3 text-center py-8 text-gray-400 dark:text-purple-300/50 text-sm">
                                        No subscriptions tracked. Add one in the Subscriptions tab!
                                    </div>
                                ) : subscriptions.map(sub => {
                                    const isSelected = selectedSubscription?.id === sub.id;

                                    const [y, m] = date.split('-').map(Number);
                                    const matches = subscriptionPaymentStatus(sub, transactions.filter(t => t.id !== transaction?.id), y, m - 1, subscriptions);
                                    const isFullyPaid = matches.length > 0 && matches.every(match => match.isPaid);
                                    const remaining = matches.reduce((sum, match) => sum + Math.round(match.remaining * 100), 0) / 100;
                                    const sameName = subscriptions.filter(s => s.name.trim().toLowerCase() === sub.name.trim().toLowerCase());
                                    const nameOrdinal = sameName.findIndex(s => s.id === sub.id) + 1;

                                    return (
                                        <button
                                            key={sub.id}
                                            type="button"
                                            onClick={() => handleSubscriptionSelect(sub)}
                                            style={isSelected ? { background: '#9333ea' } : undefined}
                                            className={`group relative flex flex-col items-center justify-center p-2.5 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${isSelected
                                                ? 'border-transparent shadow-lg shadow-purple-600/40 scale-[1.02] text-white'
                                                : isFullyPaid
                                                    ? 'bg-gray-50 dark:bg-white/5 border-gray-100 dark:border-white/5 opacity-60 grayscale hover:grayscale-0 hover:opacity-100'
                                                    : 'bg-white dark:bg-white/5 border-gray-200 dark:border-white/10 hover:border-purple-300 dark:hover:border-purple-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                                }`}
                                        >
                                            {isSelected && (
                                                <div className="absolute top-1 right-1 size-4 rounded-full bg-white/30 flex items-center justify-center backdrop-blur-sm">
                                                    <Check size={10} className="text-white" strokeWidth={3} />
                                                </div>
                                            )}
                                            {isFullyPaid && !isSelected && (
                                                <div className="absolute top-1 right-1 size-4 rounded-full bg-emerald-500/20 flex items-center justify-center backdrop-blur-sm">
                                                    <Check size={10} className="text-emerald-500" strokeWidth={3} />
                                                </div>
                                            )}
                                            <div
                                                className={`size-8 rounded-lg flex items-center justify-center mb-1.5 text-xs font-black shadow-sm transition-all ${isSelected ? 'ring-2 ring-white/40' : ''}`}
                                                style={{ backgroundColor: sub.logoBg, color: sub.logoColor }}
                                            >
                                                {sub.logoText}
                                            </div>
                                            <p className={`font-bold text-[10px] text-center truncate w-full transition-colors ${isSelected ? 'text-white' : 'text-gray-700 dark:text-white'}`}>{sub.name}</p>
                                            {sameName.length > 1 && <p className="text-[10px] opacity-70">{nameOrdinal} of {sameName.length} with this name</p>}
                                            <p className={`text-[10px] text-center font-bold ${isSelected ? 'text-white/80' : isFullyPaid ? 'text-emerald-500' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                {isFullyPaid ? 'Paid' : matches.length ? `$${remaining.toFixed(2)} remaining` : 'No bill this month'}
                                            </p>
                                        </button>
                                    );
                                })}
                            </div>

                            {selectedSubscription && (
                                <div className="mt-4 p-3 rounded-xl bg-purple-50 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/20 animate-fade-in-up">
                                    <label className="block text-xs font-bold text-purple-700 dark:text-purple-300 uppercase tracking-wider mb-2 flex items-center justify-between">
                                        <span>Select Bill to Pay</span>
                                        <span className="text-[10px] bg-purple-200 dark:bg-purple-500/30 text-purple-800 dark:text-purple-200 px-1.5 py-0.5 rounded-full">Optional</span>
                                    </label>

                                    {billOptions.length > 0 ? (
                                        <>
                                            <select
                                                aria-label="Bill occurrence"
                                                value={linkedSubscriptionDate}
                                                onChange={(e) => setLinkedSubscriptionDate(e.target.value)}
                                                className="w-full px-3 py-2.5 rounded-lg bg-white dark:bg-black/20 border border-purple-200 dark:border-purple-500/30 text-sm font-bold text-gray-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
                                            >
                                                <option value="">-- Just record a payment --</option>
                                                {billOptions.map(dateStr => {
                                                    const label = formatDateForDisplay(dateStr, { month: 'short', day: 'numeric', weekday: 'short' });
                                                    return (
                                                        <option key={dateStr} value={dateStr}>
                                                            Due: {label}
                                                        </option>
                                                    );
                                                })}
                                            </select>
                                            <p className="text-[10px] text-purple-600/70 dark:text-purple-300/50 mt-1.5 leading-relaxed">
                                                Selecting a date applies this amount to that bill. It is marked paid only when fully covered.
                                            </p>
                                        </>
                                    ) : (
                                        <p className="text-xs text-gray-500 dark:text-gray-400 italic py-1">
                                            No upcoming bills found within range. (Renewal: {selectedSubscription.renewalDate})
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* NEW: Income Source Picker */}
                    {expenseType === 'income' && (
                        <div className="space-y-3">
                            <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider">
                                Select Income Source
                            </label>
                            <div className="grid grid-cols-2 gap-2 max-h-60 overflow-y-auto custom-scrollbar p-2">
                                {incomeSources.map(source => {
                                    // BL-O91: this was hardcoded `false`, because the picker only
                                    // rendered while nothing was selected — so the green highlight,
                                    // the check badge and the white text were all unreachable.
                                    //
                                    // The guard was the real problem, not the styling. With the
                                    // picker hidden after a pick, a salary or windfall source could
                                    // not be changed at all: only the reimbursement branch offered a
                                    // "Change Source" button. Now the picker stays, the selection is
                                    // visible, and any source can be swapped by tapping another.
                                    const isSelected = selectedIncomeSource?.id === source.id;
                                    return (
                                        <button
                                            key={source.id}
                                            type="button"
                                            onClick={() => handleIncomeSourceSelect(source)}
                                            style={isSelected ? { background: '#10b981' } : undefined}
                                            className={`group relative flex flex-col items-center justify-center p-3 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${isSelected
                                                ? 'border-transparent shadow-lg shadow-emerald-600/40 scale-[1.02] text-white'
                                                : 'bg-white dark:bg-white/5 border-gray-200 dark:border-white/10 hover:border-emerald-300 dark:hover:border-emerald-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                                }`}
                                        >
                                            {isSelected && (
                                                <div className="absolute top-1 right-1 size-4 rounded-full bg-white/30 flex items-center justify-center backdrop-blur-sm">
                                                    <Check size={10} className="text-white" strokeWidth={3} />
                                                </div>
                                            )}
                                            <div className="font-bold">{source.name}</div>
                                            <div className={`text-xs ${isSelected ? 'text-white/80' : 'text-emerald-500'}`}>{source.type === 'reimbursement' ? 'Reimbursement' : `Est: $${source.expectedMonthly}`}</div>
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    )}

                    {(isReimbursement || canDeselectMissingReimbursement) && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center">
                                {isReimbursement && (
                                    <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider">
                                        Select Budget to Refund
                                    </label>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        incomeSourceChanged.current = true;
                                        setReimbursementBudget(null);
                                        setSelectedIncomeSource(null);
                                    }}
                                    className="text-[10px] text-emerald-500 hover:underline"
                                >
                                    Change Source
                                </button>
                            </div>

                            {isReimbursement && (
                                <div className="grid grid-cols-3 gap-2.5 max-h-60 overflow-y-auto custom-scrollbar p-2">
                                    {availableCategories.map(budget => {
                                        const isSelected = reimbursementCategory === budget.category;
                                        return (
                                            <button
                                                key={budget.id}
                                                type="button"
                                                onClick={() => {
                                                    setLastPickedReimbursementCategory(budget.category);
                                                    setReimbursementBudget({ category: budget.category, origin: 'picked' });
                                                }}
                                                style={isSelected ? { background: '#10b981' } : undefined}
                                                className={`group relative flex flex-col items-center justify-center p-2.5 rounded-xl border transition-all duration-300 hover:scale-105 hover:shadow-xl ${isSelected
                                                    ? 'border-transparent shadow-lg shadow-emerald-600/40 scale-[1.02] text-white'
                                                    : 'bg-white dark:bg-white/5 border-gray-100 dark:border-white/10 hover:border-emerald-300 dark:hover:border-emerald-500/50 hover:bg-gray-50 dark:hover:bg-white/10 text-gray-700 dark:text-white'
                                                    }`}
                                            >
                                                <div className={`size-8 rounded-lg flex items-center justify-center mb-1.5 transition-all ${isSelected ? 'bg-white/20 ring-2 ring-white/40' : 'bg-emerald-50 dark:bg-emerald-500/10'}`}>
                                                    <span className={`material-symbols-outlined text-[16px] ${isSelected ? 'text-white' : 'text-emerald-500 dark:text-emerald-400'}`}>category</span>
                                                </div>
                                                <p className="font-bold text-[10px] text-center truncate w-full">{budget.category}</p>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Date */}
                    <div>
                        <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider mb-2">
                            Date
                        </label>
                        <input
                            type="date"
                            value={date}
                            onChange={(e) => setDate(e.target.value)}
                            className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent transition-all"
                        />
                        {isDateLocked && (
                            <div className="mt-2 p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-2">
                                <div className="size-8 rounded-lg bg-red-500/20 flex items-center justify-center shrink-0">
                                    <Lock size={16} className="text-red-500" />
                                </div>
                                <div>
                                    <p className="text-xs font-bold text-red-500">Month Locked</p>
                                    <p className="text-[10px] text-red-400/80">You cannot edit records in a closed month.</p>
                                </div>
                            </div>
                        )}
                        {!isDateLocked && futureProblem && (
                            <div role="alert" className="mt-2 p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-3 animate-in fade-in slide-in-from-top-2">
                                <div className="size-8 rounded-lg bg-red-500/20 flex items-center justify-center shrink-0">
                                    <AlertTriangle size={16} className="text-red-500" />
                                </div>
                                <div>
                                    <p className="text-xs font-bold text-red-500">Future Date</p>
                                    <p className="text-[10px] text-red-400/80">{futureProblem}</p>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Description */}
                    <div>
                        <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider mb-2">
                            Description
                        </label>
                        <input
                            type="text"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Optional notes..."
                            className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white font-medium placeholder-gray-400 dark:placeholder-purple-300/30 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent transition-all"
                        />
                    </div>

                    {/* Recurring Toggle */}
                    {expenseType !== 'income' && <div className="flex items-center justify-between p-4 rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10">
                        <div>
                            <p className="text-sm font-bold text-gray-900 dark:text-white">
                                Recurring Expense
                            </p>
                            <p className="text-xs text-gray-500 dark:text-purple-300/60">
                                This expense repeats monthly
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => setIsRecurring(!isRecurring)}
                            className={`relative w-14 h-7 rounded-full transition-all duration-300 ${isRecurring
                                ? 'bg-gradient-to-r from-purple-600 to-pink-600 shadow-lg shadow-purple-600/30'
                                : 'bg-gray-300 dark:bg-white/10'
                                }`}
                        >
                            <div className={`absolute top-1 left-1 size-5 rounded-full bg-white shadow-md transition-transform duration-300 ${isRecurring ? 'translate-x-7' : 'translate-x-0'
                                }`}></div>
                        </button>
                    </div>}

                    {/* NEW: Payment Method Selection */}
                    {(expenseType === 'general' || expenseType === 'income' || expenseType === 'debt' || expenseType === 'subscription') && (
                        <div>
                            <label className="block text-xs font-bold text-gray-500 dark:text-purple-300/80 uppercase tracking-wider mb-2">
                                {expenseType === 'income' ? 'Deposit To (Optional)' : 'Paid From (Optional)'}
                            </label>
                            <select
                                value={paymentSource ? `${paymentSource.kind}:${paymentSource.id}` : ''}
                                onChange={(e) => {
                                    const [kind, ...rest] = e.target.value.split(':');
                                    const id = rest.join(':');
                                    setPaymentSource(
                                        (kind === 'account' || kind === 'debt') && id ? { kind, id } : null
                                    );
                                }}
                                className="w-full px-4 py-3 rounded-xl bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 text-gray-900 dark:text-white font-medium focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-transparent transition-all"
                            >
                                <option value="">-- No Account Linked --</option>

                                {!hasRelevantAccounts && (
                                    <option disabled>⚠️ No accounts found (Add in Dashboard)</option>
                                )}

                                {assetAccounts.length > 0 && (
                                    <optgroup label="Checking & Savings">
                                        {assetAccounts.map(acc => (
                                            <option key={acc.id} value={`account:${acc.id}`}>{acc.name} ({formatCurrency(acc.balance)})</option>
                                        ))}
                                    </optgroup>
                                )}
                                {expenseType !== 'income' && paidFromCards.length > 0 && (
                                    <optgroup label="Credit Cards">
                                        {paidFromCards.map(d => (
                                            <option key={d.id} value={`debt:${d.id}`}>{d.name} (Credit)</option>
                                        ))}
                                    </optgroup>
                                )}
                            </select>
                            <p className="text-[10px] text-gray-400 mt-1">
                                {sourceDebtId
                                    ? "Charging this card raises what it owes."
                                    : "If selected, the transaction amount will update this account's balance."}
                            </p>
                        </div>
                    )}

                    {/* Preview */}
                    {previewCategory && amount && (
                        <div className="p-4 rounded-xl bg-gradient-to-br from-purple-50 to-pink-50 dark:from-purple-600/10 dark:to-pink-600/10 border border-purple-200 dark:border-purple-500/20">
                            <p className="text-[10px] font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider mb-3">Preview</p>
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="size-10 rounded-xl bg-purple-100 dark:bg-purple-500/20 flex items-center justify-center">
                                        <span className="material-symbols-outlined text-purple-600 dark:text-purple-400 text-[20px]">
                                            {expenseType === 'subscription' ? 'autorenew' : expenseType === 'debt' ? 'credit_card' : expenseType === 'income' ? 'trending_up' : 'category'}
                                        </span>
                                    </div>
                                    <div>
                                        <p className="font-bold text-gray-900 dark:text-white">{description || previewCategory}</p>
                                        <p className="text-xs text-gray-500 dark:text-purple-300/60">
                                            {previewCategory} {expenseType !== 'income' && isRecurring && '· Recurring'}
                                        </p>
                                    </div>
                                </div>
                                <div className="text-right">
                                    <p className={`text-lg font-black ${expenseType === 'income' ? 'text-emerald-500 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
                                        {expenseType === 'income' ? '+' : '-'}${parseFloat(amount).toLocaleString()}
                                    </p>
                                    <p className="text-xs text-gray-500 dark:text-purple-300/60">{formatDateForDisplay(date)}</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="flex gap-3 pt-2">
                        <button
                            type="button"
                            onClick={onCancel}
                            disabled={isSubmitting}
                            className="flex-1 px-4 py-3.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-white/5 border border-transparent dark:border-white/10 text-gray-700 dark:text-purple-300 font-bold dark:hover:bg-white/10 dark:hover:text-white transition-all"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isSubmitting}
                            // BL-O18: a window.confirm asked "Are you sure you want to proceed?"
                            // here when the month was locked — and answering yes proceeded straight
                            // into addTransaction refusing the write anyway. It asked a question
                            // whose "yes" it had no intention of honouring.
                            //
                            // Removed rather than made to unlock: closing a month is deliberate, and
                            // the date field already shows a "Month Locked — You cannot edit records
                            // in a closed month" banner the moment a locked date is picked.
                            //
                            // The submit is deliberately NOT disabled. addTransaction's guard stays
                            // the real enforcement, and tests/closed-month.spec.ts drives this exact
                            // path to prove a refused expense does not advance the subscription's
                            // renewalDate. Disabling the button would put that guard out of reach of
                            // the UI and make it untestable end to end — the BL-O17 trap.
                            className={`flex-1 px-4 py-3.5 rounded-xl text-white font-bold shadow-lg hover:scale-[1.02] transition-all disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100 ${expenseType === 'income'
                                ? 'bg-gradient-to-r from-emerald-600 to-teal-600 shadow-emerald-600/30 hover:shadow-emerald-600/50'
                                : 'bg-gradient-to-r from-purple-600 to-pink-600 shadow-purple-600/30 hover:shadow-purple-600/50'
                                }`}
                        >
                            {isSubmitting
                                ? 'Saving…'
                                : transaction ? 'Save Changes' : (expenseType === 'income' ? 'Log Income' : 'Add Expense')}
                        </button>
                    </div>
                </form>
        </Modal>
    );
};

export default AddExpenseModal;


