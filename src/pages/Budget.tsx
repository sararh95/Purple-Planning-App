import React, { useState, useMemo } from 'react';
import { calculate503020, getEnvelopeStatus, calculateRollover, isLegacyMonthCarry } from '../utils/budgetLogic';
import { computeIncomeWindow } from '../utils/incomeWindow';
import { budgetDebtAllocations } from '../utils/budgetDebtAllocations';
import { dashboardBudgets } from '../utils/dashboardData';
import { getCurrentMonthId, formatCurrency } from '../utils';
import { getTodayLocalDateString, parseLocalDate } from '../utils/dateUtils';
import { BudgetIncomeBasis, useFinance } from '../context/FinanceContext';
import { monthlyCostOf } from '../utils/subscriptionStatus';
import { budgetDocId } from '../utils/budgetId';
import { budgetCreateProblem, budgetDuplicateSentence, budgetImportProblem } from '../utils/budgetDuplicate';
import { normaliseCategory } from '../../functions/src/budgetMatching';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AddBudgetModal from '../components/AddBudgetModal';
import ImportSubscriptionsModal from '../components/ImportSubscriptionsModal';
import BudgetRowItem from '../components/BudgetRowItem';
import { Budget, Subscription } from '../types';
import toast from 'react-hot-toast';
import { Plus, ChevronLeft, ChevronRight, Link as LinkIcon, Edit2 } from 'lucide-react';
import ConfirmModal from '../components/modals/ConfirmModal';
import ImportGlobalBudgetsModal from '../components/ImportGlobalBudgetsModal';

const BudgetScreen: React.FC = () => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const {
        transactions,
        monthlyClosures,
        budgets,
        updateBudget,
        addBudget,
        deleteBudget,
        budgetIncomeByMonth,
        saveBudgetIncome,
        budgetStrategy,
        setBudgetStrategy,
        budgetActive,
        setBudgetActive,
        subscriptions,
        debts,
        bnplPlansIncludingHistory,
        addTransaction,
        refreshBudgetSpend,
        isMonthLocked
    } = useFinance();

    // Trigger Smart Sync on load to ensure "Already Paid" items are caught
    React.useEffect(() => {
        refreshBudgetSpend();
    }, []);


    const [isAddBudgetModalOpen, setIsAddBudgetModalOpen] = useState(false);
    const [isImportSubsModalOpen, setIsImportSubsModalOpen] = useState(false);
    const [isSaving, setIsSaving] = useState(false); // NEW
    const [isClearingAllocations, setIsClearingAllocations] = useState(false);

    const [setupStarted, setSetupStarted] = useState(false);
    const [editingIncome, setEditingIncome] = useState(false);

    // Handle URL-triggered Setup Wizard
    React.useEffect(() => {
        if (searchParams.get('setup') === 'true') {
            setSetupStarted(true);
            setStep(1);

            // Clean URL to prevent loop on refresh
            setSearchParams(params => {
                const newParams = new URLSearchParams(params);
                newParams.delete('setup');
                return newParams;
            }, { replace: true });
        }
    }, [searchParams, setBudgetActive, setSearchParams]);

    // Emergency Dip State
    const [isEmergencyDipModalOpen, setIsEmergencyDipModalOpen] = useState(false);
    const [emergencyAmount, setEmergencyAmount] = useState<string>('');
    // Both dip paths await the write before closing/toasting, which leaves the
    // button live for the whole round-trip — a second click logs a second
    // 'Emergency Dip' income transaction. One flag covers both entry points.
    const [isDipping, setIsDipping] = useState(false);
    const [editingBudget, setEditingBudget] = useState<Budget | undefined>(undefined);
    const [pendingBudgetType, setPendingBudgetType] = useState<'need' | 'want' | 'savings' | 'debt'>('need');

    // AI Suggestion State
    const [showAISuggestion, setShowAISuggestion] = useState(true);

    const handleAddCategory = (type: 'need' | 'want' | 'savings' | 'debt' = 'need') => {
        setPendingBudgetType(type);
        setEditingBudget(undefined);
        setIsAddBudgetModalOpen(true);
    };

    const handleSaveBudget = async (budget: Budget): Promise<boolean> => {
        let saved: boolean;
        if (editingBudget) {
            saved = await updateBudget({ ...editingBudget, ...budget, id: editingBudget.id, month: editingBudget.month });
        } else {
            // Enforce Month Separation: Always create budgets for the selected month by default
            const targetMonth = budget.month || selectedMonth;
            const displayed = targetMonth === selectedMonth ? filteredBudgets
                : dashboardBudgets(budgets, transactions, targetMonth, getCurrentMonthId());
            const problem = budgetCreateProblem(displayed, budgets, budget.category, targetMonth);
            if (problem) {
                toast.error(problem.sentence);
                return false;
            }
            const newId = budgetDocId(budget.category, targetMonth);

            // Use the type from the modal, fallback to pending if somehow missing
            saved = await addBudget({
                ...budget,
                id: newId,
                type: budget.type || pendingBudgetType,
                month: targetMonth
            });
        }
        if (!saved) return false;
        setIsAddBudgetModalOpen(false);
        setEditingBudget(undefined);
        return true;
    };

    const handleAnalyzeSpending = () => {
        void toast.promise(
            new Promise(resolve => setTimeout(resolve, 1500)),
            {
                loading: 'Analyzing spending patterns...',
                success: 'Analysis complete! Recommendations updated.',
                error: 'Analysis failed'
            }
        );
    };

    const handleClearAllAllocations = async () => {
        if (isClearingAllocations) return;
        const monthBudgets = budgets.filter(budget => budget.month === selectedMonth);
        if (monthBudgets.length === 0) {
            toast(`No budget allocations to clear for ${currentMonthLabel}.`);
            return;
        }
        if (isMonthLocked(selectedMonth)) {
            toast.error(`Cannot clear budget allocations for ${currentMonthLabel} because the month is closed.`);
            return;
        }

        const categories = monthBudgets.length === 1 ? 'category' : 'categories';
        if (!window.confirm(`Delete ${monthBudgets.length} budget ${categories} for ${currentMonthLabel}?\n\nThis action cannot be undone.`)) return;

        setIsClearingAllocations(true);
        const results = await Promise.allSettled(monthBudgets.map(({ id }) => id ? deleteBudget(id) : false));
        const deleted = results.filter(result => result.status === 'fulfilled' && result.value).length;
        const refused = results.length - deleted;
        setIsClearingAllocations(false);

        if (refused > 0) {
            toast.error(`${deleted} deleted, ${refused} refused for ${currentMonthLabel}.`);
        } else {
            const allocations = deleted === 1 ? 'allocation' : 'allocations';
            toast.success(`${deleted} budget ${allocations} cleared for ${currentMonthLabel}.`);
        }
    };

    const handleResetToLastMonth = () => {
        toast('Budget history feature coming soon!', { icon: '📊' });
    };

    const handleApplyAISuggestion = () => {
        const groceriesBudget = budgets.find(b =>
            b.category.toLowerCase().includes('groceries') ||
            b.category.toLowerCase().includes('food')
        );

        if (groceriesBudget) {
            updateBudget({ ...groceriesBudget, limit: groceriesBudget.limit + 50 });
            toast.success("Added $50 to your Groceries budget.");
        } else {
            toast.error("Couldn't find a Groceries category. Create one first, then try again.");
        }
        setShowAISuggestion(false);
    };

    const handleDismissAISuggestion = () => {
        setShowAISuggestion(false);
    };

    const handleAutoGenerateCategories = () => {
        const expenseCategories = Array.from(new Set(transactions
            .filter(t => t.type === 'expense')
            .map(t => t.category)
        ));

        const candidates: Budget[] = [];

        expenseCategories.forEach((cat: unknown) => {
            const categoryName = String(cat);
            const name = normaliseCategory(categoryName);
            // Check if exists for SELECTED MONTH
            if (!filteredBudgets.some(b => normaliseCategory(b.category) === name)) {
                candidates.push({
                    id: `scan_${categoryName}`, // Temp ID
                    category: categoryName,
                    limit: 0,
                    spent: 0,
                    type: 'need', // Default, but editable in modal
                    month: undefined // Undefined so modal treats it as "Global/Importable"
                });
            }
        });

        if (candidates.length > 0) {
            setScannedCandidates(candidates);
            setIsImportGlobalModalOpen(true);
            toast.success(`Found ${candidates.length} missing categories. Select which ones to add!`);
        } else {
            toast.success("All transaction categories are already in your budget!");
        }
    };

    const [isAllocating, setIsAllocating] = useState(false);

    const handleAutoAllocate503020 = async () => {
        if (isAllocating) return;
        if (totalIncome <= 0) {
            toast.error("Please enter your income in Step 2 first.");
            return;
        }

        const { needs, wants, savings } = calculate503020(totalIncome);

        const rules: Array<{ cat: string; limit: number; type: 'need' | 'want' | 'savings' }> = [
            { cat: 'Essentials & Housing (50%)', limit: needs, type: 'need' },
            { cat: 'Lifestyle & Fun (30%)', limit: wants, type: 'want' },
            { cat: 'Future You (20%)', limit: savings, type: 'savings' }
        ];
        const ruleIds = new Set(rules.map(r => budgetDocId(r.cat, selectedMonth)));

        // BL-O53 claimed the three envelopes STACK on top of existing categories.
        // Checked in the browser 2026-08-19: they cannot. This button lives in the
        // budget wizard, and the wizard only renders while
        // `filteredBudgets.length === 0` (see the gate further down this file), so
        // the moment any category exists the button is unmounted. Adding one
        // mid-session makes it vanish — verified by doing exactly that.
        //
        // The replace-and-confirm below is therefore DEFENSIVE, not a live fix:
        // `doomed` is empty on every reachable path today, so no dialog appears.
        // It is kept because it costs nothing, and because if that gate is ever
        // relaxed the stacking bug becomes real immediately — and silently
        // destroying hand-made categories would be the wrong way to fix it.
        //
        // The genuine bug in this handler was below: addBudget was fire-and-forget,
        // so the success alert fired whether or not a single write landed.
        const doomed = filteredBudgets.filter(b => !ruleIds.has(b.id || ''));
        if (doomed.length > 0) {
            const names = doomed.slice(0, 6).map(b => `• ${b.category}`).join('\n');
            const more = doomed.length > 6 ? `\n• …and ${doomed.length - 6} more` : '';
            if (!window.confirm(
                `Apply 50/30/20 to this month?\n\nThis REPLACES your current categories. ` +
                `${doomed.length} will be removed:\n${names}${more}\n\nYour three new envelopes will be:\n` +
                `• Essentials & Housing — $${needs}\n• Lifestyle & Fun — $${wants}\n• Future You — $${savings}`
            )) {
                return;
            }
        }

        setIsAllocating(true);
        try {
            for (const b of doomed) {
                await deleteBudget(b.id || b.category);
            }

            // Report what actually stored. addBudget used to be fire-and-forget,
            // so this alert fired whether or not a single write landed.
            const results = await Promise.all(rules.map(r => addBudget({
                id: budgetDocId(r.cat, selectedMonth),
                category: r.cat,
                limit: r.limit,
                spent: 0,
                type: r.type,
                month: selectedMonth
            })));

            const failed = results.filter(ok => !ok).length;
            if (failed > 0) {
                toast.error(`Only ${results.length - failed} of ${results.length} envelopes saved. Please check your budget and try again.`);
            } else {
                toast.success(`Applied 50/30/20: $${needs} Needs, $${wants} Wants, $${savings} Savings.`);
            }
        } finally {
            setIsAllocating(false);
        }
    };

    // Wizard State
    const [step, setStep] = useState(1);

    // Income State & Calculations
    const [incomeDrafts, setIncomeDrafts] = useState<Record<string, BudgetIncomeBasis>>({});

    // --- Monthly Budgeting State & Logic (Moved Up) ---
    const [selectedMonth, setSelectedMonth] = useState(() => {
        // Allow URL override (e.g. from Month End Wizard)
        const urlMonth = searchParams.get('month');
        if (urlMonth && /^\d{4}-\d{2}$/.test(urlMonth)) {
            return urlMonth;
        }
        return getCurrentMonthId();
    });

    const incomeBasis = incomeDrafts[selectedMonth] || budgetIncomeByMonth[selectedMonth] || { incomeSource: 'current' as const, manualIncome: null };
    const { manualIncome, incomeSource } = incomeBasis;
    const setManualIncome = (value: number | null) => setIncomeDrafts(prev => ({ ...prev, [selectedMonth]: { ...(prev[selectedMonth] || incomeBasis), manualIncome: value } }));
    const setIncomeSource = (value: BudgetIncomeBasis['incomeSource']) => setIncomeDrafts(prev => ({ ...prev, [selectedMonth]: { ...(prev[selectedMonth] || incomeBasis), incomeSource: value } }));

    // The month being budgeted, as a Date. `selectedMonth` is a YYYY-MM string;
    // computeIncomeWindow anchors its window to this rather than to today (BL-O43).
    const selectedMonthDate = useMemo(() => {
        const [year, month] = selectedMonth.split('-');
        return new Date(parseInt(year), parseInt(month) - 1, 1);
    }, [selectedMonth]);

    const currentMonthLabel = useMemo(() => {
        const [year, month] = selectedMonth.split('-');
        const date = new Date(parseInt(year), parseInt(month) - 1);
        return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    }, [selectedMonth]);

    const handlePrevMonth = () => {
        setStep(1); setSetupStarted(false); setEditingIncome(false);
        const [year, month] = selectedMonth.split('-');
        const date = new Date(parseInt(year), parseInt(month) - 2);
        setSelectedMonth(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`);
    };

    const handleNextMonth = () => {
        setStep(1); setSetupStarted(false); setEditingIncome(false);
        const [year, month] = selectedMonth.split('-');
        const date = new Date(parseInt(year), parseInt(month));
        setSelectedMonth(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`);
    };

    // Computed Data - CURRENT MONTH INCOME (Uses selectedMonth)
    const currentMonthIncome = useMemo(() => {
        const [year, month] = selectedMonth.split('-').map(Number);

        return transactions
            .filter(t => {
                const [ty, tm] = t.date.split('-').map(Number);
                return (
                    t.type === 'income' &&
                    !isLegacyMonthCarry(t) &&
                    t.category !== 'Emergency Dip' && // Exclude Dip from base income
                    ty === year &&
                    tm === month
                );
            })
            .reduce((sum, t) => sum + t.amount, 0);
    }, [transactions, selectedMonth]);

    // [New] Emergency Dip specific calculation
    const emergencyDipAmount = useMemo(() => {
        const [year, month] = selectedMonth.split('-').map(Number);
        return transactions
            .filter(t => {
                const [ty, tm] = t.date.split('-').map(Number);
                return (
                    t.type === 'income' &&
                    t.category === 'Emergency Dip' &&
                    ty === year &&
                    tm === month
                );
            })
            .reduce((sum, t) => sum + t.amount, 0);
    }, [transactions, selectedMonth]);

    // Variable Income Calculations
    // BL-O43: `last12MonthsIncome`, `averageIncome` and `lowestIncome` were built
    // inline here from `new Date()` with `[transactions]` as their only dependency,
    // so Average and Lowest stayed anchored to today while the rest of the page
    // followed `selectedMonth`. Both also filtered out zero-income months, which
    // flattered the average and hid the worst month from Lowest.
    //
    // One tested helper now owns the rule, and it is anchored to the month being
    // budgeted. See src/utils/incomeWindow.ts for why zeroes before the first
    // tracked month are excluded but zeroes after it are not.
    const incomeWindow = useMemo(
        () => computeIncomeWindow(transactions.filter(row => !isLegacyMonthCarry(row)), selectedMonthDate),
        [transactions, selectedMonthDate]
    );
    const averageIncome = incomeWindow.average;
    const lowestIncome = incomeWindow.lowest;

    const baseIncome = manualIncome !== null ? manualIncome : (
        incomeSource === 'average' ? averageIncome :
            incomeSource === 'lowest' ? lowestIncome :
                currentMonthIncome
    );



    // [NEW] Calculate Rollover from Previous Month
    const rolloverAmount = useMemo(() => {
        return calculateRollover(transactions, selectedMonth, monthlyClosures, debts);
    }, [transactions, selectedMonth, monthlyClosures, debts]);

    // Total Income = (Base Strategy Income) + (Rollover) + (Emergency Dip)
    // Emergency Dip is always additive, regardless of whether we use Average, Lowest, or Current.
    const totalIncome = baseIncome + rolloverAmount + emergencyDipAmount;

    // Filter Budgets: Show if matching month OR (no month defined AND is current month)
    // This treats legacy "global" budgets as defaults for the current month
    const filteredBudgets = useMemo(() => dashboardBudgets(budgets, transactions, selectedMonth, getCurrentMonthId()),
        [budgets, transactions, selectedMonth]);

    // Derived Allocations - UPDATED to use filteredBudgets and selectedMonth for transactions
    // BL-O42: this used to recompute `spent` locally and IGNORE the stored field
    // entirely — a fourth rule, and a workaround for the stored value being
    // untrustworthy while three writers disagreed about it.
    //
    // Use the same month/refund/legacy-carry reader as Dashboard and Expenses.
    const allocationsWithSpend = useMemo(
        () => dashboardBudgets(filteredBudgets, transactions, selectedMonth, getCurrentMonthId()),
        [filteredBudgets, transactions, selectedMonth]
    );

    const totalAllocated = useMemo(() =>
        filteredBudgets.reduce((sum, b) => sum + b.limit, 0),
        [filteredBudgets]);

    const leftToBudget = totalIncome - totalAllocated;
    const totalSpent = allocationsWithSpend.reduce((sum, item) => sum + item.spent, 0);


    // --- Active Dashboard Data Preparation (Top-level Hooks) ---
    // Moved here to avoid "Rendered more hooks" error (hooks inside conditional render function)



    const debtAllocations = useMemo(() => budgetDebtAllocations(debts, transactions, bnplPlansIncludingHistory, selectedMonth, allocationsWithSpend),
        [debts, transactions, bnplPlansIncludingHistory, selectedMonth, allocationsWithSpend]);

    // Grouping
    const needsBudgets = useMemo(() => allocationsWithSpend.filter(b => b.type === 'need' || !b.type), [allocationsWithSpend]);
    const wantsBudgets = useMemo(() => allocationsWithSpend.filter(b => b.type === 'want'), [allocationsWithSpend]);
    const savingsBudgets = useMemo(() => allocationsWithSpend.filter(b => b.type === 'savings'), [allocationsWithSpend]);
    const debtBudgets = useMemo(() => allocationsWithSpend.filter(b => b.type === 'debt'), [allocationsWithSpend]);

    const debtTotal = debtAllocations.reduce((sum, item) => sum + item.budget.limit, 0);
    const needsTotal = needsBudgets.reduce((sum, b) => sum + b.limit, 0);
    const wantsTotal = wantsBudgets.reduce((sum, b) => sum + b.limit, 0);
    const savingsTotal = savingsBudgets.reduce((sum, b) => sum + b.limit, 0);
    const debtBudgetsTotal = debtBudgets.reduce((sum, b) => sum + b.limit, 0);

    const grandTotalAllocated = totalAllocated + debtTotal;
    // Whole cents, as the screen shows them: floating point residue is not a deficit.
    // Every reader below takes this figure, so the warning, the summary and the analysis agree.
    const grandLeftToBudget = Math.round((totalIncome - grandTotalAllocated) * 100) / 100 + 0;
    const isOverAllocated = grandLeftToBudget < 0;

    // --- New Features Handlers ---

    // 2. Import Subscriptions
    // (subscriptions is already destructured at top level)

    // Open the modal instead of immediate import
    const handleImportSubscriptions = () => {
        setIsImportSubsModalOpen(true);
    };

    // Callback from Modal
    const handleConfirmImport = async (selectedItems: { subscription: Subscription, type: 'need' | 'want' | 'savings' }[]): Promise<boolean> => {
        let count = 0;
        for (const { subscription: sub, type } of selectedItems) {
            const normalized = (value: string) => value.trim().toLowerCase();
            if (filteredBudgets.some(b => normalized(b.category) === normalized(sub.name) || normalized(b.category) === normalized(sub.category))) continue;
            if (!await addBudget({
                id: budgetDocId(sub.name, selectedMonth), category: sub.name,
                limit: Math.round(monthlyCostOf(sub) * 100) / 100, spent: 0, type, month: selectedMonth
            })) return false;
            count++;
        }
        if (count > 0) toast.success(`Imported ${count} monthly allowances to ${currentMonthLabel}.`);
        return true;
    };

    // --- NEW: Global Budget Import Logic ---
    const [isImportGlobalModalOpen, setIsImportGlobalModalOpen] = useState(false);
    const [scannedCandidates, setScannedCandidates] = useState<Budget[] | null>(null);

    // Count available globals for the badge
    const globalBudgetCount = useMemo(() => {
        // Find globals that are NOT already in current month
        const activeCats = new Set(filteredBudgets.filter(b => b.month === selectedMonth).map(b => b.category));
        const globals = budgets.filter(b => !b.month && !activeCats.has(b.category));


        return globals.length;
    }, [budgets, filteredBudgets, selectedMonth]);

    const normalizeCategory = (category: string) => category.trim().toLowerCase();
    const [isCopying, setIsCopying] = useState(false);
    const copyPending = React.useRef(false);
    const handleImportGlobals = async (selectedGlobals: Budget[]): Promise<boolean> => {
        const displayed: Budget[] = [...filteredBudgets];
        const skipped = new Map<string, string>();
        let count = 0;
        let saved = true;
        for (const b of selectedGlobals) {
            const duplicate = budgetImportProblem(displayed, b);
            const occupied = budgetCreateProblem([], budgets, b.category, selectedMonth);
            const sentence = duplicate ? budgetDuplicateSentence(duplicate) : occupied?.sentence;
            if (sentence) {
                skipped.set(normaliseCategory(b.category), sentence);
                continue;
            }

            const budget = { ...b, id: budgetDocId(b.category, selectedMonth), month: selectedMonth, spent: 0 };
            saved = await addBudget(budget);
            if (!saved) break;
            displayed.push(budget);
            count++;
        }
        for (const sentence of skipped.values()) toast.error(sentence);
        if (saved && count > 0) toast.success(`Imported ${count} global categories to ${currentMonthLabel}!`);
        return saved && (count > 0 || skipped.size === 0);
    };

    // 2. Copy Previous Month
    const handleCopyLastMonth = async () => {
        if (copyPending.current) return;
        const [year, month] = selectedMonth.split('-');
        const date = new Date(parseInt(year), parseInt(month) - 2); // Previous Month
        const prevMonthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

        // Find budgets from previous month (legacy handled as current only, so mostly useful if moving forward)
        // If 'prev' is the actual current month, we include global legacy items too
        const now = new Date();
        const realCurrentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

        const sourceBudgets = budgets.filter(b =>
            b.month === prevMonthKey ||
            (!b.month && prevMonthKey === realCurrentMonthKey)
        );

        if (sourceBudgets.length === 0) {
            toast.error(`No budgets found in ${date.toLocaleDateString('en-US', { month: 'long' })} to copy.`);
            return;
        }

        copyPending.current = true;
        setIsCopying(true);
        try {
            const existing = new Set(filteredBudgets.map(b => normalizeCategory(b.category)));
            let count = 0;
            for (const b of sourceBudgets) {
                const key = normalizeCategory(b.category);
                if (existing.has(key)) continue;
                if (!await addBudget({ ...b, id: budgetDocId(b.category, selectedMonth), spent: 0, month: selectedMonth })) return;
                existing.add(key);
                count++;
            }
            toast.success(`Copied ${count} categories from last month!`);
        } finally { copyPending.current = false; setIsCopying(false); }
    };

    // 3. Edit & Delete Budget Handlers
    const handleEditBudget = (item: Budget) => {
        setEditingBudget(item);
        setPendingBudgetType(item.type || 'need');
        setIsAddBudgetModalOpen(true);
    };

    // --- Delete Confirmation State ---
    const [deleteId, setDeleteId] = useState<string | null>(null);
    const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
    const [deleteMessage, setDeleteMessage] = useState("Are you sure you want to delete this budget? This action cannot be undone.");
    const [deleteTitle, setDeleteTitle] = useState("Delete Budget Category?");

    const handleRequestDelete = (id: string, isLocked: boolean = false, category?: string) => {
        setDeleteId(id);

        if (isLocked) {
            setDeleteTitle("⚠️ Remove from Closed Month?");
            setDeleteMessage("This month is LOCKED. Deleting this budget might affect your historical variance and reports.\n\nAre you sure you want to proceed?");
        } else {
            setDeleteTitle("Delete Budget Category?");
            setDeleteMessage(category
                ? `Delete ${category}? This cannot be undone.`
                : "Are you sure you want to delete this budget? This action cannot be undone.");
        }
        setIsDeleteModalOpen(true);
    };

    const handleConfirmDelete = async (): Promise<boolean> => {
        if (deleteId) {
            if (!await deleteBudget(deleteId)) return false;
            toast.success('Budget deleted');
        }
        setIsDeleteModalOpen(false);
        setDeleteId(null);
        return true;
    };

    // NOTE: We pass handleRequestDelete to the Child's onDelete prop now.


    // --- Actions ---
    const handleNext = () => setStep(prev => prev + 1);
    const discardIncomeDraft = () => setIncomeDrafts(prev => {
        const next = { ...prev }; delete next[selectedMonth]; return next;
    });
    const handleBack = () => {
        if (editingIncome) { discardIncomeDraft(); setEditingIncome(false); }
        else setStep(prev => Math.max(1, prev - 1));
    };
    const handleSaveIncome = async () => {
        if (isSaving) return;
        setIsSaving(true);
        try {
            if (await saveBudgetIncome(selectedMonth, incomeBasis)) {
                discardIncomeDraft();
                if (editingIncome) setEditingIncome(false);
                else handleNext();
            }
        } finally { setIsSaving(false); }
    };

    const handleActivate = async () => {
        // Every route to activation stops here, including Step 4 after a late change.
        if (isOverAllocated) {
            toast.error("Please balance your budget before finishing.");
            return;
        }
        try {
            setIsSaving(true);
            if (!await saveBudgetIncome(selectedMonth, incomeBasis)) return;
            if (!await setBudgetActive(true)) return;
            setSetupStarted(false);
            setStep(1);
            toast.success("Budget setup complete!");
        } catch (error) {
            console.error("Budget activation error", error);
            toast.error("Failed to save. Please try again.");
        } finally {
            setIsSaving(false);
        }
    };

    const handleReset = () => { setEditingIncome(false); setSetupStarted(true); setStep(1); };

    // --- Views ---

    // 1. Wizard Header
    const renderWizardHeader = () => (
        <div className="w-full max-w-5xl mt-8">
            <div className="flex justify-between items-end mb-2">
                <span className="text-xs font-bold uppercase tracking-widest text-[var(--color-text-muted)] dark:text-[var(--color-text-main)]">Step {step} of 4</span>
                <span className="text-xs text-[var(--color-text-muted)]">Setup Wizard</span>
            </div>
            <div className="h-1 w-full bg-[var(--color-surface-border)] rounded-full mb-12">
                <div
                    className="h-full bg-primary rounded-full shadow-[0_0_10px_rgba(124,58,237,0.5)] transition-all duration-500 ease-out"
                    style={{ width: `${(step / 4) * 100}%` }}
                ></div>
            </div>
        </div>
    );

    // 2. Step 1: Strategy Selection
    const renderStepOne = () => (
        <div className="w-full max-w-5xl animate-fade-in">
            <div className="mb-12">
                <h1 className="text-4xl md:text-5xl font-bold mb-4 leading-tight text-[var(--color-text-main)]">
                    Choose Your<br />
                    <span className="text-transparent bg-clip-text bg-gradient-to-r from-[#a855f7] to-[#ec4899]">Budgeting Strategy</span>
                </h1>
                <p className="text-[var(--color-text-muted)] text-lg max-w-2xl">
                    Select the method that fits your psychology, not just your wallet. There is no one right way to budget, only the way that works for you.
                </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-12">
                {[
                    { id: 'zero-based', title: 'Zero-Based Budgeting', badge: 'High Control', icon: 'balance', desc: 'Give every dollar a job. Income minus expenses equals zero.', color: 'text-primary', badgeBg: 'bg-primary/10 dark:bg-primary/20', badgeBorder: 'border-primary/20' },
                    { id: 'envelope', title: 'The Envelope System', badge: 'Disciplined', icon: 'mail', desc: 'Set fixed amounts for categories. When the envelope is empty, spending stops.', color: 'text-blue-500 dark:text-blue-400', badgeBg: 'bg-blue-100 dark:bg-blue-500/15', badgeBorder: 'border-blue-200 dark:border-blue-500/20' },
                    { id: '50-30-20', title: '50/30/20 Rule', badge: 'Low Maintenance', icon: 'pie_chart', desc: 'Split income into Needs (50%), Wants (30%), and Savings (20%).', color: 'text-[#059669] dark:text-[#0bda73]', badgeBg: 'bg-emerald-100 dark:bg-emerald-500/15', badgeBorder: 'border-emerald-200 dark:border-emerald-500/20' },
                ].map(s => (
                    <div key={s.id} onClick={async () => { if (isSaving) return; setIsSaving(true); try { if (await setBudgetStrategy(s.id)) { setSetupStarted(true); handleNext(); } } finally { setIsSaving(false); } }} className={`p-1 rounded-2xl bg-gradient-to-b from-white/50 to-transparent dark:from-white/10 hover:from-primary/20 transition-all group duration-300 cursor-pointer ${budgetStrategy === s.id ? 'ring-2 ring-primary' : ''}`}>
                        <div className="bg-[var(--color-background-surface)] h-full rounded-xl p-6 flex flex-col relative overflow-hidden shadow-sm border border-slate-100 dark:border-none">
                            <div className="absolute top-0 right-0 p-3">
                                <span className={`px-2 py-1 rounded ${s.badgeBg} border ${s.badgeBorder} text-[10px] font-bold ${s.color} uppercase tracking-wider`}>{s.badge}</span>
                            </div>
                            <div className={`size-12 rounded-xl ${s.badgeBg} flex items-center justify-center ${s.color} mb-6 group-hover:scale-110 transition-transform`}>
                                <span className="material-symbols-outlined text-[24px]">{s.icon}</span>
                            </div>
                            <h3 className="text-xl font-bold mb-3 text-[var(--color-text-main)]">{s.title}</h3>
                            <p className="text-sm text-[var(--color-text-muted)] mb-8 leading-relaxed">{s.desc}</p>
                            <button className={`mt-auto w-full py-3 rounded-lg ${s.badgeBg} hover:opacity-80 ${s.color} text-sm font-bold transition-colors`}>Select Strategy</button>
                        </div>
                    </div>
                ))}
            </div>

            <div className="w-full rounded-2xl bg-primary/10 border border-primary/20 p-8 flex flex-col items-start relative overflow-clip md:overflow-hidden">
                <div className="absolute top-[-50%] right-[-10%] w-[300px] h-[300px] bg-primary/20 dark:bg-primary/30 rounded-full blur-[80px]"></div>
                <div className="flex items-center gap-2 mb-4 relative z-10">
                    <span className="material-symbols-outlined text-primary dark:text-purple-400 text-[18px]">auto_awesome</span>
                    <span className="text-xs font-bold text-primary dark:text-purple-400 uppercase tracking-widest">AI Assistant</span>
                </div>
                <div className="flex flex-col md:flex-row justify-between items-end w-full relative z-10 gap-6">
                    <div>
                        <h2 className="text-3xl font-bold text-[var(--color-text-main)] mb-2">Need help deciding?</h2>
                        <p className="text-[var(--color-text-muted)] max-w-lg">
                            Our AI can securely analyze your past spending patterns to suggest the method that will work best for you based on your actual behavior.
                        </p>
                    </div>
                    <button
                        onClick={handleAnalyzeSpending}
                        className="flex items-center gap-2 px-6 py-3 bg-white hover:bg-slate-50 text-slate-900 rounded-xl font-bold transition-colors shadow-lg shadow-black/5 whitespace-nowrap"
                    >
                        <span className="material-symbols-outlined text-[20px]">analytics</span>
                        Analyze My Spending
                    </button>
                </div>
            </div>
        </div>
    );

    // 3. Step 2: Define Income
    const renderStepTwo = () => (
        <div className="w-full max-w-4xl animate-fade-in">
            <div className="mb-8">
                <h1 className="text-4xl font-bold mb-3 text-[var(--color-text-main)]">Let's lock in your income</h1>
                <p className="text-[var(--color-text-muted)] text-lg">
                    We've detected these transactions. Confirm the total amount you expect to have available this month.
                </p>
            </div>

            {/* AI Insight */}
            <div className="w-full rounded-xl bg-primary/10 border border-primary/20 p-5 flex items-start gap-4 mb-8">
                <div className="size-10 rounded-full bg-primary/10 dark:bg-primary/20 flex items-center justify-center flex-shrink-0">
                    <span className="material-symbols-outlined text-primary text-[20px]">auto_awesome</span>
                </div>
                <div>
                    <h3 className="text-sm font-bold text-[var(--color-text-main)] mb-1">AI Insight</h3>
                    <p className="text-sm text-[var(--color-text-muted)]">
                        Based on your history, we suggest budgeting with <span className="text-[var(--color-text-main)] font-bold">{formatCurrency(totalIncome)}</span> to stay safe.
                    </p>
                </div>
            </div>

            {/* Variable Income Options */}
            <div className="mb-8">
                <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-4">Choose Your Income Basis</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {/* Current Month */}
                    <button
                        onClick={() => {
                            setIncomeSource('current');
                            setManualIncome(null);
                        }}
                        className={`p-5 rounded-2xl border-2 transition-all text-left ${incomeSource === 'current' && manualIncome === null
                            ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20 shadow-lg shadow-emerald-500/20'
                            : 'border-[var(--color-surface-border)] bg-[var(--color-background-surface)] hover:border-emerald-300 dark:hover:border-emerald-500/50'
                            }`}
                    >
                        <div className="flex items-center gap-2 mb-3">
                            <span className="material-symbols-outlined text-emerald-500">calendar_today</span>
                            <span className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)]">This Month</span>
                        </div>
                        <p className="text-3xl font-bold text-[var(--color-text-main)] mb-1">{formatCurrency(currentMonthIncome)}</p>
                        <p className="text-xs text-[var(--color-text-muted)]">Current month income</p>
                    </button>

                    {/* 12-Month Average */}
                    <button
                        onClick={() => {
                            setIncomeSource('average');
                            setManualIncome(null);
                        }}
                        className={`p-5 rounded-2xl border-2 transition-all text-left ${incomeSource === 'average' && manualIncome === null
                            ? 'border-primary bg-primary/10 shadow-lg shadow-primary/20'
                            : 'border-[var(--color-surface-border)] bg-[var(--color-background-surface)] hover:border-primary/50'
                            }`}
                    >
                        <div className="flex items-center gap-2 mb-3">
                            <span className="material-symbols-outlined text-primary">trending_up</span>
                            <span className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)]">12-Mo Average</span>
                        </div>
                        <p className="text-3xl font-bold text-[var(--color-text-main)] mb-1">{formatCurrency(averageIncome)}</p>
                        <p className="text-xs text-[var(--color-text-muted)]">For variable income</p>
                    </button>

                    {/* Lowest Month */}
                    <button
                        onClick={() => {
                            setIncomeSource('lowest');
                            setManualIncome(null);
                        }}
                        className={`p-5 rounded-2xl border-2 transition-all text-left ${incomeSource === 'lowest' && manualIncome === null
                            ? 'border-amber-500 bg-amber-50 dark:bg-amber-900/20 shadow-lg shadow-amber-500/20'
                            : 'border-[var(--color-surface-border)] bg-[var(--color-background-surface)] hover:border-amber-300 dark:hover:border-amber-500/50'
                            }`}
                    >
                        <div className="flex items-center gap-2 mb-3">
                            <span className="material-symbols-outlined text-amber-500">low_priority</span>
                            <span className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)]">Lowest Month</span>
                        </div>
                        <p className="text-3xl font-bold text-[var(--color-text-main)] mb-1">{formatCurrency(lowestIncome)}</p>
                        <p className="text-xs text-[var(--color-text-muted)]">Conservative budgeting</p>
                    </button>
                </div>
            </div>

            {/* Rollover / Deficit Card */}
            {rolloverAmount !== 0 && (
                <div className={`mt-4 p-4 rounded-xl border flex items-center justify-between ${rolloverAmount > 0
                    ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-500/20'
                    : 'bg-red-50 dark:bg-red-900/10 border-red-200 dark:border-red-500/20'
                    }`}>
                    <div className="flex items-center gap-3">
                        <div className={`size-10 rounded-full flex items-center justify-center ${rolloverAmount > 0
                            ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                            : 'bg-red-100 dark:bg-red-500/20 text-red-500'
                            }`}>
                            <span className="material-symbols-outlined">
                                {rolloverAmount > 0 ? 'restart_alt' : 'trending_down'}
                            </span>
                        </div>
                        <div>
                            <h4 className={`font-bold ${rolloverAmount > 0 ? 'text-[var(--color-text-main)]' : 'text-red-700 dark:text-red-400'}`}>
                                {rolloverAmount > 0 ? 'Rollover from Last Month' : 'Deficit from Last Month'}
                            </h4>
                            <p className={`text-xs ${rolloverAmount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-300'}`}>
                                {rolloverAmount > 0 ? 'Unspent budget added to allowance' : 'Overspending deducted from allowance'}
                            </p>
                        </div>
                    </div>
                    <span className={`text-xl font-bold ${rolloverAmount > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                        {rolloverAmount > 0 ? '+' : ''}{formatCurrency(rolloverAmount)}
                    </span>
                </div>
            )}

            {/* Emergency Dip Button (Only if not already in deficit) */}
            {debts.length > 0 && (
                <div className="flex justify-end mt-2">
                    <button
                        onClick={async () => {
                            if (isDipping) return;
                            const amount = parseFloat(window.prompt("How much do you need to dip into next month's funds?", "100") || "0");
                            if (amount > 0) {
                                setIsDipping(true);
                                try {
                                    const logged = await addTransaction({
                                        date: currentMonthLabel === 'All Time' ? getTodayLocalDateString() : `${selectedMonth}-01`,
                                        amount: amount,
                                        type: 'income',
                                        category: 'Emergency Dip', // Magic string used in budgetLogic.ts
                                        description: 'Emergency Dip (Loan from Future)'
                                    });
                                    if (!logged.ok) return; // already toasted
                                    toast.success(`Accessing ${formatCurrency(amount)} from future funds.`);
                                } finally {
                                    setIsDipping(false);
                                }
                            }
                        }}
                        disabled={isDipping}
                        className="text-xs font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1 hover:underline disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <span className="material-symbols-outlined text-[16px]">warning</span>
                        Need an Emergency Dip?
                    </button>
                </div>
            )}


            <div className="mb-2">
                <label className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
                    {manualIncome !== null ? 'Manual Override' : 'Or Enter Manually'}
                </label>
            </div>
            <div className="relative mb-12">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-2xl font-bold text-[var(--color-text-muted)]">$</span>
                <input
                    type="number"
                    value={manualIncome !== null ? manualIncome : ''}
                    onChange={(e) => setManualIncome(parseFloat(e.target.value) || 0)}
                    className="w-full h-16 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-10 pr-4 text-2xl font-bold text-[var(--color-text-main)] focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors"
                    placeholder="Enter amount"
                />
                {manualIncome !== null && (
                    <button
                        onClick={() => setManualIncome(null)}
                        className="absolute right-4 top-1/2 -translate-y-1/2 text-xs font-bold text-red-500 hover:text-red-600 transition-colors"
                    >
                        Clear Override
                    </button>
                )}
            </div>

            <div className="flex justify-between items-center mb-4">
                <h3 className="text-lg font-bold text-[var(--color-text-main)]">Detected Sources</h3>
            </div>

            <div className="flex flex-col gap-3 mb-12">
                {transactions
                    .filter(t => {
                        const [y, m] = t.date.split('-').map(Number);
                        const [selY, selM] = selectedMonth.split('-').map(Number);
                        return t.type === 'income' && y === selY && m === selM;
                    })
                    .slice(0, 5)
                    .map(src => (
                        <div key={src.id} className="flex items-center justify-between p-4 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl group hover:border-primary/50 transition-colors shadow-sm">
                            <div className="flex items-center gap-4">
                                <div className="size-10 rounded-lg bg-primary/5 dark:bg-white/5 flex items-center justify-center">
                                    <span className="material-symbols-outlined text-[var(--color-text-muted)]">payments</span>
                                </div>
                                <div>
                                    <h4 className="font-bold text-[var(--color-text-main)]">{src.description}</h4>
                                    <p className="text-xs text-[var(--color-text-muted)]">{src.date}</p>
                                </div>
                            </div>
                            <div className="flex items-center gap-6">
                                <span className="font-bold text-[var(--color-text-main)] text-lg">{formatCurrency(src.amount)}</span>
                            </div>
                        </div>
                    ))}
                {transactions.filter(t => {
                    const [y, m] = t.date.split('-').map(Number);
                    const [selY, selM] = selectedMonth.split('-').map(Number);
                    return t.type === 'income' && y === selY && m === selM;
                }).length === 0 && (
                        <p className="text-center text-[var(--color-text-muted)] text-sm italic">No income transactions found for {currentMonthLabel}.</p>
                    )}
            </div>

            <div className="flex justify-between items-center pt-6 border-t border-[var(--color-surface-border)]">
                <button onClick={handleBack} className="text-sm font-bold text-[var(--color-text-muted)] hover:text-slate-900 dark:hover:text-white flex items-center gap-2 transition-colors">
                    <span className="material-symbols-outlined text-[16px]">arrow_back</span> Back
                </button>
                <button onClick={handleSaveIncome} aria-label={editingIncome ? 'Save Income' : 'Continue to Expenses'} disabled={isSaving} className="bg-primary hover:bg-primary-dark text-white px-8 py-3 rounded-xl font-bold flex items-center gap-2 transition-colors shadow-lg shadow-primary/25">
                    {editingIncome ? 'Save Income' : 'Continue to Expenses'} <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                </button>
            </div>

        </div >
    );

    // 4. Step 3: Allocate Funds
    const renderStepThree = () => {
        const remaining = grandLeftToBudget;
        const status = isOverAllocated ? 'over' : Math.abs(remaining) < 0.01 ? 'balanced' : 'under';

        return (
            <div className="w-full max-w-4xl animate-fade-in">
                <div className="mb-8">
                    <h1 className="text-4xl font-bold mb-3 text-[var(--color-text-main)]">
                        {budgetStrategy === 'envelope' ? "Fill Your Envelopes" : "Give every dollar a job"}
                    </h1>
                    <p className="text-[var(--color-text-muted)] text-lg">
                        {budgetStrategy === 'envelope'
                            ? "Assign cash to each digital envelope. Once it's gone, it's gone."
                            : "Assign your income to specific categories. The goal is to reach $0.00 left to budget."}
                    </p>
                </div>

                {/* Summary Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
                    <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-sm">
                        <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Total Income</p>
                        <p className="text-2xl font-bold text-[var(--color-text-main)]">{formatCurrency(totalIncome)}</p>
                    </div>
                    <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-sm">
                        <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Allocated</p>
                        <p className="text-2xl font-bold text-[var(--color-text-main)]">{formatCurrency(grandTotalAllocated)}</p>
                    </div>

                    {/* Dynamic Status Card */}
                    <div className={`p-5 rounded-2xl border relative overflow-hidden transition-all duration-300 ${status === 'over' ? 'bg-red-50 dark:bg-red-900/10 border-red-200 dark:border-red-500/20' :
                        status === 'balanced' ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-500/20' :
                            'bg-primary/10 border-primary/20'
                        }`}>
                        <div className="absolute right-0 top-0 h-full w-20 bg-gradient-to-l from-primary/5 to-transparent"></div>
                        <p className={`text-xs font-bold uppercase tracking-wider mb-1 flex items-center gap-1 ${status === 'over' ? 'text-red-600' :
                            status === 'balanced' ? 'text-emerald-600 dark:text-emerald-400' :
                                'text-primary'
                            }`}>
                            <span className="material-symbols-outlined text-[14px]">
                                {status === 'balanced' ? 'check_circle' : 'account_balance'}
                            </span>
                            {budgetStrategy === 'envelope' ? "Funds to Allocate" : (status === 'balanced' ? 'Budget Balanced' : 'Left to Budget')}
                        </p>
                        <p className={`text-3xl font-bold ${status === 'over' ? 'text-red-600 dark:text-red-400' :
                            status === 'balanced' ? 'text-emerald-600 dark:text-emerald-400' :
                                'text-[var(--color-text-main)]'
                            }`}>
                            {formatCurrency(remaining)}
                        </p>
                    </div>
                </div>

                <div className="flex justify-between items-center mb-4">
                    <h3 className="text-lg font-bold text-[var(--color-text-main)]">Budget Categories</h3>
                    <div className="flex items-center gap-2">
                        {budgetStrategy === '50-30-20' ? (
                            <button
                                onClick={handleAutoAllocate503020}
                                className="text-xs font-bold text-white flex items-center gap-1 hover:opacity-90 transition-all bg-gradient-to-r from-[#059669] to-emerald-600 border border-white/10 px-3 py-1.5 rounded-lg shadow-lg shadow-emerald-500/20"
                            >
                                <span className="material-symbols-outlined text-[16px]">pie_chart</span> Auto-Apply 50/30/20
                            </button>
                        ) : (
                            <button
                                onClick={handleAutoGenerateCategories}
                                className="text-xs font-bold text-white flex items-center gap-1 hover:opacity-90 transition-all bg-gradient-to-r from-primary to-purple-600 border border-white/10 px-3 py-1.5 rounded-lg shadow-lg shadow-primary/20"
                            >
                                <span className="material-symbols-outlined text-[16px]">auto_awesome</span> AI Auto-Generate
                            </button>
                        )}
                        <button onClick={() => handleAddCategory()} className="text-xs font-bold text-white flex items-center gap-1 hover:opacity-90 transition-colors bg-primary-dark border border-white/10 px-3 py-1.5 rounded-lg">
                            <span className="material-symbols-outlined text-[16px]">add</span> Add Category
                        </button>
                    </div>
                </div>

                <div className={`grid gap-4 ${budgetStrategy === 'envelope' ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1'}`}>
                    {filteredBudgets.map((item) => {
                        // Envelope Card Layout
                        if (budgetStrategy === 'envelope') {
                            const { status, color, percentage } = getEnvelopeStatus(item.limit, item.spent || 0);
                            return (
                                <div key={item.category} className="group relative p-6 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl shadow-sm hover:shadow-lg transition-all animate-fade-in relative overflow-hidden">
                                    <div className={`absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-${color.split('-')[1]}-500 to-transparent opacity-50`}></div>
                                    <div className="flex justify-between items-start mb-4">
                                        <div className="size-10 rounded-xl bg-primary/5 dark:bg-white/5 flex items-center justify-center">
                                            <span className={`material-symbols-outlined ${color}`}>mail</span>
                                        </div>
                                        <button
                                            aria-label={`Delete ${item.category}`}
                                            onClick={() => handleRequestDelete(item.id || item.category, false, item.category)}
                                            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity p-1 hover:bg-red-500/10 rounded-lg"
                                        >
                                            <span className="material-symbols-outlined text-[var(--color-text-muted)] hover:text-red-500 text-[18px]">close</span>
                                        </button>
                                    </div>

                                    <h4 className="font-bold text-[var(--color-text-main)] mb-1">{item.category}</h4>
                                    <p className="text-xs text-[var(--color-text-muted)] mb-6 uppercase tracking-wider font-bold">{status}</p>

                                    <div className="relative mb-2">
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={item.limit}
                                            className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl py-3 pl-8 pr-3 font-bold text-[var(--color-text-main)] focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors"
                                            onChange={(e) => updateBudget({ ...item, limit: parseFloat(e.target.value) || 0 })}
                                        />
                                    </div>
                                </div>
                            );
                        }

                        // Standard List Layout
                        return (
                            <div key={item.category} className="flex items-center gap-4 p-4 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-xl shadow-sm group">
                                <div className="size-10 rounded-lg bg-primary/5 dark:bg-white/5 flex items-center justify-center">
                                    <span className="material-symbols-outlined text-[var(--color-text-muted)]">
                                        category
                                    </span>
                                </div>
                                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                                    <h4 className="font-bold text-[var(--color-text-main)] text-sm">{item.category}</h4>
                                </div>
                                <div className="relative w-32">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--color-text-muted)]">$</span>
                                    <input
                                        type="number"
                                        value={item.limit}
                                        className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-lg py-2 pl-6 pr-3 text-right text-[var(--color-text-main)] font-bold text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-colors"
                                        onChange={(e) => {
                                            const val = parseFloat(e.target.value) || 0;
                                            updateBudget({ ...item, limit: val });
                                        }}
                                    />
                                </div>
                                <button
                                    aria-label={`Delete ${item.category}`}
                                    onClick={() => handleRequestDelete(item.id || item.category, false, item.category)}
                                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity p-2 hover:bg-red-500/10 rounded-lg"
                                >
                                    <span className="material-symbols-outlined text-[var(--color-text-muted)] hover:text-red-500 text-[20px]">delete</span>
                                </button>
                            </div>
                        );
                    })}
                </div>

                {/* Hard Ceiling Warning */}
                {status === 'over' && (
                    <div className="mb-6 mx-auto max-w-2xl p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-500/30 flex items-start gap-3 mt-8">
                        <span className="material-symbols-outlined text-red-500 mt-0.5">block</span>
                        <div>
                            <h4 className="font-bold text-red-700 dark:text-red-400">Budget Limit Exceeded</h4>
                            <p className="text-sm text-red-600 dark:text-red-300/80">
                                You have allocated <strong>{formatCurrency(grandTotalAllocated)}</strong> but only have <strong>{formatCurrency(totalIncome)}</strong> available.
                                <br />
                                Reduce allocations by <strong>{formatCurrency(Math.abs(remaining))}</strong> to proceed.
                            </p>
                        </div>
                    </div>
                )}

                {budgetStrategy === '50-30-20' && <p className="text-sm text-[var(--color-text-muted)]">50/30/20 envelopes only track expenses assigned to those exact categories. Groceries, rent and other categories are not grouped automatically; add and edit your actual spending categories.</p>}
                <div className="flex justify-between items-center pt-6 border-t border-[var(--color-surface-border)] mt-8">
                    <button onClick={handleBack} className="text-sm font-bold text-[var(--color-text-muted)] hover:text-slate-900 dark:hover:text-white flex items-center gap-2 transition-colors">
                        <span className="material-symbols-outlined text-[16px]">arrow_back</span> Back
                    </button>
                    <button
                        onClick={() => {
                            if (status === 'over') {
                                toast.error("Please balance your budget before proceeding.");
                                return;
                            }
                            handleNext();
                        }}
                        disabled={status === 'over'}
                        className={`px-8 py-3 rounded-xl font-bold flex items-center gap-2 transition-colors shadow-lg ${status === 'over'
                            ? 'bg-[var(--color-surface-border)] text-[var(--color-text-muted)] cursor-not-allowed'
                            : 'bg-primary hover:bg-primary-dark text-white shadow-primary/25'
                            }`}
                    >
                        Review Budget <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
                    </button>
                </div>
            </div>
        );
    };

    // 5. Active Dashboard View (Transaction Impact) - REDESIGNED
    const renderActiveDashboard = () => {
        // Use pre-calculated values (from top level)
        // No hooks here!

        return (
            <div className="w-full max-w-7xl animate-fade-in pb-12 max-md:[&_.material-symbols-outlined]:inline-block max-md:[&_.material-symbols-outlined]:w-[1em] max-md:[&_.material-symbols-outlined]:shrink-0 max-md:[&_.material-symbols-outlined]:overflow-clip">


                {/* Header Stats Rows */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-10">
                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden shadow-sm dark:shadow-none">
                        <div className="absolute right-4 top-1/2 -translate-y-1/2 opacity-10"><span className="material-symbols-outlined text-[60px] text-[var(--color-text-main)]">payments</span></div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Total Income</p>
                        <h2 className="text-3xl font-bold text-[var(--color-text-main)] mb-0">{formatCurrency(totalIncome)}</h2>
                    </div>
                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] relative overflow-hidden shadow-sm dark:shadow-none">
                        <div className="absolute right-4 top-1/2 -translate-y-1/2 opacity-10"><span className="material-symbols-outlined text-[60px] text-[var(--color-text-main)]">fact_check</span></div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-1">Total Allocated</p>
                        <h2 className="text-3xl font-bold text-[var(--color-text-main)] mb-0 flex items-center gap-2">
                            {formatCurrency(grandTotalAllocated)}
                            <span className="text-xs font-normal opacity-50 bg-white/10 px-2 py-0.5 rounded-full">Inc. Debt</span>
                        </h2>
                    </div>
                    <div className={`p-6 rounded-2xl relative overflow-hidden shadow-lg ${grandLeftToBudget < 0 ? 'bg-red-50 dark:bg-red-500/20 border-red-200 dark:border-red-500/30' : 'bg-gradient-to-br from-primary to-purple-600 border-white/10'}`}>
                        <div className="absolute right-4 top-1/2 -translate-y-1/2 opacity-20"><span className="material-symbols-outlined text-[60px] text-[var(--color-text-main)]">savings</span></div>
                        <p className={`text-xs font-bold uppercase tracking-wider mb-1 ${grandLeftToBudget < 0 ? 'text-red-600 dark:text-white/80' : 'text-white/80'}`}>Left to Budget</p>
                        <h2 className={`text-4xl font-bold mb-0 ${grandLeftToBudget < 0 ? 'text-red-600 dark:text-white' : 'text-white'}`}>{formatCurrency(grandLeftToBudget)}</h2>
                    </div>
                </div>

                {/* Priority Payments Section (Debt) - Keep auto-calculated ones but label clearly */}
                {debtAllocations.length > 0 && (
                    <div className="mb-8">
                        <div className="flex justify-between items-end mb-4 px-2">
                            <div>
                                <h3 className="text-xl font-bold text-[var(--color-text-main)] flex items-center gap-2">
                                    <span className="material-symbols-outlined text-red-500">priority_high</span>
                                    Priority Payments (Auto-Calculated)
                                </h3>
                                <p className="text-xs text-[var(--color-text-muted)]">Scheduled payments and monthly targets for your debts</p>
                            </div>
                            <span className="text-sm font-bold text-[var(--color-text-main)] bg-red-50 dark:bg-red-500/10 px-3 py-1 rounded-lg border border-red-100 dark:border-red-500/20">
                                Total: {formatCurrency(debtTotal)}
                            </span>
                        </div>
                        <div className="grid gap-4">
                            {debtAllocations.map(({ budget, originalDebt, breakdown }) => (
                                <div key={budget.category} className="border-l-4 border-red-500 rounded-2xl overflow-hidden shadow-sm">
                                    <BudgetRowItem
                                        item={budget}
                                        readOnlyLimit
                                        onEdit={() => toast("Please manage debt details in the Debt Calculator or Accounts page.", { icon: '💳' })}
                                        extraInfo={originalDebt.dueDate ? `Due: ${originalDebt.dueDate}${['st', 'nd', 'rd'][((originalDebt.dueDate % 10) - 1)] || 'th'}` : undefined}
                                        breakdown={breakdown}
                                    />
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* DEBT Group (Manual) */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">

                    {/* Left Column: Budget Groups */}
                    <div className="xl:col-span-8 flex flex-col gap-8">

                        {(debtBudgets.length > 0 || debtAllocations.length === 0) && (
                            <div className="space-y-4">
                                <div className="flex justify-between items-start">
                                    <div>
                                        <div className="flex items-center gap-3 mb-1">
                                            <h3 className="text-xl font-black text-[var(--color-text-main)] uppercase tracking-wide">Debt Repayment</h3>
                                            <span className="px-2 py-0.5 rounded-md bg-red-500/10 border border-red-500/20 text-xs font-bold text-red-500">
                                                {totalIncome > 0 ? Math.round((debtBudgetsTotal / totalIncome) * 100) : 0}%
                                            </span>
                                        </div>
                                        <p className="text-sm text-[var(--color-text-muted)]">Payments towards your debt freedom.</p>
                                    </div>
                                    <button
                                        onClick={() => handleAddCategory('debt')}
                                        className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] hover:bg-slate-50 dark:hover:bg-white/5 transition-colors flex items-center gap-1"
                                    >
                                        <Plus size={16} /> Add Debt
                                    </button>
                                </div>

                                {debtBudgets.map(item => (
                                    <BudgetRowItem
                                        key={item.category}
                                        item={item}
                                        onEdit={() => handleEditBudget(item)}
                                        onDelete={() => handleRequestDelete(item.id || item.category, isMonthLocked(selectedMonth))}
                                    />
                                ))}
                                {debtBudgets.length === 0 && (
                                    <div className="p-4 border border-dashed border-[var(--color-surface-border)] rounded-xl text-center">
                                        <p className="text-sm text-[var(--color-text-muted)]">No debt budgets set. Add one for your Credit Cards or BNPL.</p>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* NEEDS Group */}
                        <div className="space-y-4">
                            <div className="flex justify-between items-start">
                                <div>
                                    <div className="flex items-center gap-3 mb-1">
                                        <h3 className="text-xl font-black text-[var(--color-text-main)] uppercase tracking-wide">Needs</h3>
                                        <span className="px-2 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/20 text-xs font-bold text-blue-500">
                                            {totalIncome > 0 ? Math.round((needsTotal / totalIncome) * 100) : 0}%
                                        </span>
                                    </div>
                                    <p className="text-sm text-[var(--color-text-muted)]">Essential expenses for survival.</p>
                                </div>
                                <button
                                    onClick={() => handleAddCategory('need')}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] hover:bg-slate-50 dark:hover:bg-white/5 transition-colors flex items-center gap-1"
                                >
                                    <Plus size={16} /> Add Need
                                </button>
                            </div>

                            {needsBudgets.map(item => (
                                <BudgetRowItem
                                    key={item.category}
                                    item={item}
                                    onEdit={() => handleEditBudget(item)}
                                    onDelete={() => handleRequestDelete(item.id || item.category, isMonthLocked(selectedMonth))}
                                />
                            ))}
                        </div>

                        {/* WANTS Group */}
                        <div className="space-y-4">
                            <div className="flex justify-between items-start">
                                <div>
                                    <div className="flex items-center gap-3 mb-1">
                                        <h3 className="text-xl font-black text-[var(--color-text-main)] uppercase tracking-wide">Wants</h3>
                                        <span className="px-2 py-0.5 rounded-md bg-pink-500/10 border border-pink-500/20 text-xs font-bold text-pink-500">
                                            {totalIncome > 0 ? Math.round((wantsTotal / totalIncome) * 100) : 0}%
                                        </span>
                                    </div>
                                    <p className="text-sm text-[var(--color-text-muted)]">Lifestyle choices and fun.</p>
                                </div>
                                <button
                                    onClick={() => handleAddCategory('want')}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] hover:bg-slate-50 dark:hover:bg-white/5 transition-colors flex items-center gap-1"
                                >
                                    <Plus size={16} /> Add Want
                                </button>
                            </div>
                            {wantsBudgets.map(item => (
                                <BudgetRowItem
                                    key={item.category}
                                    item={item}
                                    onEdit={() => handleEditBudget(item)}
                                    onDelete={() => handleRequestDelete(item.id || item.category, isMonthLocked(selectedMonth))}
                                />
                            ))}
                        </div>

                        {/* SAVINGS Group */}
                        <div className="space-y-4">
                            <div className="flex justify-between items-start">
                                <div>
                                    <div className="flex items-center gap-3 mb-1">
                                        <h3 className="text-xl font-black text-[var(--color-text-main)] uppercase tracking-wide">Savings</h3>
                                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-xs font-bold text-emerald-500">
                                            {totalIncome > 0 ? Math.round((savingsTotal / totalIncome) * 100) : 0}%
                                        </span>
                                    </div>
                                    <p className="text-sm text-[var(--color-text-muted)]">Investing in your future self.</p>
                                </div>
                                <button
                                    onClick={() => handleAddCategory('savings')}
                                    className="px-3 py-1.5 rounded-lg border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-main)] hover:bg-slate-50 dark:hover:bg-white/5 transition-colors flex items-center gap-1"
                                >
                                    <Plus size={16} /> Add Savings
                                </button>
                            </div>
                            {savingsBudgets.map(item => (
                                <BudgetRowItem
                                    key={item.category}
                                    item={item}
                                    onEdit={() => handleEditBudget(item)}
                                    onDelete={() => handleRequestDelete(item.id || item.category, isMonthLocked(selectedMonth))}
                                />
                            ))}
                        </div>

                    </div>

                    {/* Right Column: Sidebar */}
                    <div className="xl:col-span-4 flex flex-col gap-6">

                        {/* Purple AI Insight Card */}
                        {showAISuggestion && (
                            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-sm dark:shadow-none">
                                <div className="flex items-center gap-2 mb-4 text-primary">
                                    <span className="material-symbols-outlined text-[20px]">auto_awesome</span>
                                    <span className="text-sm font-bold uppercase tracking-wider">Budget Analysis</span>
                                </div>
                                <p className="text-sm text-[var(--color-text-main)]/80 leading-relaxed mb-6">
                                    {/* BL-O128. This read `leftToBudget`, which counts only the
                                        category budgets, while the header a few hundred pixels
                                        above reads `grandLeftToBudget`, which also counts the
                                        auto-calculated debt minimums. With $4,000 of income split
                                        50/30/20 and $140 of minimums, the header said
                                        "LEFT TO BUDGET -$140.00" and this card said "perfectly
                                        balanced" — one screen, two answers, and the wrong one was
                                        the reassuring one. Debt minimums are committed money, so
                                        the header's figure is the honest one. */}
                                    {grandLeftToBudget > 0
                                        ? <span>You have <b className="text-[var(--color-text-main)]">{formatCurrency(grandLeftToBudget)}</b> unallocated. Consider creating a 'General Savings' fund or paying down debt.</span>
                                        : grandLeftToBudget < 0
                                            ? <span>You are over budget by <b className="text-red-500">{formatCurrency(Math.abs(grandLeftToBudget))}</b>, once your debt minimums are counted. Consider reducing discretionary 'Wants' to balance your budget.</span>
                                            : <span>Your budget is perfectly balanced! Every dollar has a job. Great work!</span>
                                    }
                                </p>
                                <div className="flex gap-3">
                                    <button
                                        onClick={handleDismissAISuggestion}
                                        className="w-full px-4 py-2 border border-[var(--color-surface-border)] text-slate-500 hover:text-[var(--color-text-main)]/60 dark:hover:text-white text-xs font-bold rounded-lg transition-colors"
                                    >
                                        Dismiss
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Allocation Breakdown */}
                        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] shadow-sm dark:shadow-none">
                            <h3 className="font-bold text-[var(--color-text-main)] mb-6">Allocation Breakdown</h3>

                            <div className="flex h-3 w-full rounded-full overflow-hidden mb-6 bg-primary/5 dark:bg-white/5">
                                <div style={{ width: `${(needsTotal / totalAllocated) * 100}%` }} className="h-full bg-blue-500"></div>
                                <div style={{ width: `${(wantsTotal / totalAllocated) * 100}%` }} className="h-full bg-pink-500"></div>
                                <div style={{ width: `${(savingsTotal / totalAllocated) * 100}%` }} className="h-full bg-teal-500"></div>
                            </div>

                            <div className="space-y-3">
                                <div className="flex justify-between items-center text-sm">
                                    <div className="flex items-center gap-2"><div className="size-2 rounded-full bg-blue-500"></div> <span className="text-[var(--color-text-main)]/80">Needs</span></div>
                                    <span className="font-bold text-[var(--color-text-main)]">{Math.round((needsTotal / totalAllocated) * 100) || 0}%</span>
                                </div>
                                <div className="flex justify-between items-center text-sm">
                                    <div className="flex items-center gap-2"><div className="size-2 rounded-full bg-pink-500"></div> <span className="text-[var(--color-text-main)]/80">Wants</span></div>
                                    <span className="font-bold text-[var(--color-text-main)]">{Math.round((wantsTotal / totalAllocated) * 100) || 0}%</span>
                                </div>
                                <div className="flex justify-between items-center text-sm">
                                    <div className="flex items-center gap-2"><div className="size-2 rounded-full bg-teal-500"></div> <span className="text-[var(--color-text-main)]/80">Savings</span></div>
                                    <span className="font-bold text-[var(--color-text-main)]">{Math.round((savingsTotal / totalAllocated) * 100) || 0}%</span>
                                </div>
                            </div>
                        </div>

                        {/* Sinking Funds Quick Access */}
                        <div className="p-6 rounded-2xl bg-gradient-to-br from-teal-50 to-emerald-50 dark:from-teal-900/10 dark:to-emerald-900/10 border border-teal-200 dark:border-teal-500/20 shadow-sm">
                            <div className="flex items-center gap-2 mb-4 text-teal-600 dark:text-teal-400">
                                <span className="material-symbols-outlined text-[20px]">account_balance_wallet</span>
                                <span className="text-sm font-bold uppercase tracking-wider">Sinking Funds</span>
                            </div>
                            <p className="text-sm text-[var(--color-text-main)]/80 mb-4">
                                Save for irregular expenses like vacations, car maintenance, or holiday gifts.
                            </p>
                            <button
                                onClick={() => navigate('/sinking-funds')}
                                className="w-full py-3 bg-teal-500 hover:bg-teal-600 text-white text-sm font-bold rounded-lg transition-colors shadow-lg shadow-teal-500/25 flex items-center justify-center gap-2"
                            >
                                <span className="material-symbols-outlined text-[18px]">add</span>
                                Manage Sinking Funds
                            </button>
                        </div>

                        {/* Emergency Dip Quick Access */}
                        {debts.length > 0 && (
                            <div className="p-6 rounded-2xl bg-amber-50 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-500/20 shadow-sm">
                                <div className="flex items-center gap-2 mb-4 text-amber-600 dark:text-amber-400">
                                    <span className="material-symbols-outlined text-[20px]">warning</span>
                                    <span className="text-sm font-bold uppercase tracking-wider">Emergency Dip</span>
                                </div>
                                <p className="text-sm text-[var(--color-text-main)]/80 mb-4">
                                    Need to borrow from next month? Access funds now, but start next month with a deficit.
                                </p>
                                <button
                                    onClick={() => setIsEmergencyDipModalOpen(true)}
                                    className="w-full py-3 bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold rounded-lg transition-colors shadow-lg shadow-amber-500/25 flex items-center justify-center gap-2"
                                >
                                    <span className="material-symbols-outlined text-[18px]">payments</span>
                                    Get Emergency Funds
                                </button>
                            </div>
                        )}

                        <button
                            onClick={handleResetToLastMonth}
                            className="w-full py-4 rounded-xl border border-[var(--color-surface-border)] text-slate-500 hover:text-[var(--color-text-main)]/60 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-white/5 font-bold transition-colors flex items-center justify-center gap-2"
                        >
                            <span className="material-symbols-outlined text-[18px]">history</span> Reset to Last Month
                        </button>
                        <button
                            onClick={handleClearAllAllocations}
                            disabled={isClearingAllocations}
                            className="w-full py-4 rounded-xl border border-[var(--color-surface-border)] text-slate-500 hover:text-[var(--color-text-main)]/60 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-white/5 font-bold transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                            <span className="material-symbols-outlined text-[18px]">delete_sweep</span> Clear All Allocations
                        </button>

                        {globalBudgetCount > 0 && (
                            <div className="p-4 rounded-xl bg-purple-50 dark:bg-purple-900/10 border border-purple-200 dark:border-purple-500/20 flex items-center justify-between">
                                <div>
                                    <h4 className="font-bold text-purple-700 dark:text-purple-300">Unassigned Categories</h4>
                                    <p className="text-xs text-purple-600 dark:text-purple-400">{globalBudgetCount} categories found</p>
                                </div>
                                <button
                                    onClick={() => setIsImportGlobalModalOpen(true)}
                                    className="px-4 py-2 bg-purple-500 hover:bg-purple-600 text-white text-xs font-bold rounded-lg transition-colors flex items-center gap-1"
                                >
                                    <span className="material-symbols-outlined text-[14px]">download</span> Import
                                </button>
                            </div>
                        )}

                        <button
                            onClick={handleAutoGenerateCategories}
                            className="w-full py-4 rounded-xl border border-[var(--color-surface-border)] text-slate-500 hover:text-[var(--color-text-main)]/60 dark:hover:text-white hover:bg-slate-50 dark:hover:bg-white/5 font-bold transition-colors flex items-center justify-center gap-2"
                        >
                            <span className="material-symbols-outlined text-[18px]">manage_search</span> Scan for Missing Categories
                        </button>

                    </div>
                </div>

                {/* Hard Ceiling Warning */}
                {/* Hard Ceiling Warning */}
                {isOverAllocated && (
                    <div className="mb-6 mx-auto max-w-2xl p-4 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-500/30 flex items-start gap-3 mt-8">
                        <span className="material-symbols-outlined text-red-500 mt-0.5">block</span>
                        <div>
                            <h4 className="font-bold text-red-700 dark:text-red-400">Budget Limit Exceeded</h4>
                            <p className="text-sm text-red-600 dark:text-red-300/80">
                                You have allocated <strong>{formatCurrency(grandTotalAllocated)}</strong> but only have <strong>{formatCurrency(totalIncome)}</strong> available.
                                <br />
                                Reduce allocations by <strong>{formatCurrency(Math.abs(grandLeftToBudget))}</strong> to proceed.
                            </p>
                        </div>
                    </div>
                )}

                <div className="flex justify-between items-center pt-6 border-t border-[var(--color-surface-border)] mt-8 max-md:flex-wrap max-md:gap-3">
                    <div className="flex gap-4">
                        <button onClick={() => setEditingIncome(true)} disabled={isMonthLocked(selectedMonth)} className="text-sm font-bold text-primary disabled:opacity-50">Edit Income</button>
                        <button onClick={handleReset} disabled={isMonthLocked(selectedMonth)} className="text-sm font-bold text-primary disabled:opacity-50">Change Strategy</button>
                    </div>
                    <button
                        onClick={() => {
                            if (isOverAllocated) {
                                toast.error("Please balance your budget before finishing.");
                                return;
                            }
                            void handleActivate();
                        }}
                        disabled={isOverAllocated || isSaving}
                        className={`px-8 py-3 rounded-xl font-bold flex items-center gap-2 transition-all shadow-lg ${isOverAllocated || isSaving
                            ? 'bg-[var(--color-surface-border)] text-[var(--color-text-muted)] cursor-not-allowed'
                            : 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-emerald-500/25'
                            }`}
                    >
                        {isSaving ? (
                            <>
                                <div className="size-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                Saving...
                            </>
                        ) : (
                            <>
                                <span className="material-symbols-outlined text-[18px]">check_circle</span>
                                Finish & Save Budget
                            </>
                        )}
                    </button>
                </div>
            </div>
        );
    };



    return (
        <>
            {/* Header Actions */}
            <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 md:flex md:justify-between md:gap-0 md:px-8 md:py-6 z-10 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] sticky top-0 border-b border-[var(--color-surface-border)] shadow-sm max-md:[&_.material-symbols-outlined]:inline-block max-md:[&_.material-symbols-outlined]:w-[1em] max-md:[&_.material-symbols-outlined]:shrink-0 max-md:[&_.material-symbols-outlined]:overflow-clip">
                <div className="flex items-center gap-2 text-primary">
                    <span className="material-symbols-outlined filled">savings</span>
                    <span className="font-bold text-lg text-[var(--color-text-main)]">Purple Planning</span>
                </div>

                {/* Month Picker */}
                <div className="col-span-2 row-start-2 justify-self-center md:absolute md:left-1/2 md:-translate-x-1/2 flex items-center gap-4 bg-[var(--color-background-surface)] rounded-full p-1 border border-[var(--color-surface-border)] shadow-sm">
                    <button
                        onClick={handlePrevMonth}
                        className="size-8 rounded-full flex items-center justify-center hover:bg-primary/5 dark:hover:bg-white/5 text-[var(--color-text-muted)] transition-colors"
                    >
                        <span className="material-symbols-outlined text-[20px]">chevron_left</span>
                    </button>
                    <span className="font-bold text-sm text-[var(--color-text-main)] min-w-[120px] text-center">
                        {currentMonthLabel}
                    </span>
                    <button
                        onClick={handleNextMonth}
                        className="size-8 rounded-full flex items-center justify-center hover:bg-primary/5 dark:hover:bg-white/5 text-[var(--color-text-muted)] transition-colors"
                    >
                        <span className="material-symbols-outlined text-[20px]">chevron_right</span>
                    </button>
                </div>

                <div className="flex items-center gap-3">
                    {/* Import Subscriptions Button */}
                    <button
                        onClick={handleImportSubscriptions}
                        className="flex items-center gap-2 px-3 py-2 rounded-lg bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 text-xs font-bold hover:bg-teal-500/20 transition-colors"
                        title="Import Active Subscriptions as 'Wants'"
                    >
                        <span className="material-symbols-outlined text-[16px]">link</span>
                        <span className="hidden sm:inline">Import Subs</span>
                    </button>

                    <button className="p-2 text-[var(--color-text-muted)] hover:text-primary dark:hover:text-white transition-colors relative">
                        <span className="material-symbols-outlined filled">notifications</span>
                        <span className="absolute top-2 right-2 size-2 bg-red-500 rounded-full border border-[var(--color-background-light)] dark:border-[var(--color-background-dark)]"></span>
                    </button>
                    <div className="size-8 rounded-full bg-gradient-to-tr from-primary to-purple-400 p-0.5">
                        <div className="size-full rounded-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] flex items-center justify-center text-xs font-bold">
                            TE
                        </div>
                    </div>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] scroll-smooth relative">

                {/* Wizard or Dashboard */}
                <div className="flex flex-col items-center w-full px-4 md:px-6 py-8 min-h-full">
                    {editingIncome ? renderStepTwo() : (!isMonthLocked(selectedMonth) && (setupStarted || (!budgetActive && filteredBudgets.length === 0))) ? (
                        <>
                            {renderWizardHeader()}
                            {step === 1 && renderStepOne()}
                            {step === 2 && renderStepTwo()}
                            {step === 3 && renderStepThree()}
                            {step === 4 && (
                                <div className="w-full max-w-4xl animate-fade-in text-center">
                                    <div className="size-24 rounded-full bg-green-100 dark:bg-green-900/20 text-green-600 dark:text-green-400 flex items-center justify-center mx-auto mb-6">
                                        <span className="material-symbols-outlined text-[48px]">check_circle</span>
                                    </div>
                                    <h1 className="text-4xl font-bold mb-4 text-[var(--color-text-main)]">You're All Set!</h1>
                                    <p className="text-[var(--color-text-muted)] text-lg">
                                        Your budget is ready. Track your spending and adjust as you go.
                                    </p>
                                    <div className="flex gap-4 justify-center">
                                        <button onClick={handleBack} className="text-sm font-bold text-[var(--color-text-muted)] hover:text-slate-900 dark:hover:text-white flex items-center gap-2 transition-colors px-6 py-3">
                                            Back
                                        </button>
                                        <button
                                            onClick={handleActivate}
                                            disabled={isSaving}
                                            className="bg-primary hover:bg-primary-dark text-white px-12 py-4 rounded-xl font-bold transition-all shadow-lg shadow-primary/25 hover:shadow-primary/40 text-lg flex items-center gap-3"
                                        >
                                            {isSaving && <div className="size-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                                            Go to Dashboard
                                        </button>
                                    </div>
                                </div>
                            )}
                        </>
                    ) : (
                        <>
                            {/* Empty State / Copy Option */}
                            {filteredBudgets.length === 0 && (
                                <div className="w-full max-w-2xl mb-8 p-8 border border-dashed border-[var(--color-surface-border)] rounded-2xl flex flex-col items-center justify-center text-center animate-fade-in bg-white/50 dark:bg-white/5">
                                    <div className="size-16 rounded-full bg-primary/5 dark:bg-white/5 flex items-center justify-center mb-4">
                                        <span className="material-symbols-outlined text-[var(--color-text-muted)] text-3xl">calendar_today</span>
                                    </div>
                                    <h3 className="text-xl font-bold text-[var(--color-text-main)] mb-2">No Budget for {currentMonthLabel}</h3>
                                    <p className="text-[var(--color-text-muted)] mb-6 max-w-md">
                                        Start fresh or copy your categories and limits from last month to save time.
                                    </p>
                                    <div className="flex gap-4">
                                        <button
                                            onClick={handleReset}
                                            className="px-5 py-2.5 rounded-xl border border-[var(--color-surface-border)] font-bold text-slate-700 dark:text-white hover:bg-slate-50 dark:hover:bg-white/5 transition-colors"
                                        >
                                            Start Fresh
                                        </button>
                                        <button
                                            disabled={isCopying} onClick={handleCopyLastMonth}
                                            className="px-5 py-2.5 rounded-xl bg-primary text-white font-bold hover:bg-primary-dark transition-colors shadow-lg shadow-primary/20 flex items-center gap-2"
                                        >
                                            <span className="material-symbols-outlined text-[18px]">content_copy</span>
                                            Copy Last Month
                                        </button>
                                        {globalBudgetCount > 0 && (
                                            <button
                                                onClick={() => setIsImportGlobalModalOpen(true)}
                                                className="px-5 py-2.5 rounded-xl bg-purple-500 text-white font-bold hover:bg-purple-600 transition-colors shadow-lg shadow-purple-500/20 flex items-center gap-2"
                                            >
                                                <span className="material-symbols-outlined text-[18px]">public</span>
                                                Import {globalBudgetCount} Unassigned
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}

                            {renderActiveDashboard()}
                        </>
                    )}
                </div>
            </main >

            {/* Add Budget Modal */}
            {
                isAddBudgetModalOpen && (
                    <AddBudgetModal
                        onCancel={() => {
                            setIsAddBudgetModalOpen(false);
                            setEditingBudget(undefined);
                        }}
                        onSave={(budget) => {
                            // Ensure new items get the selected month
                            return handleSaveBudget({ ...budget, month: selectedMonth });
                        }}
                        editingBudget={editingBudget}
                        initialType={pendingBudgetType}
                    />
                )
            }

            {/* Import Global Modal */}
            {isImportGlobalModalOpen && (
                <ImportGlobalBudgetsModal
                    budgets={scannedCandidates || budgets}
                    selectedMonth={selectedMonth}
                    onImport={handleImportGlobals}
                    onClose={() => {
                        setIsImportGlobalModalOpen(false);
                        setScannedCandidates(null);
                    }}
                />
            )}

            {/* Import Subscriptions Modal */}
            <ImportSubscriptionsModal
                isOpen={isImportSubsModalOpen}
                onClose={() => setIsImportSubsModalOpen(false)}
                onImport={handleConfirmImport}
                subscriptions={subscriptions}
                existingBudgets={filteredBudgets}
            />

            {/* Emergency Dip Modal */}
            {isEmergencyDipModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fade-in">
                    <div className="bg-[var(--color-background-surface)] w-full max-w-md rounded-2xl border border-amber-200 dark:border-amber-500/20 shadow-2xl overflow-hidden transform transition-all scale-100">
                        <div className="p-6 bg-gradient-to-tr from-amber-50 to-orange-50 dark:from-amber-900/20 dark:to-orange-900/20 border-b border-amber-100 dark:border-amber-500/10">
                            <h2 className="text-xl font-bold text-amber-900 dark:text-amber-100 mb-1 flex items-center gap-2">
                                <span className="material-symbols-outlined text-amber-500">warning</span>
                                Emergency Dip
                            </h2>
                            <p className="text-sm text-amber-700 dark:text-amber-200/80">
                                Access future funds for this month.
                            </p>
                        </div>

                        <div className="p-6">
                            <div className="mb-6 bg-amber-50 dark:bg-amber-900/10 p-4 rounded-xl border border-amber-100 dark:border-amber-500/20">
                                <p className="text-sm text-[var(--color-text-main)]/80 leading-relaxed">
                                    You are about to add funds to <b className="text-[var(--color-text-main)]">{currentMonthLabel}</b>.
                                    This amount will be treated as a loan and deducted from next month's rollover.
                                </p>
                            </div>

                            {/* Impact Analysis */}
                            <div className="mb-6 grid grid-cols-2 gap-3">
                                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-900/10 border border-emerald-100 dark:border-emerald-500/20">
                                    <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 uppercase mb-1">Current Month</p>
                                    <p className="text-lg font-bold text-[var(--color-text-main)]">+{formatCurrency(parseFloat(emergencyAmount) || 0)}</p>
                                </div>
                                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/10 border border-red-100 dark:border-red-500/20">
                                    <p className="text-xs font-bold text-red-600 dark:text-red-400 uppercase mb-1">
                                        {(() => {
                                            const [y, m] = selectedMonth.split('-').map(Number);
                                            const nextDate = new Date(y, m); // Month is 0-indexed in Date, but splitting '2026-01' gives m=1. Constructor takes 0-indexed.
                                            // Actually prompt logic: 2026-01 -> split -> y=2026, m=1. 
                                            // Date(2026, 1) is Feb 2026. Correct.
                                            return nextDate.toLocaleString('default', { month: 'long' });
                                        })()} Impact
                                    </p>
                                    <p className="text-lg font-bold text-red-600 dark:text-red-400">-{formatCurrency(parseFloat(emergencyAmount) || 0)}</p>
                                </div>
                            </div>

                            {/* Next Month Projection */}
                            {(() => {
                                const [y, m] = selectedMonth.split('-').map(Number);
                                // Next month index
                                const nextY = m === 12 ? y + 1 : y;
                                const nextM = m === 12 ? 1 : m + 1;

                                // Calculate projected income for next month (excluding any previous dips)
                                const projectedIncome = transactions
                                    .filter(t => {
                                        const [ty, tm] = t.date.split('-').map(Number);
                                        return t.type === 'income' && ty === nextY && tm === nextM && t.category !== 'Emergency Dip';
                                    })
                                    .reduce((sum, t) => sum + t.amount, 0);

                                if (projectedIncome > 0) {
                                    const amount = parseFloat(emergencyAmount) || 0;
                                    const totalDeduction = amount + emergencyDipAmount;

                                    return (
                                        <div className="mb-6 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-[var(--color-surface-border)]">
                                            <p className="text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">
                                                Next Month's Starting Balance
                                            </p>
                                            <div className="flex items-center justify-between">
                                                <span className="text-[var(--color-text-muted)] line-through text-sm">{formatCurrency(projectedIncome)}</span>
                                                <span className="material-symbols-outlined text-[var(--color-text-muted)] text-sm">arrow_forward</span>
                                                <span className="font-bold text-[var(--color-text-main)] text-lg">
                                                    {formatCurrency(projectedIncome - totalDeduction)}
                                                </span>
                                            </div>
                                            {emergencyDipAmount > 0 && (
                                                <p className="text-xs text-amber-600 dark:text-amber-400 mt-2 flex items-center gap-1">
                                                    <span className="material-symbols-outlined text-[12px]">info</span>
                                                    Includes {formatCurrency(emergencyDipAmount)} from previous dips.
                                                </p>
                                            )}
                                        </div>
                                    );
                                }
                                return null;
                            })()}

                            <label className="block text-xs font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-2">
                                Amount to Dip
                            </label>
                            <div className="relative mb-8">
                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-lg font-bold text-[var(--color-text-muted)]">$</span>
                                <input
                                    type="number"
                                    value={emergencyAmount}
                                    onChange={(e) => setEmergencyAmount(e.target.value)}
                                    className="w-full bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl py-4 pl-10 pr-4 text-2xl font-bold text-[var(--color-text-main)] focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none transition-colors"
                                    placeholder="0.00"
                                    autoFocus
                                />
                            </div>

                            <div className="flex gap-3">
                                <button
                                    onClick={() => {
                                        setIsEmergencyDipModalOpen(false);
                                        setEmergencyAmount('');
                                    }}
                                    className="flex-1 py-3 px-4 border border-[var(--color-surface-border)] rounded-xl font-bold text-[var(--color-text-main)]/60 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={async () => {
                                        if (isDipping) return;
                                        const amount = parseFloat(emergencyAmount);
                                        if (amount > 0) {
                                            setIsDipping(true);
                                            try {
                                                const logged = await addTransaction({
                                                    date: currentMonthLabel === 'All Time' ? getTodayLocalDateString() : `${selectedMonth}-01`,
                                                    amount: amount,
                                                    type: 'income',
                                                    category: 'Emergency Dip',
                                                    description: 'Emergency Dip (Loan from Future)'
                                                });
                                                // Keep the dialog open on failure so the
                                                // amount is not lost and can be retried.
                                                if (!logged.ok) return;
                                                toast.success(`Accessing ${formatCurrency(amount)} from future funds.`);
                                                setIsEmergencyDipModalOpen(false);
                                                setEmergencyAmount('');
                                            } finally {
                                                setIsDipping(false);
                                            }
                                        } else {
                                            toast.error("Please enter a valid amount.");
                                        }
                                    }}
                                    disabled={isDipping}
                                    className="flex-1 py-3 px-4 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-bold shadow-lg shadow-amber-500/25 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isDipping ? 'Working...' : 'Confirm Dip'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}


            {/* Delete Confirmation Modal */}
            {/* Delete Confirmation Modal */}
            <ConfirmModal
                isOpen={isDeleteModalOpen}
                onClose={() => setIsDeleteModalOpen(false)}
                onConfirm={handleConfirmDelete}
                title={deleteTitle}
                message={deleteMessage}
                confirmText={deleteTitle.includes('Closed') ? "Yes, Delete Anyway" : "Delete Budget"}
                isDestructive={true}
            />
        </>
    );
};

export default BudgetScreen;

