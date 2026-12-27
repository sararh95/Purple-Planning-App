import React, { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '../../context/FinanceContext';
import { parseLocalDate, getTodayLocalDateString, formatLocalDateString } from '../../utils/dateUtils';
import { getCurrentMonthId, formatCurrency } from '../../utils';
import { Budget, Invoice, Transaction, MonthlyClosure } from '../../types';
import { analyzeBudgetHealth, BudgetInsight, suggestCategories, CategorySuggestion } from '../../services/ai/cloudAIService';
import toast from 'react-hot-toast';
import { dashboardBudgets } from '../../utils/dashboardData';
import { cashAvailability } from '../../utils/cashAvailability';
import { monthKeyOf, normaliseCategory } from '../../../functions/src/budgetMatching';
import { actionFitsResult, calculateMonthResult, reconcileDraftClosure } from '../../utils/budgetLogic';
import { budgetDocId } from '../../utils/budgetId';
import { budgetCreateProblem } from '../../utils/budgetDuplicate';
import { carryFor, closeChoiceProblem, missingMoneyAfterActionChange, parseMoneyInput } from '../../utils/monthEndRules';
import { isClosedMonth } from '../../services/monthClosure';
import { monthCloseProblem } from '../../utils/monthClosable';

interface MonthEndWizardProps {
    month: Date; // The month we are closing (e.g., Jan 1st)
    onClose: () => void;
}

type WizardStep = 'reconciliation' | 'income-audit' | 'credit-card-review' | 'financial-health' | 'budget-prep' | 'summary';
type VarianceAction = NonNullable<MonthlyClosure['selectedAction']> | null;
type BudgetPrepCard = BudgetInsight & {
    budget: Budget;
    rowKey: string;
    offersUpdate: boolean;
    duplicatePreview: boolean;
};
const INVALID_ADJUSTMENT_MESSAGE = 'Go back to Financial Health and enter a valid amount or clear the adjustment.';

const budgetPrepRowKey = (budget: Budget) =>
    budget.id ? `id:${budget.id}` : JSON.stringify([budget.month ?? '', budget.category]);

const MonthEndWizard: React.FC<MonthEndWizardProps> = ({ month, onClose }) => {
    const navigate = useNavigate();
    const {
        transactions, budgets, incomeSources, updateTransaction,
        updateInvoice, payInvoice, addTransaction, addBudget, correctDebtBalance, user,
        goals, debts, spendingDebts, accounts, subscriptions, updateDebt, finalizeMonth, reopenMonth, saveMonthDraft, prepareMonthlyBudgets,
        monthlyClosures, isMonthLocked
    } = useFinance();

    // BL-O102: this read the separate `sinkingFunds` collection, so the picker below
    // was EMPTY for anyone who had only created funds on /#/sinking-funds — which
    // reads `goals`. Surplus could then be allocated only to a fund that page never
    // showed. Sara's decision: a fund IS a goal, so both now read the same store.
    const sinkingFunds = goals;

    const [isSaving, setIsSaving] = useState(false);
    const paymentCommand = React.useRef({ intent: '', id: '' });
    const closeCommand = React.useRef({ intent: '', id: '' });
    const correctionCommand = React.useRef({ intent: '', id: '' });
    const correctionBaseline = React.useRef(0);
    const [step, setStep] = useState<WizardStep>('reconciliation');
    const [creatingBudgetFor, setCreatingBudgetFor] = useState<string | null>(null);
    const [newBudget, setNewBudget] = useState<{ category: string, limit: number, type: 'need' | 'want' | 'savings' }>({ category: '', limit: 0, type: 'want' });
    const [{ action: selectedVarianceAction, missingMoney: isPhantomSurplus }, setVarianceChoice] = useState<{
        action: VarianceAction;
        missingMoney: boolean;
    }>({ action: null, missingMoney: false });
    const [targetSinkingFundId, setTargetSinkingFundId] = useState<string | null>(null);
    /** A fund that was deleted counts as not chosen. */
    const targetFundId = sinkingFunds.some(fund => fund.id === targetSinkingFundId) ? targetSinkingFundId : null;
    const [adjustmentInput, setAdjustmentInput] = useState<string | number | null>(null);
    const [isEditingVariance, setIsEditingVariance] = useState(false);
    const [closeProblem, setCloseProblem] = useState<string | null>(null);

    const chooseVarianceAction = React.useCallback((action: VarianceAction) => {
        setVarianceChoice(previous => ({
            action,
            missingMoney: missingMoneyAfterActionChange(previous.missingMoney, previous.action, action),
        }));
        setCloseProblem(null);
    }, []);
    const setIsPhantomSurplus = (missingMoney: boolean) => {
        setVarianceChoice(previous => ({ ...previous, missingMoney }));
        setCloseProblem(null);
    };

    // Budget Prep State
    const [budgetInsights, setBudgetInsights] = useState<BudgetPrepCard[]>([]);

    const [budgetActionMap, setBudgetActionMap] = useState<Record<string, 'keep' | 'update' | 'custom'>>({});
    const [customTexts, setCustomTexts] = useState<Record<string, string>>({});
    const [editingBudgetKey, setEditingBudgetKey] = useState<string | null>(null);
    const [showCustomError, setShowCustomError] = useState(false);
    const [isLoadingInsights, setIsLoadingInsights] = useState(false);

    // AI Categorization State
    const [categorySuggestions, setCategorySuggestions] = useState<CategorySuggestion[]>([]);
    const [isCategorizing, setIsCategorizing] = useState(false);

    // Formatting Helpers
    const monthName = month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const previousMonthName = new Date(month.getFullYear(), month.getMonth() - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const startOfMonth = new Date(month.getFullYear(), month.getMonth(), 1); // Local
    const endOfMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0); // Local end

    // Check for existing closure (Draft or Final)
    const closureId = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
    const existingClosure = useMemo(() => monthlyClosures.find(c => c.id === closureId), [monthlyClosures, closureId]);
    const isClosed = isClosedMonth(existingClosure);
    const closeDateProblem = step === 'summary' && !isClosed ? monthCloseProblem(closureId, getCurrentMonthId()) : '';
    const adjustedVariance = typeof adjustmentInput === 'string'
        ? parseMoneyInput(adjustmentInput, true)
        : adjustmentInput;
    const hasInvalidAdjustment = typeof adjustmentInput === 'string'
        && adjustmentInput.trim() !== ''
        && adjustedVariance === null;
    const hasAdjustment = adjustedVariance !== null || hasInvalidAdjustment;

    // --- STEP 1: RECONCILIATION DATA ---
    const problemTransactions = useMemo(() => {
        return transactions.filter(t => {
            const d = parseLocalDate(t.date);
            // Check date range
            if (d < startOfMonth || d > endOfMonth) return false;

            // Check criteria
            return t.category === 'Uncategorized' || t.category === 'Other';
        }).sort((a, b) => a.date.localeCompare(b.date));
    }, [transactions, month]);

    const hasUncategorized = problemTransactions.some(t => t.category === 'Uncategorized');

    // --- STEP 2: INCOME AUDIT DATA ---
    const overdueInvoices = useMemo(() => {
        const results: { sourceId: string; sourceName: string; invoice: Invoice }[] = [];

        incomeSources.forEach(source => {
            if (!source.pendingInvoices) return;

            source.pendingInvoices.forEach(inv => {
                if (inv.status !== 'pending') return;

                // Compare dates strictly as strings YYYY-MM-DD
                const invDate = inv.dueDate;
                const endOfMonthStr = formatLocalDateString(endOfMonth);

                if (invDate <= endOfMonthStr) {
                    results.push({ sourceId: source.id, sourceName: source.name, invoice: inv });
                }
            });
        });

        return results;
    }, [incomeSources, month]);

    // --- STEP 2.5: CREDIT CARD REVIEW ---
    const creditCards = debts.filter(d => d.type === 'credit_card');
    const allAccounts = accounts;
    const [confirmedCards, setConfirmedCards] = useState<string[]>([]);
    const [cardAdjustments, setCardAdjustments] = useState<Record<string, number>>({});
    const [isEditingCard, setIsEditingCard] = useState<string | null>(null);
    const [paymentSourceId, setPaymentSourceId] = useState<string>('');
    const [isPayingCard, setIsPayingCard] = useState<string | null>(null);
    const [customPaymentAmounts, setCustomPaymentAmounts] = useState<Record<string, number>>({});
    const [editingDueDateCardId, setEditingDueDateCardId] = useState<string | null>(null);
    const [tempDueDate, setTempDueDate] = useState<string>(''); // Store as string for input

    // --- STEP 3: FINANCIAL HEALTH DATA ---
    const closingBudgets = useMemo(() => dashboardBudgets(budgets, transactions, closureId, getCurrentMonthId()), [budgets, transactions, closureId]);
    const totalLimit = closingBudgets.reduce((sum, budget) => sum + Math.round(budget.limit * 100), 0) / 100;
    const monthResult = useMemo(
        () => calculateMonthResult(transactions, closureId, monthlyClosures, spendingDebts),
        [transactions, closureId, monthlyClosures, spendingDebts],
    );
    const totalIncome = monthResult.incomeCents / 100;
    const totalSpend = monthResult.spendingCents / 100;
    const netResult = monthResult.netCents / 100;
    const carryIn = monthResult.carryInCents / 100;
    const leftToCarry = monthResult.leftToCarryCents / 100;
    const hasCarryIn = monthResult.carryInCents !== 0;

    const displayTotalIncome = isClosed && existingClosure ? existingClosure.totalIncome : totalIncome;
    const displayTotalSpend = isClosed && existingClosure ? existingClosure.totalSpend : totalSpend;
    const displayTotalLimit = isClosed && existingClosure ? existingClosure.totalLimit : totalLimit;
    const variance = isClosed && existingClosure ? existingClosure.surplus : leftToCarry;
    const budgetDiffCents = Math.round(displayTotalSpend * 100) - Math.round(displayTotalLimit * 100);
    const budgetLimitSummary = budgetDiffCents > 0
        ? `Budget limits ${formatCurrency(displayTotalLimit)}, over by ${formatCurrency(budgetDiffCents / 100)}`
        : `Budget limits ${formatCurrency(displayTotalLimit)}, under by ${formatCurrency(Math.abs(budgetDiffCents) / 100)}`;
    const pendingBills = useMemo(() => cashAvailability({ accounts: [], debts: [], goals: [], bnplPlans: [], subscriptions, transactions, today: month }).unpaidBills,
        [subscriptions, transactions, month]);

    const effectiveVariance = adjustedVariance !== null ? adjustedVariance : variance;
    const isAdjusted = Math.round(effectiveVariance * 100) !== Math.round(variance * 100);
    const projectedVariance = effectiveVariance - pendingBills;

    const leftToCarryRef = React.useRef(leftToCarry);
    leftToCarryRef.current = leftToCarry;

    // Load the saved closure when its content changes. Every save of any month rebuilds all closure
    // objects, and loading again on that would wipe an amount the person is typing.
    const savedClosure = existingClosure ? JSON.stringify(existingClosure) : '';
    React.useEffect(() => {
        if (!savedClosure) return;
        const saved: MonthlyClosure = JSON.parse(savedClosure);

        if (isClosed) {
            if (saved.selectedAction) chooseVarianceAction(saved.selectedAction);
            setTargetSinkingFundId(saved.targetGoalId || null);
            setAdjustmentInput(saved.adjustedSurplus ?? null);
            setStep('summary');
            return;
        }

        const reconciled = reconcileDraftClosure(saved, leftToCarryRef.current);
        if (reconciled.action !== undefined) {
            chooseVarianceAction(reconciled.action);
        }
        setTargetSinkingFundId(reconciled.targetGoalId);
        setAdjustmentInput(reconciled.adjustedSurplus);
        if (reconciled.adjustmentCleared) {
            toast('Your saved adjustment was cleared because this month\'s result now uses income less spending.', { id: 'adjustment-cleared', duration: 10000 });
        }
    }, [savedClosure, isClosed, chooseVarianceAction]);

    // Clear any selected action that does not fit the sign of the current result
    React.useEffect(() => {
        if (!isClosed && selectedVarianceAction && !actionFitsResult(selectedVarianceAction, effectiveVariance)) {
            chooseVarianceAction(null);
            setTargetSinkingFundId(null);
        }
    }, [isClosed, selectedVarianceAction, effectiveVariance, chooseVarianceAction]);

    // --- HANDLERS ---
    const handleUpdateCategory = async (txId: string, newCategory: string) => {
        if (newCategory === 'NEW_BUDGET') {
            setCreatingBudgetFor(txId);
            setNewBudget({ category: '', limit: 0, type: 'want' });
        } else {
            // Check if this is an AI suggestion that needs a budget
            const suggestion = categorySuggestions.find(s => s.transactionId === txId && s.suggestedCategory === newCategory);
            const budgetExists = budgets.some(b => b.category === newCategory);

            if (suggestion && !budgetExists && newCategory !== 'Uncategorized' && newCategory !== 'Other') {
                // Auto-trigger creation flow pre-filled
                setCreatingBudgetFor(txId);
                setNewBudget({
                    category: newCategory,
                    limit: 0,
                    type: suggestion.suggestedType || 'want'
                });
                toast('AI suggests creating a new budget for this category', { icon: '✨' });
            } else {
                await updateTransaction(txId, { category: newCategory });
            }
        }
    };

    const handleCreateBudget = async (txId: string) => {
        if (!newBudget.category.trim() || newBudget.limit <= 0) {
            toast.error('Please enter a name and limit');
            return;
        }

        const problem = budgetCreateProblem(closingBudgets, budgets, newBudget.category, closureId);
        if (problem) {
            toast.error(problem.sentence);
            return;
        }

        const created = await addBudget({
            id: budgetDocId(newBudget.category, closureId),
            month: closureId,
            category: newBudget.category,
            limit: newBudget.limit,
            spent: 0,
            type: newBudget.type,
        });
        // Re-categorising first would point the transaction at a category with
        // no budget behind it. Leave the form open and filled in so the user can
        // retry — addBudget has already said why it failed.
        if (!created) return;

        await updateTransaction(txId, { category: newBudget.category });
        toast.success(`Created budget: ${newBudget.category}`);
        setCreatingBudgetFor(null);
    };

    const handleRolloverInvoice = async (sourceId: string, invoiceId: string) => {
        // Move to 1st of next month
        const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1);
        const nextMonthStr = formatLocalDateString(nextMonth);

        if (!await updateInvoice(sourceId, invoiceId, { dueDate: nextMonthStr })) return;
        toast.success(`Moved invoice to ${nextMonthStr}`);
    };

    const handleSaveDraft = async () => {
        if (hasInvalidAdjustment) {
            toast.error(INVALID_ADJUSTMENT_MESSAGE);
            return;
        }
        if (isSaving) return;
        setIsSaving(true);
        const closureId = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
        const closureData: MonthlyClosure = {
            id: closureId,
            isClosed: false,
            status: 'draft',
            dateClosed: new Date().toISOString(),
            totalIncome,
            carryIn,
            totalSpend,
            totalLimit,
            surplus: effectiveVariance,
            surplusBasis: 'cashflow',
            adjustedSurplus: adjustedVariance !== null ? adjustedVariance : undefined,
            selectedAction: selectedVarianceAction ?? undefined,
            targetGoalId: targetFundId || undefined,
            notes: 'Draft saved via Wizard'
        };

        try {
            if (!await saveMonthDraft(closureData)) return;
            toast.success('Draft saved! You can resume this later.');
        } catch (error) {
            console.error(error);
            toast.error('Failed to save draft');
        } finally { setIsSaving(false); }
    };

    const openBudgetPrep = async (retainChoices: boolean) => {
        setIsLoadingInsights(true);
        setStep('budget-prep');
        setEditingBudgetKey(null);
        setShowCustomError(false);
        try {
            const relevantTransactions = transactions.filter(row => monthKeyOf(row.date) === closureId);

            // Preview keeps exact-name legacy eligibility, independent of the save selection.
            const currentBudgets = budgets.filter(b => {
                if (b.month === closureId) return true;
                if (!b.month) {
                    const hasSpecificVersion = budgets.some(sb => sb.category === b.category && sb.month === closureId);
                    return !hasSpecificVersion;
                }
                return false;
            });

            const insights = await analyzeBudgetHealth(currentBudgets, relevantTransactions, undefined, incomeSources);
            const copyRows = new Map(closingBudgets.map((budget: Budget) =>
                [normaliseCategory(budget.category), budgetPrepRowKey(budget)] as const,
            ));
            const cards = currentBudgets.map((budget, index) => {
                const insight = insights[index];
                const rowKey = budgetPrepRowKey(budget);
                const copyRowKey = copyRows.get(normaliseCategory(budget.category));
                const duplicatePreview = copyRowKey !== undefined && copyRowKey !== rowKey;
                const offersUpdate = Math.round(insight.suggestedLimit * 100) !== Math.round(budget.limit * 100);
                return { ...insight, budget, rowKey, offersUpdate, duplicatePreview };
            });
            const rowKeys = new Set(cards.map(card => card.rowKey));
            setBudgetInsights(cards);
            setBudgetActionMap(previous => Object.fromEntries(cards.map(card => {
                const action = retainChoices ? previous[card.rowKey] : undefined;
                return [card.rowKey, action === 'custom' || (action === 'update' && card.offersUpdate) ? action : 'keep'] as const;
            })));
            setCustomTexts(previous => Object.fromEntries(Object.entries(previous).filter(([rowKey]) => rowKeys.has(rowKey))));
        } catch (error) {
            console.error("AI Analysis failed", error);
            toast.error("Failed to generate budget insights");
        } finally {
            setIsLoadingInsights(false);
        }
    };

    const customAmounts = Object.fromEntries(
        Object.entries(customTexts).map(([rowKey, text]) => [rowKey, parseMoneyInput(text, false)] as const),
    );
    const isInvalidCustom = (rowKey: string) =>
        Boolean(customTexts[rowKey]?.trim()) && customAmounts[rowKey] === null;

    const finishCustom = (rowKey: string) => {
        const invalid = isInvalidCustom(rowKey);
        setShowCustomError(invalid);
        if (invalid) return;
        setBudgetActionMap(prev => ({ ...prev, [rowKey]: customAmounts[rowKey] == null ? 'keep' : 'custom' }));
        setEditingBudgetKey(null);
    };

    const handlePrepareBudgets = async () => {
        if (isSaving || isLoadingInsights) return;
        const invalidCard = budgetInsights.find(card =>
            !card.duplicatePreview && budgetActionMap[card.rowKey] === 'custom' && isInvalidCustom(card.rowKey),
        );
        if (invalidCard) {
            setEditingBudgetKey(invalidCard.rowKey);
            setShowCustomError(true);
            return;
        }
        const nextMonth = formatLocalDateString(new Date(month.getFullYear(), month.getMonth() + 1, 1)).slice(0, 7);
        const missingBudgets: Budget[] = closingBudgets.filter(budget =>
            !budgets.some(existing => existing.month === nextMonth && existing.category === budget.category),
        );
        const cardsByRow = new Map(budgetInsights.map(card => [card.rowKey, card]));
        const hasStaleSelection = missingBudgets.some(budget => {
            const card = cardsByRow.get(budgetPrepRowKey(budget));
            return !card || card.duplicatePreview || card.budget.category !== budget.category ||
                card.budget.limit !== budget.limit || card.budget.type !== budget.type;
        });
        if (hasStaleSelection) {
            await openBudgetPrep(true);
            toast('Closing budgets changed. Review the updated amounts before copying.');
            return;
        }
        const planned = missingBudgets.map(budget => {
            const rowKey = budgetPrepRowKey(budget);
            const insight = cardsByRow.get(rowKey);
            const action = budgetActionMap[rowKey];
            const limit = action === 'custom' ? customAmounts[rowKey] ?? budget.limit
                : action === 'update' && insight?.offersUpdate ? insight.suggestedLimit : budget.limit;
            return { ...budget, id: budgetDocId(budget.category, nextMonth), month: nextMonth, limit, spent: 0 };
        });
        setIsSaving(true);
        try {
            if (planned.length && !await prepareMonthlyBudgets(nextMonth, planned)) return;
            setStep('summary');
        } finally { setIsSaving(false); }
    };

    const handleCloseMonth = async () => {
        if (isSaving) return;
        if (hasInvalidAdjustment) {
            setCloseProblem(INVALID_ADJUSTMENT_MESSAGE);
            return;
        }
        const dateProblem = isClosed ? '' : monthCloseProblem(closureId, getCurrentMonthId());
        if (dateProblem) {
            setCloseProblem(dateProblem);
            return;
        }
        if (isClosed && (adjustedVariance ?? undefined) !== existingClosure?.adjustedSurplus) {
            setCloseProblem('This month is closed. Reopen it before you change the amount.');
            return;
        }
        const carry = isClosed && existingClosure
            ? existingClosure.surplus
            : carryFor({ variance, adjusted: adjustedVariance, action: selectedVarianceAction, missingMoney: isPhantomSurplus });
        const problem = closeChoiceProblem({ action: selectedVarianceAction, targetGoalId: targetFundId, carry });
        setCloseProblem(problem);
        if (problem || !selectedVarianceAction) return;
        const closure: MonthlyClosure = {
            id: closureId, isClosed: true, status: 'finalized', dateClosed: new Date().toISOString(),
            totalIncome: displayTotalIncome,
            carryIn: isClosed ? existingClosure?.carryIn : carryIn,
            totalSpend: displayTotalSpend, totalLimit: displayTotalLimit, surplus: carry,
            surplusBasis: isClosed && existingClosure ? existingClosure.surplusBasis : 'cashflow',
            adjustedSurplus: adjustedVariance ?? undefined, selectedAction: selectedVarianceAction,
            targetGoalId: selectedVarianceAction === 'sinking_fund' ? targetFundId || undefined : undefined,
            notes: 'Closed via Wizard; carry is a budget allowance and goal funding earmarks existing cash.'
        };
        const intent = JSON.stringify([closureId, closure.surplus, selectedVarianceAction, targetFundId, displayTotalSpend, displayTotalLimit, displayTotalIncome]);
        if (closeCommand.current.intent !== intent) closeCommand.current = { intent, id: crypto.randomUUID() };
        setIsSaving(true);
        try {
            if (!(await finalizeMonth(closure, closeCommand.current.id)).ok) return;
            toast.success(`${monthName} closed`);
            onClose();
            void navigate(`/budget?month=${formatLocalDateString(new Date(month.getFullYear(), month.getMonth() + 1, 1)).slice(0, 7)}`);
        } finally { setIsSaving(false); }
    };

    const handleReopenMonth = async () => {
        if (!existingClosure || isSaving) return;
        setIsSaving(true);
        try {
            if (!(await reopenMonth(closureId)).ok) return;
            toast.success('Month reopened. Existing allocations are retained until your next close.');
            onClose();
        } finally { setIsSaving(false); }
    };

    // --- CREDIT CARD HANDLERS ---
    const handleUpdateDueDate = async (cardId: string, newDay: number) => {
        const card = creditCards.find(c => c.id === cardId);
        if (!card) return;

        if (newDay < 1 || newDay > 31) {
            toast.error('Invalid day (1-31)');
            return;
        }

        try {
            if (!await updateDebt(card.id, { dueDate: newDay })) return;
            toast.success('Due date updated');
            setEditingDueDateCardId(null);
        } catch (e) {
            console.error(e);
            toast.error('Failed to update due date');
        }
    };

    const handleAdjustCardBalance = async (cardId: string, newBalance: number) => {
        if (isSaving || !Number.isFinite(newBalance)) return;
        const intent = JSON.stringify([cardId, newBalance, correctionBaseline.current]);
        if (correctionCommand.current.intent !== intent) correctionCommand.current = { intent, id: crypto.randomUUID() };
        setIsSaving(true);
        try {
            if (!await correctDebtBalance(cardId, newBalance, correctionBaseline.current, correctionCommand.current.id)) return;
            toast.success('Balance updated to match reality');
            setIsEditingCard(null);
            setConfirmedCards(current => current.includes(cardId) ? current : [...current, cardId]);
        } finally { setIsSaving(false); }
    };

    const handleRecordPayment = async (cardId: string) => {
        const card = creditCards.find(row => row.id === cardId);
        const amount = customPaymentAmounts[cardId] ?? Math.max(0, card?.balance || 0);
        if (!card || isSaving || !paymentSourceId || !Number.isFinite(amount) || amount <= 0) {
            toast.error('Select a payment account and enter a positive amount.'); return;
        }
        const intent = JSON.stringify([cardId, amount, paymentSourceId]);
        if (paymentCommand.current.intent !== intent) paymentCommand.current = { intent, id: crypto.randomUUID() };
        setIsSaving(true);
        try {
            const result = await addTransaction({ date: getTodayLocalDateString(), amount, type: 'expense', category: 'Debt',
                description: `Payment for ${card.name}`, linkedDebtId: cardId, sourceAccountId: paymentSourceId }, paymentCommand.current.id);
            if (!result.ok) return;
            paymentCommand.current = { intent: '', id: '' };
            toast.success(`Payment of ${formatCurrency(amount)} recorded`);
            setIsPayingCard(null);
        } finally { setIsSaving(false); }
    };

    // --- RENDER ---
    return (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
            <fieldset disabled={isSaving} className="bg-[var(--color-background-surface)] w-full max-w-2xl rounded-2xl shadow-2xl border border-[var(--color-surface-border)] flex flex-col max-h-[90vh]">

                {/* Header */}
                <div className="p-6 border-b border-[var(--color-surface-border)] flex justify-between items-center bg-[var(--color-background-surface)] rounded-t-2xl">
                    <div>
                        <h2 className="text-xl font-bold text-[var(--color-text-main)]">
                            {isClosed ? `Reviewing ${monthName} (Closed)` : existingClosure?.status === 'draft' ? `Preparing ${monthName}` : `Closing ${monthName}`}
                        </h2>
                        {!isClosed && (
                            <p className="text-sm text-[var(--color-text-muted)]">Step {step === 'reconciliation' ? 1 : step === 'income-audit' ? 2 : step === 'financial-health' ? 3 : 4} of 4</p>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        {!isClosed && (
                            <button
                                onClick={handleSaveDraft}
                                className="text-primary font-bold text-sm px-4 py-2 hover:bg-primary/5 rounded-xl transition-colors"
                            >
                                Save Draft
                            </button>
                        )}
                        <button onClick={() => { if (!isSaving) onClose(); }} className="text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]">
                            <span className="material-symbols-outlined">close</span>
                        </button>
                    </div>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-6">

                    {step === 'reconciliation' && (
                        <div className="space-y-4">
                            <div className="flex items-center gap-3 p-4 bg-amber-500/10 text-amber-500 rounded-xl border border-amber-500/20">
                                <span className="material-symbols-outlined">warning</span>
                                <div className="text-sm">
                                    <strong>{problemTransactions.length} Transactions Need Review</strong>
                                    <p>Assign categories to ensure your reports are accurate.</p>
                                </div>
                            </div>

                            {/* AI Auto-Categorize Button */}
                            {problemTransactions.length > 0 && categorySuggestions.length === 0 && (
                                <div className="flex justify-end">
                                    <button
                                        onClick={async () => {
                                            setIsCategorizing(true);
                                            try {
                                                const suggestions = await suggestCategories(problemTransactions);
                                                setCategorySuggestions(suggestions);
                                                if (suggestions.length === 0) toast('No AI suggestions found.', { icon: '🤖' });
                                                else toast.success(`AI found ${suggestions.length} suggestions!`);
                                            } catch (e) {
                                                console.error(e);
                                                toast.error('AI Categorization failed');
                                            } finally {
                                                setIsCategorizing(false);
                                            }
                                        }}
                                        disabled={isCategorizing}
                                        className="px-3 py-1.5 bg-purple-500/10 text-purple-500 hover:bg-purple-500/20 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors disabled:opacity-50"
                                    >
                                        <span className="material-symbols-outlined text-[16px]">{isCategorizing ? 'sync' : 'auto_awesome'}</span>
                                        {isCategorizing ? 'Asking AI...' : 'Auto-Categorize'}
                                    </button>
                                </div>
                            )}

                            <div className="space-y-2">
                                {problemTransactions.length === 0 ? (
                                    <div className="text-center py-10 text-[var(--color-text-muted)]">
                                        <span className="material-symbols-outlined text-4xl mb-2 text-emerald-500">check_circle</span>
                                        <p>All transactions are categorized!</p>
                                    </div>
                                ) : (
                                    problemTransactions.map(t => (
                                        <div key={t.id} className="flex items-center justify-between p-3 bg-[var(--color-background-main)] rounded-lg border border-[var(--color-surface-border)]">
                                            <div>
                                                <div className="font-medium text-[var(--color-text-main)]">{t.description}</div>
                                                <div className="text-xs text-[var(--color-text-muted)]">{t.date} • {formatCurrency(t.amount)}</div>
                                            </div>

                                            {creatingBudgetFor === t.id ? (
                                                <div className="flex items-center gap-2 animate-fadeIn">
                                                    <input
                                                        type="text"
                                                        placeholder="Category Name"
                                                        className="w-32 px-2 py-1 text-xs bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-md focus:border-primary focus:outline-none"
                                                        value={newBudget.category}
                                                        onChange={e => setNewBudget({ ...newBudget, category: e.target.value })}
                                                        autoFocus
                                                    />
                                                    <select
                                                        className="w-24 px-2 py-1 text-xs bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-md focus:border-primary focus:outline-none"
                                                        value={newBudget.type}
                                                        onChange={e => setNewBudget({ ...newBudget, type: e.target.value as any })}
                                                    >
                                                        <option value="need">Need</option>
                                                        <option value="want">Want</option>
                                                        <option value="savings">Savings</option>
                                                    </select>
                                                    <input
                                                        type="number"
                                                        placeholder="Limit ($)"
                                                        className="w-20 px-2 py-1 text-xs bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-md focus:border-primary focus:outline-none"
                                                        value={newBudget.limit || ''}
                                                        onChange={e => setNewBudget({ ...newBudget, limit: Number(e.target.value) })}
                                                    />
                                                    <button
                                                        onClick={() => handleCreateBudget(t.id)}
                                                        className="size-6 flex items-center justify-center bg-emerald-500 text-white rounded-full hover:bg-emerald-600"
                                                    >
                                                        <span className="material-symbols-outlined text-[14px]">check</span>
                                                    </button>
                                                    <button
                                                        onClick={() => setCreatingBudgetFor(null)}
                                                        className="size-6 flex items-center justify-center text-[var(--color-text-muted)] hover:text-rose-500"
                                                    >
                                                        <span className="material-symbols-outlined text-[14px]">close</span>
                                                    </button>
                                                </div>
                                            ) : (
                                                <select
                                                    className={`bg-[var(--color-background-surface)] border text-xs rounded-md px-2 py-1 ${categorySuggestions.find(s => s.transactionId === t.id)
                                                        ? 'border-purple-500 ring-1 ring-purple-500/50 text-purple-500 font-bold'
                                                        : 'border-[var(--color-surface-border)]'
                                                        }`}
                                                    value={t.category}
                                                    onChange={(e) => handleUpdateCategory(t.id, e.target.value)}
                                                >
                                                    <option value="Uncategorized">Uncategorized</option>

                                                    {/* Show AI Suggestion if available */}
                                                    {categorySuggestions.find(s => s.transactionId === t.id) && (
                                                        <option value={categorySuggestions.find(s => s.transactionId === t.id)?.suggestedCategory}>
                                                            ✨ {categorySuggestions.find(s => s.transactionId === t.id)?.suggestedCategory} (AI)
                                                        </option>
                                                    )}

                                                    <option value="Other">Other</option>
                                                    <option disabled>──────────</option>
                                                    <option value="NEW_BUDGET" className="text-primary font-bold">+ Create New Budget</option>
                                                    <option disabled>──────────</option>
                                                    {budgets.map(b => (
                                                        <option key={b.id} value={b.category}>{b.category}</option>
                                                    ))}
                                                </select>
                                            )}
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    )}

                    {step === 'income-audit' && (
                        <div className="space-y-4">
                            <div className="flex items-center gap-3 p-4 bg-blue-500/10 text-blue-500 rounded-xl border border-blue-500/20">
                                <span className="material-symbols-outlined">payments</span>
                                <div className="text-sm">
                                    <strong>Income Audit</strong>
                                    <p>Review unpaid invoices expected in {monthName}.</p>
                                </div>
                            </div>

                            {overdueInvoices.length === 0 ? (
                                <div className="text-center py-10 text-[var(--color-text-muted)]">
                                    <span className="material-symbols-outlined text-4xl mb-2 text-emerald-500">check_circle</span>
                                    <p>No overdue invoices!</p>
                                </div>
                            ) : (
                                overdueInvoices.map((item) => (
                                    <div key={item.invoice.id} className="flex flex-col p-4 bg-[var(--color-background-main)] rounded-lg border border-[var(--color-surface-border)] gap-3">
                                        <div className="flex justify-between items-start">
                                            <div>
                                                <div className="font-bold text-[var(--color-text-main)]">{item.invoice.description}</div>
                                                <div className="text-xs text-[var(--color-text-muted)]">{item.sourceName} • Due {item.invoice.dueDate}</div>
                                            </div>
                                            <div className="font-bold text-emerald-500">{formatCurrency(item.invoice.amount)}</div>
                                        </div>
                                        <div className="flex gap-2 justify-end">
                                            <button
                                                onClick={() => handleRolloverInvoice(item.sourceId, item.invoice.id)}
                                                className="px-3 py-1.5 text-xs bg-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)] rounded-md transition-colors"
                                            >
                                                Move to Next Month
                                            </button>
                                            <button
                                                onClick={() => payInvoice(item.sourceId, item.invoice.id, getTodayLocalDateString())}
                                                className="px-3 py-1.5 text-xs bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20 rounded-md transition-colors"
                                            >
                                                Mark Paid
                                            </button>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    )}

                    {step === 'credit-card-review' && (
                        <div className="space-y-4">
                            <div className="flex items-center gap-3 p-4 bg-purple-500/10 text-purple-500 rounded-xl border border-purple-500/20">
                                <span className="material-symbols-outlined">credit_card</span>
                                <div className="text-sm">
                                    <strong>Credit Card Reconciliation</strong>
                                    <p>Ensure these balances match your bank statement. Adjust if needed.</p>
                                </div>
                            </div>

                            {creditCards.length === 0 ? (
                                <div className="text-center py-10 text-[var(--color-text-muted)]">
                                    <p>No credit cards found.</p>
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {creditCards.map(card => (
                                        <div key={card.id} className={`p-4 rounded-xl border transition-all ${confirmedCards.includes(card.id) ? 'bg-emerald-500/5 border-emerald-500/30' : 'bg-[var(--color-background-main)] border-[var(--color-surface-border)]'}`}>
                                            <div className="flex justify-between items-start mb-2">
                                                <div>
                                                    <div className="font-bold text-[var(--color-text-main)] flex items-center gap-2">
                                                        {card.name}
                                                        {confirmedCards.includes(card.id) && <span className="material-symbols-outlined text-emerald-500 text-sm">check_circle</span>}
                                                    </div>
                                                    <div className="text-xs text-[var(--color-text-muted)]">
                                                        {card.type?.toUpperCase().replace('_', ' ')}
                                                    </div>
                                                </div>
                                                <div className="text-right">
                                                    {isEditingCard === card.id ? (
                                                        <div className="flex items-center gap-2 justify-end">
                                                            <input
                                                                type="number"
                                                                autoFocus
                                                                className="w-24 px-2 py-1 text-right text-sm font-bold bg-[var(--color-background-surface)] border border-primary rounded outline-none"
                                                                value={cardAdjustments[card.id] ?? card.balance}
                                                                onChange={(e) => setCardAdjustments({ ...cardAdjustments, [card.id]: parseFloat(e.target.value) })}
                                                            />
                                                            <button
                                                                onClick={() => handleAdjustCardBalance(card.id, cardAdjustments[card.id] ?? card.balance)}
                                                                className="size-6 bg-emerald-500 text-white rounded-full flex items-center justify-center hover:bg-emerald-600"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">check</span>
                                                            </button>
                                                            <button
                                                                aria-label="Cancel balance correction"
                                                                onClick={() => setIsEditingCard(null)}
                                                                className="size-6 bg-rose-500/10 text-rose-500 rounded-full flex items-center justify-center hover:bg-rose-500 hover:text-white"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">close</span>
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <>
                                                            <div className="font-bold text-[var(--color-text-main)]">{formatCurrency(Math.abs(card.balance))}{card.balance < 0 ? ' credit' : ''}</div>
                                                            <div className="text-[10px] text-[var(--color-text-muted)]">App Balance</div>
                                                        </>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Action Bar */}
                                            <div className="flex items-center justify-between pt-2 border-t border-[var(--color-surface-border)]/50 mt-2 gap-2">

                                                {/* Payment UI */}
                                                {isPayingCard === card.id ? (
                                                    <div className="flex items-center gap-2 flex-1 animate-fadeIn bg-[var(--color-background-surface)] p-2 rounded-lg border border-blue-500/30">
                                                        <div className="flex flex-col gap-2 w-full">
                                                            <div className="flex gap-2">
                                                                <select
                                                                    className="flex-1 text-xs px-2 py-1.5 rounded-lg bg-[var(--color-background-main)] border border-[var(--color-surface-border)] outline-none focus:border-blue-500"
                                                                    value={paymentSourceId}
                                                                    onChange={(e) => setPaymentSourceId(e.target.value)}
                                                                >
                                                                    <option value="">Pay from...</option>
                                                                    {allAccounts.filter(a => a.type !== 'credit_card').map(acc => (
                                                                        <option key={acc.id} value={acc.id}>{acc.name} ({formatCurrency(acc.balance)})</option>
                                                                    ))}
                                                                </select>
                                                                <button
                                                                    onClick={() => setIsPayingCard(null)}
                                                                    className="size-7 flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] rounded-lg"
                                                                >
                                                                    <span className="material-symbols-outlined text-[16px]">close</span>
                                                                </button>
                                                            </div>

                                                            <div className="flex gap-2 items-center">
                                                                <div className="flex-1 relative">
                                                                    <span className="absolute left-2 top-1.5 text-xs text-[var(--color-text-muted)]">$</span>
                                                                    <input
                                                                        type="number"
                                                                        className="w-full pl-5 pr-2 py-1.5 text-xs font-bold rounded-lg border border-[var(--color-surface-border)] bg-[var(--color-background-main)] outline-none focus:border-blue-500"
                                                                        value={customPaymentAmounts[card.id] ?? Math.max(0, card.balance)}
                                                                        onChange={(e) => setCustomPaymentAmounts({ ...customPaymentAmounts, [card.id]: parseFloat(e.target.value) })}
                                                                    />
                                                                </div>
                                                                <button
                                                                    onClick={() => handleRecordPayment(card.id)}
                                                                    className="px-4 py-1.5 bg-blue-500 text-white text-xs font-bold rounded-lg hover:bg-blue-600 shadow-sm shadow-blue-500/20"
                                                                >
                                                                    Pay
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div className="flex flex-col w-full gap-2">
                                                        {/* Due Date Row */}
                                                        <div className="flex justify-between items-center text-xs text-[var(--color-text-muted)] px-1">
                                                            {editingDueDateCardId === card.id ? (
                                                                <div className="flex items-center gap-1">
                                                                    <span className="text-[10px] font-bold">Due:</span>
                                                                    <input
                                                                        type="date"
                                                                        autoFocus
                                                                        className="w-28 px-1 py-0.5 bg-[var(--color-background-surface)] border border-primary rounded text-xs font-bold text-[var(--color-text-main)]"
                                                                        value={tempDueDate}
                                                                        onChange={(e) => setTempDueDate(e.target.value)}
                                                                        onBlur={() => {
                                                                            // Extract day (e.g. 2026-02-15 -> 15)
                                                                            if (tempDueDate) {
                                                                                const day = parseInt(tempDueDate.split('-')[2]);
                                                                                void handleUpdateDueDate(card.id, day);
                                                                            } else {
                                                                                setEditingDueDateCardId(null);
                                                                            }
                                                                        }}
                                                                        onKeyDown={(e) => {
                                                                            if (e.key === 'Enter' && tempDueDate) {
                                                                                const day = parseInt(tempDueDate.split('-')[2]);
                                                                                void handleUpdateDueDate(card.id, day);
                                                                            }
                                                                        }}
                                                                    />
                                                                </div>
                                                            ) : (
                                                                <button
                                                                    onClick={() => {
                                                                        setEditingDueDateCardId(card.id);
                                                                        // Initialize with current month or next, day = card.dueDate or 1
                                                                        const y = month.getFullYear();
                                                                        const m = String(month.getMonth() + 1).padStart(2, '0');
                                                                        const d = String(card.dueDate || 1).padStart(2, '0');
                                                                        setTempDueDate(`${y}-${m}-${d}`);
                                                                    }}
                                                                    className="flex items-center gap-1 hover:text-primary transition-colors"
                                                                    title="Edit Due Date"
                                                                >
                                                                    <span className="material-symbols-outlined text-[14px]">event</span>
                                                                    {card.dueDate ? `Due on ${card.dueDate}` : 'Set Due Date'}
                                                                </button>
                                                            )}
                                                        </div>

                                                        <div className="flex gap-2 w-full">
                                                            <button
                                                                onClick={() => {
                                                                    if (confirmedCards.includes(card.id)) {
                                                                        setConfirmedCards(confirmedCards.filter(id => id !== card.id));
                                                                    } else {
                                                                        setConfirmedCards([...confirmedCards, card.id]);
                                                                    }
                                                                }}
                                                                className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 ${confirmedCards.includes(card.id)
                                                                    ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/20'
                                                                    : 'bg-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                                                    }`}
                                                            >
                                                                {confirmedCards.includes(card.id) ? (
                                                                    <>
                                                                        <span className="material-symbols-outlined text-[14px]">check</span>
                                                                        Confirmed
                                                                    </>
                                                                ) : 'Mark Accurate'}
                                                            </button>

                                                            {/* Adjust Balance Button */}
                                                            <button
                                                                onClick={() => {
                                                                    correctionBaseline.current = card.balance;
                                                                    correctionCommand.current = { intent: '', id: '' };
                                                                    setCardAdjustments({ ...cardAdjustments, [card.id]: card.balance });
                                                                    setIsEditingCard(card.id);
                                                                    setIsPayingCard(null);
                                                                }}
                                                                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-500/10 text-amber-500 hover:bg-amber-500/20 transition-colors flex items-center gap-1"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">edit</span>
                                                                Adjust
                                                            </button>

                                                            {/* Pay Off Button - Show always (to allow pre-payments or partials) */}
                                                            <button
                                                                onClick={() => {
                                                                    setIsPayingCard(card.id);
                                                                    // Default to full balance
                                                                    setCustomPaymentAmounts({ ...customPaymentAmounts, [card.id]: Math.max(0, card.balance) });
                                                                }}
                                                                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-500/10 text-blue-500 hover:bg-blue-500/20 transition-colors flex items-center gap-1"
                                                            >
                                                                <span className="material-symbols-outlined text-[14px]">payments</span>
                                                                Pay
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {step === 'financial-health' && (
                        <div className="flex flex-col items-center justify-center py-8 space-y-6">
                            {isClosed && existingClosure ? (
                                <div className="text-center">
                                    <div className="text-sm text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Saved Result</div>
                                    <div className={`text-4xl font-black ${variance >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                        {variance >= 0 ? '+' : ''}{formatCurrency(variance)}
                                    </div>
                                    <div className="text-sm text-[var(--color-text-muted)] mt-2">
                                        Closed Month
                                    </div>
                                </div>
                            ) : hasCarryIn || isAdjusted ? (
                                <div className="text-center w-full max-w-sm">
                                    <div className="space-y-2 text-sm mb-3">
                                        <div className="flex justify-between">
                                            <span className="text-[var(--color-text-muted)]">Income less spending</span>
                                            <span className={`font-bold ${netResult >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                                {netResult >= 0 ? '+' : ''}{formatCurrency(netResult)}
                                            </span>
                                        </div>
                                        {hasCarryIn && (
                                            <div className="flex justify-between">
                                                <span className="text-[var(--color-text-muted)]">Carried in from {previousMonthName}</span>
                                                <span className={`font-bold ${carryIn >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                                    {carryIn >= 0 ? '+' : ''}{formatCurrency(carryIn)}
                                                </span>
                                            </div>
                                        )}
                                        {isAdjusted && (
                                            <div className="flex justify-between">
                                                <span className="text-[var(--color-text-muted)]">Your adjustment</span>
                                                <span className={`font-bold ${effectiveVariance >= leftToCarry ? 'text-emerald-500' : 'text-rose-500'}`}>
                                                    {effectiveVariance >= leftToCarry ? '+' : ''}{formatCurrency(effectiveVariance - leftToCarry)}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                    <div className="border-t border-[var(--color-surface-border)] pt-3">
                                        <div className="text-sm text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Left to carry</div>
                                        <div className={`text-4xl font-black ${effectiveVariance >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                            {effectiveVariance >= 0 ? '+' : ''}{formatCurrency(effectiveVariance)}
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="text-center">
                                    <div className="text-sm text-[var(--color-text-muted)] uppercase tracking-wider mb-2">Income less spending</div>
                                    <div className={`text-4xl font-black ${variance >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                        {variance >= 0 ? '+' : ''}{formatCurrency(variance)}
                                    </div>
                                    <div className="text-sm text-[var(--color-text-muted)] mt-2">
                                        Left to carry
                                    </div>
                                </div>
                            )}

                            {!isClosed && pendingBills > 0 && (
                                <div className="p-3 bg-blue-500/10 rounded-lg border border-blue-500/20 max-w-xs text-center">
                                    <div className="text-xs text-blue-400 font-bold uppercase mb-1">Projected End of Month</div>
                                    <div className="text-lg font-bold text-blue-500">
                                        {projectedVariance >= 0 ? '+' : ''}{formatCurrency(projectedVariance)}
                                    </div>
                                    <div className="text-xs text-[var(--color-text-muted)]">
                                        after {formatCurrency(pendingBills)} in pending bills
                                    </div>
                                </div>
                            )}

                            {!isClosed && monthResult.incomeCents === 0 && monthResult.spendingCents > 0 && (
                                <div role="status" className="w-full p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-amber-600 dark:text-amber-400 text-sm flex items-center gap-2">
                                    <span className="material-symbols-outlined text-[18px]">info</span>
                                    <span>No income was recorded this month. Is any income missing?</span>
                                </div>
                            )}

                            {/* ADJUSTMENT UI */}
                            <div className="flex items-center gap-2">
                                {isEditingVariance ? (
                                    <div className="flex items-center gap-2 bg-[var(--color-background-main)] p-2 rounded-lg border border-[var(--color-surface-border)] animate-in fade-in zoom-in">
                                        <div className="flex flex-col">
                                            <label className="text-[10px] text-[var(--color-text-muted)] font-bold">AMOUNT TO ALLOCATE</label>
                                            <input
                                                type="text"
                                                autoFocus
                                                value={adjustmentInput ?? variance}
                                                onChange={(e) => setAdjustmentInput(e.target.value)}
                                                className="bg-transparent text-sm font-bold w-24 outline-none border-b border-primary/50 text-[var(--color-text-main)]"
                                            />
                                        </div>
                                        <button
                                            onClick={() => {
                                                if (typeof adjustmentInput === 'string' && !adjustmentInput.trim()) setAdjustmentInput(null);
                                                setIsEditingVariance(false);
                                            }}
                                            className="size-6 bg-emerald-500 text-white rounded-full flex items-center justify-center hover:bg-emerald-600"
                                        >
                                            <span className="material-symbols-outlined text-[14px]">check</span>
                                        </button>
                                        <button
                                            onClick={() => {
                                                setAdjustmentInput(null);
                                                setIsEditingVariance(false);
                                            }}
                                            className="size-6 bg-[var(--color-surface-border)] text-[var(--color-text-muted)] rounded-full flex items-center justify-center hover:bg-rose-500 hover:text-white"
                                            title="Reset to Calculated"
                                        >
                                            <span className="material-symbols-outlined text-[14px]">undo</span>
                                        </button>
                                    </div>
                                ) : (
                                    <div className="flex gap-2">
                                        <button
                                            onClick={() => setIsEditingVariance(true)}
                                            className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                                        >
                                            <span className="material-symbols-outlined text-[14px]">edit</span>
                                            {hasAdjustment ? 'Edit Adjustment' : 'Adjust Reality'}
                                        </button>
                                        {!hasAdjustment && variance > 0 && (
                                            <button
                                                onClick={() => setAdjustmentInput('0')}
                                                className="text-xs font-bold text-[var(--color-text-muted)] hover:text-rose-500 flex items-center gap-1 ml-2"
                                            >
                                                <span className="material-symbols-outlined text-[14px]">money_off</span>
                                                I don't have this cash
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="w-full grid grid-cols-2 gap-4">
                                <div className="p-4 bg-[var(--color-background-main)] rounded-xl border border-[var(--color-surface-border)] text-center">
                                    <div className="text-xs text-[var(--color-text-muted)] mb-1">Total Income</div>
                                    <div className="text-lg font-bold">{displayTotalIncome !== undefined ? formatCurrency(displayTotalIncome) : '—'}</div>
                                </div>
                                <div className="p-4 bg-[var(--color-background-main)] rounded-xl border border-[var(--color-surface-border)] text-center">
                                    <div className="text-xs text-[var(--color-text-muted)] mb-1">Total Spend</div>
                                    <div className="text-lg font-bold">{formatCurrency(displayTotalSpend)}</div>
                                </div>
                            </div>
                            <p className="text-xs text-[var(--color-text-muted)] text-center">{budgetLimitSummary}</p>

                            <div className="w-full bg-[var(--color-background-main)] p-4 rounded-xl border border-[var(--color-surface-border)]">
                                <h3 className="font-bold mb-3 text-sm">Action Plan</h3>
                                {effectiveVariance >= 0 ? (
                                    <div className="space-y-3">
                                        <button
                                            onClick={() => chooseVarianceAction('rollover')}
                                            className={`w-full p-4 flex items-center justify-between border rounded-xl transition-all ${selectedVarianceAction === 'rollover'
                                                ? 'bg-emerald-500/10 border-emerald-500 ring-1 ring-emerald-500 shadow-sm'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                }`}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div className={`p-2 rounded-full ${selectedVarianceAction === 'rollover' ? 'bg-emerald-500/20 text-emerald-500' : 'bg-[var(--color-surface-hover)] text-[var(--color-text-muted)]'}`}>
                                                    <span className="material-symbols-outlined">calendar_month</span>
                                                </div>
                                                <div className="text-left">
                                                    <div className="font-bold text-sm text-[var(--color-text-main)]">Rollover Surplus</div>
                                                    <div className="text-xs text-[var(--color-text-muted)]">Carry forward to next month</div>
                                                </div>
                                            </div>
                                            {selectedVarianceAction === 'rollover' && <span className="material-symbols-outlined text-emerald-500">check_circle</span>}
                                        </button>

                                        <button
                                            onClick={() => chooseVarianceAction('sinking_fund')}
                                            className={`w-full p-4 flex items-center justify-between border rounded-xl transition-all ${selectedVarianceAction === 'sinking_fund'
                                                ? 'bg-purple-500/10 border-purple-500 ring-1 ring-purple-500 shadow-sm'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                }`}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div className={`p-2 rounded-full ${selectedVarianceAction === 'sinking_fund' ? 'bg-purple-500/20 text-purple-500' : 'bg-[var(--color-surface-hover)] text-[var(--color-text-muted)]'}`}>
                                                    <span className="material-symbols-outlined">savings</span>
                                                </div>
                                                <div className="text-left">
                                                    <div className="font-bold text-sm text-[var(--color-text-main)]">Save to Sinking Fund</div>
                                                    <div className="text-xs text-[var(--color-text-muted)]">Allocate surplus to a goal</div>
                                                </div>
                                            </div>
                                            {selectedVarianceAction === 'sinking_fund' && <span className="material-symbols-outlined text-purple-500">check_circle</span>}
                                        </button>

                                        {selectedVarianceAction === 'sinking_fund' && (
                                            <div className="ml-14 p-3 bg-[var(--color-background-surface)] rounded-lg border border-[var(--color-surface-border)] animate-in fade-in slide-in-from-top-2">
                                                <label className="block text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Select Goal</label>
                                                <select
                                                    value={targetFundId || ''}
                                                    onChange={(e) => setTargetSinkingFundId(e.target.value)}
                                                    className="w-full p-2 rounded-md border border-[var(--color-surface-border)] bg-[var(--color-background-main)] text-sm outline-none focus:border-purple-500"
                                                >
                                                    <option value="" disabled>Choose a fund...</option>
                                                    {sinkingFunds.map(fund => (
                                                        <option key={fund.id} value={fund.id}>{fund.name} (Current: {formatCurrency(fund.savedAmount)})</option>
                                                    ))}
                                                </select>
                                            </div>
                                        )}

                                        <button
                                            onClick={() => chooseVarianceAction('debt')}
                                            className={`w-full p-4 flex items-center justify-between border rounded-xl transition-all ${selectedVarianceAction === 'debt'
                                                ? 'bg-blue-500/10 border-blue-500 ring-1 ring-blue-500 shadow-sm'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                }`}
                                        >
                                            <div className="flex items-center gap-3">
                                                <div className={`p-2 rounded-full ${selectedVarianceAction === 'debt' ? 'bg-blue-500/20 text-blue-500' : 'bg-[var(--color-surface-hover)] text-[var(--color-text-muted)]'}`}>
                                                    <span className="material-symbols-outlined">payments</span>
                                                </div>
                                                <div className="text-left">
                                                    <div className="font-bold text-sm text-[var(--color-text-main)]">Plan a Debt Payment</div>
                                                    <div className="text-xs text-[var(--color-text-muted)]">Record your intention; make the payment separately</div>
                                                </div>
                                            </div>
                                            {selectedVarianceAction === 'debt' && <span className="material-symbols-outlined text-blue-500">check_circle</span>}
                                        </button>
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        <button
                                            onClick={() => chooseVarianceAction('deduct')}
                                            className={`w-full p-3 flex items-center justify-between border rounded-lg transition-all ${selectedVarianceAction === 'deduct'
                                                ? 'bg-rose-500/20 border-rose-500 ring-1 ring-rose-500 shadow-sm'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                }`}
                                        >
                                            <span className={`font-medium ${selectedVarianceAction === 'deduct' ? 'text-rose-500' : ''}`}>Deduct from Next Month</span>
                                            <span className="text-xs bg-rose-500 text-white px-2 py-0.5 rounded-full">Recommended</span>
                                        </button>
                                        <button
                                            onClick={() => chooseVarianceAction('savings')}
                                            className={`w-full p-3 flex items-center justify-between border rounded-lg transition-all ${selectedVarianceAction === 'savings'
                                                ? 'bg-rose-500/20 border-rose-500 ring-1 ring-rose-500 shadow-sm'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                }`}
                                        >
                                            <span className={`font-medium ${selectedVarianceAction === 'savings' ? 'text-rose-500' : ''}`}>Cover from Savings</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {step === 'budget-prep' && (
                        <div className="flex flex-col h-full overflow-hidden">
                            <div className="p-6 border-b border-[var(--color-surface-border)] bg-[var(--color-background-surface)]">
                                <h3 className="text-lg font-bold flex items-center gap-2">
                                    <span className="material-symbols-outlined text-purple-500">psychology</span>
                                    AI Budget Prep
                                </h3>
                                <p className="text-sm text-[var(--color-text-muted)] mt-1">
                                    Based on your spending in {monthName}, here are recommendations for next month.
                                </p>
                            </div>

                            <div className="flex-1 overflow-y-auto p-4 space-y-4">
                                {isLoadingInsights ? (
                                    <div className="flex flex-col items-center justify-center h-40 gap-4 text-[var(--color-text-muted)] animate-pulse">
                                        <span className="material-symbols-outlined text-4xl">auto_awesome</span>
                                        <p>Analyzing spending patterns...</p>
                                    </div>
                                ) : (
                                    <>
                                        {/* Needs (Auto-Clone Warning) */}
                                        <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded-lg flex gap-3 text-sm">
                                            <span className="material-symbols-outlined text-blue-500">info</span>
                                            <div>
                                                <div className="font-bold text-blue-500">Prepare Next Month’s Budgets</div>
                                                <div className="text-[var(--color-text-muted)]">Eligible budgets are copied once. Existing next-month budgets are preserved.</div>
                                            </div>
                                        </div>

                                        {/* Variable Category Adjustments */}
                                        {budgetInsights.map(insight => {
                                            const { rowKey } = insight;
                                            const action = budgetActionMap[rowKey];
                                            const editing = editingBudgetKey === rowKey;
                                            const customLimit = customAmounts[rowKey];
                                            return <div key={rowKey} className="bg-[var(--color-background-main)] p-4 rounded-xl border border-[var(--color-surface-border)]">
                                                <div className="flex justify-between items-start mb-2">
                                                    <div>
                                                        <div className="font-bold text-[var(--color-text-main)] uppercase text-xs tracking-wider">{insight.categoryId}</div>
                                                        <div className="text-xs text-[var(--color-text-muted)] mt-0.5">{insight.reason}</div>
                                                    </div>
                                                    <div className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${insight.status === 'over_budget' ? 'bg-rose-500/20 text-rose-500' :
                                                        insight.status === 'under_budget' ? 'bg-emerald-500/20 text-emerald-500' :
                                                            'bg-[var(--color-surface-hover)] text-[var(--color-text-muted)]'
                                                        }`}>
                                                        {insight.status.replace('_', ' ')}
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-2 mt-3">
                                                    {/* KEEP BUTTON */}
                                                    <button
                                                        onClick={() => {
                                                            setBudgetActionMap(prev => ({ ...prev, [rowKey]: 'keep' }));
                                                            setEditingBudgetKey(null);
                                                        }}
                                                        className={`flex-1 py-3 px-4 rounded-xl text-sm border transition-all flex items-center justify-center gap-2 ${action === 'keep'
                                                            ? 'bg-[var(--color-surface-hover)] border-[var(--color-text-main)] text-[var(--color-text-main)] font-bold ring-1 ring-[var(--color-text-main)]/50'
                                                            : 'border-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]'
                                                            }`}
                                                    >
                                                        {action === 'keep' && <span className="material-symbols-outlined text-[16px]">check_circle</span>}
                                                        <span>Keep {formatCurrency(insight.budget.limit)}</span>
                                                    </button>

                                                    {/* UPDATE BUTTON (if relevant) */}
                                                    {insight.offersUpdate && (
                                                        <button
                                                            onClick={() => {
                                                                setBudgetActionMap(prev => ({ ...prev, [rowKey]: 'update' }));
                                                                setEditingBudgetKey(null);
                                                            }}
                                                            className={`flex-1 py-3 px-4 rounded-xl text-sm border transition-all flex items-center justify-center gap-2 ${action === 'update'
                                                                ? 'bg-purple-500 text-white border-purple-500 font-bold shadow-md shadow-purple-500/20'
                                                                : 'border-[var(--color-surface-border)] text-purple-500 hover:bg-purple-500/10'
                                                                }`}
                                                        >
                                                            {action === 'update' && <span className="material-symbols-outlined text-[16px]">verified</span>}
                                                            <span>Update to {formatCurrency(insight.suggestedLimit)}</span>
                                                        </button>
                                                    )}

                                                    {/* CUSTOM EDIT BUTTON */}
                                                    <div className={`relative ${editing ? 'min-w-14 flex-[1.5]' : ''} transition-all duration-300`}>
                                                        {editing ? (
                                                            <div className="flex items-center bg-[var(--color-background-surface)] border border-primary rounded-xl px-2 py-2.5 sm:px-3 animate-in fade-in zoom-in-95">
                                                                <span className="text-slate-400 mr-1">$</span>
                                                                <input
                                                                    type="text"
                                                                    inputMode="decimal"
                                                                    autoFocus
                                                                    className="min-w-0 w-full bg-transparent outline-none font-bold text-[var(--color-text-main)]"
                                                                    placeholder="0.00"
                                                                    value={customTexts[rowKey] ?? ''}
                                                                    aria-invalid={showCustomError && isInvalidCustom(rowKey)}
                                                                    onChange={(e) => setCustomTexts(prev => ({ ...prev, [rowKey]: e.target.value }))}
                                                                    onBlur={() => finishCustom(rowKey)}
                                                                    onKeyDown={(e) => {
                                                                        if (e.key === 'Enter') finishCustom(rowKey);
                                                                    }}
                                                                />
                                                            </div>
                                                        ) : (
                                                            <button
                                                                onClick={() => {
                                                                    setEditingBudgetKey(rowKey);
                                                                    setShowCustomError(false);
                                                                    setCustomTexts(prev => ({
                                                                        ...prev,
                                                                        [rowKey]: prev[rowKey] || String(insight.budget.limit),
                                                                    }));
                                                                    setBudgetActionMap(prev => ({ ...prev, [rowKey]: 'custom' }));
                                                                }}
                                                                className={`h-full min-w-[50px] px-3 rounded-xl border transition-all flex items-center justify-center hover:bg-[var(--color-surface-hover)] ${action === 'custom'
                                                                    ? 'border-primary text-primary bg-primary/5 font-bold'
                                                                    : 'border-[var(--color-surface-border)] text-[var(--color-text-muted)]'
                                                                    }`}
                                                                title="Custom Amount"
                                                            >
                                                                {action === 'custom' && customLimit != null ? (
                                                                    <span className="text-sm">{formatCurrency(customLimit)}</span>
                                                                ) : (
                                                                    <span className="material-symbols-outlined text-[18px]">edit</span>
                                                                )}
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                                {editing && showCustomError && isInvalidCustom(rowKey) && (
                                                    <p role="alert" className="mt-2 text-xs text-rose-500">Enter a number of 0 or more.</p>
                                                )}
                                                {insight.duplicatePreview && (
                                                    <p className="mt-2 text-xs text-[var(--color-text-muted)]">Preview only. Another budget in this category supplies next month’s limit.</p>
                                                )}
                                            </div>;
                                        })}
                                    </>
                                )}
                            </div>
                        </div>
                    )}

                    {step === 'summary' && (
                        <div className="text-center space-y-6 py-6">
                            <div className="size-20 bg-primary/10 rounded-full flex items-center justify-center mx-auto">
                                <span className="material-symbols-outlined text-4xl text-primary">lock</span>
                            </div>
                            <div>
                                <h3 className="text-xl font-bold">{isClosed ? 'Closed Month Summary' : 'Ready to Close?'}</h3>
                                {isClosed && existingClosure && (
                                    <div className="my-4 p-4 bg-[var(--color-background-main)] rounded-xl border border-[var(--color-surface-border)] max-w-sm mx-auto space-y-1">
                                        <div className="text-xs uppercase tracking-wider text-[var(--color-text-muted)]">Saved Result</div>
                                        <div className={`text-2xl font-black ${existingClosure.surplus >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                            {existingClosure.surplus >= 0 ? '+' : ''}{formatCurrency(existingClosure.surplus)}
                                        </div>
                                        {existingClosure.effectsVersion === 1 && existingClosure.carryAmount !== undefined && (
                                            <div className="text-xs text-[var(--color-text-muted)]">
                                                Carried to next month: {formatCurrency(existingClosure.carryAmount)}
                                            </div>
                                        )}
                                        {existingClosure.appliedGoal && (
                                            <div className="text-xs text-[var(--color-text-muted)]">
                                                Allocated to goal: {formatCurrency(existingClosure.appliedGoal.amount)}
                                            </div>
                                        )}
                                    </div>
                                )}
                                {!isClosed && effectiveVariance > 0 && selectedVarianceAction !== 'sinking_fund' && (
                                    <div className="my-4 p-4 bg-amber-500/10 border border-amber-500/20 rounded-xl text-left">
                                        <div className="flex items-start gap-3">
                                            <span className="material-symbols-outlined text-amber-500 mt-0.5">verified_user</span>
                                            <div>
                                                <div className="text-sm font-bold text-amber-600 mb-1">Reality Check</div>
                                                <p className="text-xs text-[var(--color-text-muted)] mb-3">
                                                    You have <strong>{formatCurrency(effectiveVariance)}</strong> left ({isAdjusted ? 'the amount you typed' : hasCarryIn ? `income less spending, plus the carry from ${previousMonthName}` : 'income less spending'}). Confirm the amount available to carry; this does not change bank balances.
                                                </p>
                                                <div className="flex gap-2">
                                                    <button
                                                        onClick={() => setIsPhantomSurplus(false)}
                                                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${!isPhantomSurplus
                                                            ? 'bg-emerald-500 text-white border-emerald-500 shadow-sm'
                                                            : 'bg-transparent border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                            }`}
                                                    >
                                                        Yes, I have it
                                                    </button>
                                                    <button
                                                        onClick={() => setIsPhantomSurplus(true)}
                                                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${isPhantomSurplus
                                                            ? 'bg-rose-500 text-white border-rose-500 shadow-sm'
                                                            : 'bg-transparent border-[var(--color-surface-border)] hover:bg-[var(--color-surface-hover)]'
                                                            }`}
                                                    >
                                                        No, it's missing (Ghost Money)
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}
                                <p className="text-[var(--color-text-muted)] max-w-sm mx-auto mt-2">
                                    {selectedVarianceAction ? <>Closing <strong>{monthName}</strong> will lock transaction edits and apply the <strong>{
                                        isPhantomSurplus ? 'Zero Carry (no cash correction recorded)' :
                                            selectedVarianceAction === 'rollover' ? 'Surplus Rollover' :
                                                selectedVarianceAction === 'debt' ? 'Debt Payment Intention (no payment recorded)' :
                                                    selectedVarianceAction === 'sinking_fund' ? 'Sinking Fund Allocation' :
                                                        selectedVarianceAction === 'deduct' ? 'Next Month Deduction' :
                                                            'Reserves Intention (no transfer recorded)'
                                    }</strong> action.</> : 'You have not chosen what to do with this amount. Go back to Financial Health and choose.'}
                                </p>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer Controls */}
                {closeDateProblem && closeDateProblem !== closeProblem && (
                    <p className="px-6 pb-2 text-right text-sm text-[var(--color-text-muted)]">{closeDateProblem}</p>
                )}
                <div className="p-6 border-t border-[var(--color-surface-border)] flex justify-between">
                    <button
                        onClick={() => {
                            if (step === 'income-audit') setStep('reconciliation');
                            if (step === 'credit-card-review') setStep('income-audit');
                            if (step === 'financial-health') setStep('credit-card-review');
                            if (step === 'budget-prep') setStep('financial-health');
                            if (step === 'summary') {
                                setCloseProblem(null);
                                void openBudgetPrep(true);
                            }
                        }}
                        disabled={step === 'reconciliation'}
                        className="px-4 py-2 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] disabled:opacity-50 flex items-center gap-1"
                    >
                        <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                        Back
                    </button>

                    {step !== 'summary' ? (
                        <button
                            onClick={() => {
                                if (step === 'reconciliation') {
                                    if (hasUncategorized) {
                                        toast.error('Please categorize all transactions first');
                                        return;
                                    }
                                    setStep('income-audit');
                                } else if (step === 'income-audit') {
                                    setStep('credit-card-review');
                                } else if (step === 'credit-card-review') {
                                    setStep('financial-health');
                                } else if (step === 'financial-health') {
                                    void openBudgetPrep(false);
                                } else if (step === 'budget-prep') {
                                    void handlePrepareBudgets();
                                    // handlePrepareBudgets sets step to 'summary' on success
                                }
                            }}
                            className="px-6 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg text-sm font-bold shadow-lg shadow-primary/25 transition-all flex items-center gap-2"
                        >
                            {step === 'reconciliation' && 'Next: Income Audit'}
                            {step === 'income-audit' && 'Next: Check Cards'}
                            {step === 'credit-card-review' && 'Next: Financial Health'}
                            {step === 'financial-health' && 'Next: Prepare Budgets'}
                            {step === 'budget-prep' && (isSaving ? 'Saving…' : 'Create & Review')}
                            <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                        </button>
                    ) : (
                        <div className="flex gap-3">
                            {isClosed && (
                                <button
                                    onClick={handleReopenMonth}
                                    className="px-6 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-sm font-bold shadow-lg shadow-amber-500/25 transition-all flex items-center gap-2"
                                >
                                    <span className="material-symbols-outlined text-[18px]">lock_open</span>
                                    Reopen Month
                                </button>
                            )}
                            <button
                                onClick={handleCloseMonth}
                                className="px-8 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg text-sm font-bold shadow-lg shadow-emerald-500/25 transition-all flex items-center gap-2"
                            >
                                <span className="material-symbols-outlined text-[18px]">lock</span>
                                {isSaving ? 'Saving…' : isClosed ? 'Update Closure' : 'Confirm & Close Month'}
                            </button>
                        </div>
                    )}
                </div>
                {step === 'summary' && closeProblem && (
                    <p role="alert" className="px-6 pb-4 text-right text-sm text-rose-500">{closeProblem}</p>
                )}
            </fieldset>
        </div >
    );
};

export default MonthEndWizard;
