import React, { useState, useEffect, useRef } from 'react';
import { X, CreditCard, Home, ShoppingBag, Wallet, ArrowLeft, GraduationCap } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { Debt, BNPLPlan, BNPLInstallment, Account } from '../types';
import { addMonths, addDays, getTodayLocalDateString } from '../utils/dateUtils';
import { toFormInstallments, toStoredInstallments, InstallmentFormRow } from '../utils/bnplPlanForm';
import { BnplPlanEditError } from '../utils/bnplPlanEdit';
import { amortiseBnpl, BnplFrequency } from '../utils/bnplAmortisation';
import toast from 'react-hot-toast';
import Modal from './modals/Modal';


interface AddDebtModalProps {
    isOpen: boolean;
    onClose: () => void;
    editingDebt?: Debt | null;
    initialAccountId?: string | null;
    initialProviderId?: string;
    editingPlan?: { providerId: string; plan: BNPLPlan } | null;
}

type DebtType = 'credit_card' | 'loan' | 'bnpl' | 'mortgage' | 'student_loan' | 'other';
type Step = 'select_type' | 'standard_form' | 'bnpl_provider' | 'bnpl_plan';

const AddDebtModal: React.FC<AddDebtModalProps> = ({ isOpen, onClose, editingDebt, initialAccountId, initialProviderId, editingPlan }) => {
    const { debts, addDebt, updateDebt, editDebt, addBNPLPlan, updateBNPLPlan, allBNPLPlans } = useFinance();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const debtCommandId = useRef(crypto.randomUUID());
    const planCommandId = useRef(crypto.randomUUID());
    const correctionCommand = useRef({ intent: '', id: '' });

    // Step tracking
    const [step, setStep] = useState<Step>('select_type');
    const [selectedType, setSelectedType] = useState<DebtType | null>(null);

    // Standard debt form
    const [name, setName] = useState('');
    const [balance, setBalance] = useState('');
    const [rate, setRate] = useState('');
    const [minPayment, setMinPayment] = useState('');
    const [creditLimit, setCreditLimit] = useState('');
    const [dueDate, setDueDate] = useState('15');
    const [debtFrequency, setDebtFrequency] = useState<'monthly' | 'weekly' | 'bi-weekly'>('monthly');
    const [debtStartDate, setDebtStartDate] = useState('');
    const [category, setCategory] = useState<string>('Credit Cards'); // Added category

    // BNPL Provider form
    const [providerName, setProviderName] = useState('');
    const [providerCreditLimit, setProviderCreditLimit] = useState('');
    const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);

    // BNPL Plan form
    const [merchant, setMerchant] = useState('');
    const [totalAmount, setTotalAmount] = useState('');
    const [installmentCount, setInstallmentCount] = useState('4');
    const [frequency, setFrequency] = useState<'bi-weekly' | 'weekly' | 'monthly'>('bi-weekly');
    const [startDate, setStartDate] = useState(getTodayLocalDateString());
    const [planApr, setPlanApr] = useState('0');
    // Flexible installments state (ported from AddBNPLModal).
    //
    // BL-O106: `status` and `paidDate` are part of this state, not just of the
    // stored plan. They used to be dropped on the way in and hard-coded to
    // 'pending' on the way out, so saving an edit un-paid every installment.
    // The two mappings live in `utils/bnplPlanForm` so the round trip can be
    // unit-tested; the row shape comes from there too.
    const [installments, setInstallments] = useState<InstallmentFormRow[]>([]);
    const [isManualInstallments, setIsManualInstallments] = useState(false);

    // Student Loan form
    const [slDisbursementDate, setSlDisbursementDate] = useState(getTodayLocalDateString());
    const [slGraduationDate, setSlGraduationDate] = useState<string>(''); // Updated type and default
    const [slStatus, setSlStatus] = useState<'in_school' | 'grace' | 'repayment'>('in_school');
    const [slOriginationFee, setSlOriginationFee] = useState('');
    const [slOriginalPrincipal, setSlOriginalPrincipal] = useState('');

    // General Loan form (newly added states)
    const [loanProvider, setLoanProvider] = useState<string>('');
    const [loanStatus, setLoanStatus] = useState<'in-school' | 'deferred' | 'repayment'>('repayment');

    // Get existing BNPL providers
    const bnplProviders = debts.filter(d => d.type === 'bnpl');

    // Check if we're in edit mode
    const isEditMode = !!editingDebt;

    // Pre-fill form when editing
    useEffect(() => {
        if (isOpen) {
            // Handle Initial Provider Selection
            if (initialProviderId) {
                setSelectedType('bnpl');
                handleSelectExistingProvider(initialProviderId);
            }

            // Handle Editing Debt
            if (editingDebt) {
                setName(editingDebt.name);
                setBalance(String(editingDebt.balance));
                setRate(String(editingDebt.rate));
                setMinPayment(String(editingDebt.minPayment));
                setCreditLimit(editingDebt.creditLimit ? String(editingDebt.creditLimit) : '');
                setDueDate(editingDebt.dueDate ? String(editingDebt.dueDate) : '15');
                setDebtFrequency(editingDebt.frequency || 'monthly');
                setDebtStartDate(editingDebt.startDate || '');
                setSelectedType(editingDebt.type || 'credit_card');

                if (editingDebt.type === 'bnpl') {
                    setStep('bnpl_provider');
                    setProviderName(editingDebt.name);
                    setProviderCreditLimit(editingDebt.creditLimit ? String(editingDebt.creditLimit) : '');
                } else {
                    setStep('standard_form');
                }

                // Pre-fill Student Loan details
                if (editingDebt.studentLoanDetails) {
                    setSlDisbursementDate(editingDebt.studentLoanDetails.disbursementDate);
                    setSlGraduationDate(editingDebt.studentLoanDetails.graduationDate || '');
                    setSlStatus(editingDebt.studentLoanDetails.status);
                    setSlOriginationFee(editingDebt.studentLoanDetails.originationFee ? String(editingDebt.studentLoanDetails.originationFee) : '');
                    setSlOriginalPrincipal(editingDebt.studentLoanDetails.originalPrincipal ? String(editingDebt.studentLoanDetails.originalPrincipal) : '');
                }
            }

            // Handle Editing BNPL Plan
            if (editingPlan) {
                setSelectedType('bnpl');
                setSelectedProviderId(editingPlan.providerId);
                setMerchant(editingPlan.plan.merchant);
                // Spec C6: the form's "Total Amount" field is the PURCHASE
                // PRICE — it is what `amortiseBnpl` is handed as principal. On
                // an interest-bearing plan `plan.totalAmount` is the total of
                // the payments instead, so loading it here would feed the
                // interest back in as principal: a re-save would drop
                // `principalAmount` (and with it the card's interest figure),
                // and any regeneration would amortise 15% on top of the 15%
                // already there, compounding on every edit.
                setTotalAmount(String(editingPlan.plan.principalAmount ?? editingPlan.plan.totalAmount));
                setInstallmentCount(String(editingPlan.plan.installments.length));
                setFrequency(editingPlan.plan.frequency || 'bi-weekly');
                setStartDate(editingPlan.plan.startDate || getTodayLocalDateString());
                setPlanApr(String(editingPlan.plan.apr || 0));

                // Load existing installments.
                //
                // BL-O106: `status` and `paidDate` come along. Without them the
                // form had no idea which installments were already paid, and
                // handlePlanSubmit rebuilt the whole array as 'pending'.
                setInstallments(toFormInstallments(editingPlan.plan.installments));
                setIsManualInstallments(true); // Don't auto-regenerate immediately
                setStep('bnpl_plan');
            }
        }
    }, [editingDebt, editingPlan, initialProviderId, isOpen]);

    const resetForm = () => {
        debtCommandId.current = crypto.randomUUID();
        planCommandId.current = crypto.randomUUID();
        correctionCommand.current = { intent: '', id: '' };
        setStep('select_type');
        setSelectedType(null);
        setName('');
        setBalance('');
        setRate('');
        setMinPayment('');
        setCreditLimit('');
        setDueDate('15');
        setDebtFrequency('monthly');
        setDebtStartDate('');
        setProviderName('');
        setProviderCreditLimit('');
        setSelectedProviderId(null);
        setMerchant('');
        setTotalAmount('');
        setInstallmentCount('4');
        setFrequency('bi-weekly');
        setStartDate(getTodayLocalDateString());
        // ... existing reset logic
        setPlanApr('0');
        setInstallments([]);
        setIsManualInstallments(false);
        setSlDisbursementDate(getTodayLocalDateString());
        setSlGraduationDate('');
        setSlStatus('in_school');
        setSlOriginationFee('');
        setSlOriginalPrincipal('');
        setLoanProvider(''); // Reset new loan states
        setLoanStatus('repayment'); // Reset new loan states
        setCategory('Credit Cards'); // Reset new category state
    };

    const handleClose = () => {
        resetForm();
        onClose();
    };

    // Generate installments when plan details change
    const generateInstallments = () => {
        if (isManualInstallments) return; // Don't overwrite if user is editing manually needed? 
        // Actually, logic from BNPLModal overwrites unless we check specific conditions, 
        // but here we want to allow auto-calc until user touches individual rows?
        // For simplicity, we regenerate if key fields change, unless we are in "edit mode" for a plan and haven't touched parameters?
        // Let's stick to simple regeneration for now, but respect edits if we built a "locked" flag.

        // Better logic: Always regenerate based on current params. User edits update state. 
        // If params change, we regenerate.

        const count = parseInt(installmentCount) || 4;
        const total = parseFloat(totalAmount) || 0;

        // BL-O118 / spec C6: `apr` was collected here, written to the plan, and
        // read by nothing — so a 15% Affirm plan was scheduled as four equal
        // slices of the sticker price and cost the user nothing in the model.
        // `amortiseBnpl` is the even split when apr is 0 (there is a test
        // pinning that), so the zero-rate path is unchanged.
        const schedule = amortiseBnpl(total, parseFloat(planApr) || 0, count, frequency as BnplFrequency);

        const newInstallments = [];
        for (let i = 0; i < count; i++) {
            // Stay in local-date space end to end. The previous form parsed
            // YYYY-MM-DD with `new Date()` (UTC), mutated with setDate()
            // (local), then formatted with toISOString() (UTC). Those two UTC
            // conversions only cancel while the offset holds, so every
            // weekly/bi-weekly date after a DST change came out a day early.
            let dueDate: string;
            if (frequency === 'bi-weekly') {
                dueDate = addDays(startDate, i * 14);
            } else if (frequency === 'weekly') {
                dueDate = addDays(startDate, i * 7);
            } else {
                // Monthly
                dueDate = addMonths(startDate, i);
            }

            newInstallments.push({
                id: crypto.randomUUID(), // Temp ID
                amount: (schedule.amounts[i] ?? 0).toFixed(2),
                dueDate,
                status: 'pending' as const
            });
        }
        setInstallments(newInstallments);
    };

    // Spec C6: what the schedule on screen actually adds up to, and how much of
    // that is interest. Read off the generated rows so the preview cannot drift
    // from the schedule the user is looking at.
    const planPayablePreview = Math.round(
        installments.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0) * 100
    ) / 100;
    const planInterestPreview = Math.round(
        (planPayablePreview - (parseFloat(totalAmount) || 0)) * 100
    ) / 100;

    const handleInstallmentChange = (idx: number, field: 'amount' | 'dueDate', value: string) => {
        // BL-O106: a paid installment is settled history — its amount is what
        // the cascade already subtracted from the plan's remainingBalance, and
        // its date is what the linked transaction carries. Editing either here
        // would put the two out of step with no way back. The inputs are
        // disabled for paid rows; this is the guard behind them.
        if (installments[idx]?.status === 'paid') return;

        setIsManualInstallments(true); // Lock auto-generation
        const updated = [...installments];
        if (field === 'amount') updated[idx].amount = value;
        if (field === 'dueDate') updated[idx].dueDate = value;
        setInstallments(updated);
    };

    React.useEffect(() => {
        // Only auto-generate if we are not editing an existing plan's loaded installments 
        // OR if the user changes parameters (which implies they want recalculation)
        // Check if we just loaded an editingPlan (handled in other useEffect)

        if (step === 'bnpl_plan' && totalAmount && installmentCount && !isManualInstallments) {
            generateInstallments();
        }
        // If parameters change, we might want to reset manual flag? 
        // For now, let's say if Total Amount changes, we MUST regenerate.
        // planApr is in here because it now changes the AMOUNTS, not just a
        // stored field — before C6 it was inert and its absence cost nothing.
    }, [totalAmount, installmentCount, frequency, startDate, step, planApr]);

    // Reset manual flag if total amount changes (user assumes re-calc)
    useEffect(() => {
        if (!editingPlan) {
            setIsManualInstallments(false);
        }
    }, [totalAmount]);

    const handleTypeSelect = (type: DebtType) => {
        setSelectedType(type);
        if (type === 'bnpl') {
            setStep('bnpl_provider');
        } else {
            setStep('standard_form');
        }
    };

    const handleStandardSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {

            const typedBalance = Math.round(parseFloat(balance) * 100) / 100;
            // Everything but the balance. A new debt gets the typed balance; an
            // edit sends it only through the checked correction below (BL-O142).
            const debtData = {
                name,
                rate: Math.round((parseFloat(rate) || 0) * 100) / 100,
                minPayment: minPayment === '' ? 25 : Math.round(parseFloat(minPayment) * 100) / 100,
                type: selectedType || 'other',
                dueDate: parseInt(dueDate) || 15,
                frequency: debtFrequency,
                startDate: debtStartDate || undefined,
                creditLimit: creditLimit ? Math.round(parseFloat(creditLimit) * 100) / 100 : undefined,
                studentLoanDetails: selectedType === 'student_loan' ? {
                    disbursementDate: slDisbursementDate,
                    graduationDate: slGraduationDate || undefined,
                    status: slStatus,
                    originationFee: slOriginationFee ? parseFloat(slOriginationFee) : undefined,
                    originalPrincipal: slOriginalPrincipal ? parseFloat(slOriginalPrincipal) : typedBalance
                } : undefined
            };

            if (isEditMode && editingDebt) {
                // BL-O142. The form used to send the balance it loaded on every
                // save, so a rename could undo a payment or interest that landed
                // while it was open. Now an unchanged field sends no balance, and
                // a changed one goes through the checked correction, which refuses
                // if the stored balance moved since this form loaded.
                const balanceChanged = Math.round(typedBalance * 100) !== Math.round(editingDebt.balance * 100);
                let correction: { balance: number; commandId: string } | null = null;
                if (balanceChanged) {
                    const intent = JSON.stringify([editingDebt.id, typedBalance, editingDebt.balance]);
                    if (correctionCommand.current.intent !== intent) correctionCommand.current = { intent, id: crypto.randomUUID() };
                    correction = { balance: typedBalance, commandId: correctionCommand.current.id };
                }
                // `editDebt` checks everything before it writes, saves the details
                // without touching `lastInterestDate` (the form has no such field,
                // and its copy can be older than the stored one), and runs the
                // correction last, which restarts a student loan's interest clock.
                if (!await editDebt(editingDebt, debtData, correction)) return;
                toast.success(`${name} updated successfully!`);
            } else {
                // Add new debt
                const newDebt: Debt = {
                    id: debtCommandId.current,
                    balance: typedBalance,
                    ...debtData,
                };
                if (!await addDebt(newDebt)) return;
                toast.success(`${name} added successfully!`);
            }
            handleClose();
        } finally { setIsSubmitting(false); }
    };

    const handleProviderSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {

            if (editingDebt?.type === 'bnpl') {
                if (await updateDebt(editingDebt.id, { name: providerName, creditLimit: providerCreditLimit ? parseFloat(providerCreditLimit) : 0 })) {
                    toast.success(`${providerName} updated successfully!`);
                    handleClose();
                }
                return;
            }

            const newProviderId = debtCommandId.current;

            // Create new BNPL provider
            const newProvider: Debt = {
                id: newProviderId,
                name: providerName,
                balance: 0,
                rate: 0,
                minPayment: 0,
                type: 'bnpl',
                creditLimit: providerCreditLimit ? parseFloat(providerCreditLimit) : undefined,
                bnplPlans: [],
            };

            if (!await addDebt(newProvider)) return;
            toast.success(`${providerName} provider added!`);

            // Use the new provider ID directly to add a plan
            setSelectedProviderId(newProviderId);
            setStep('bnpl_plan');
        } finally { setIsSubmitting(false); }
    };

    const handleSelectExistingProvider = (providerId: string) => {
        setSelectedProviderId(providerId);
        setStep('bnpl_plan');
    };

    const handlePlanSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSubmitting) return;

        if (!selectedProviderId) {
            toast.error('Please select a provider first');
            return;
        }

        const total = parseFloat(totalAmount);

        // BL-O106: keep each row's own id, status and paidDate.
        //
        // This used to mint `inst-${Date.now()}-${idx}` for every row and set
        // them all 'pending'. Two separate losses on one Save: paid
        // installments became payable again (and were re-counted into the
        // provider's minPayment by onBNPLPlanWrite, while remainingBalance was
        // deliberately preserved — so the plan owed less than it advertised as
        // due), and the new ids orphaned the `linkedInstallmentId` on every
        // transaction already logged against them.
        const planInstallments: BNPLInstallment[] = toStoredInstallments(installments);

        // Spec C6. On an interest-bearing plan the plan's `totalAmount` is the
        // total of the PAYMENTS, not the price of the item, and this is not a
        // cosmetic choice: `onTransactionWrite` decrements `remainingBalance` by
        // each payment as it is made, so the opening figure has to be the sum of
        // those payments or the plan can never land on zero. The purchase price
        // survives as `principalAmount`, which is what lets the card show how
        // much of the plan is interest. At 0% the two are the same number and
        // `principalAmount` is left off entirely.
        const scheduledTotal = planInstallments.reduce((sum, i) => sum + (i.amount || 0), 0);
        const payable = Math.round(scheduledTotal * 100) / 100;
        const hasInterest = payable > total + 0.005;

        const newPlan: BNPLPlan = {
            id: editingPlan?.plan.id || planCommandId.current,
            merchant,
            totalAmount: payable,
            remainingBalance: editingPlan ? editingPlan.plan.remainingBalance : payable,
            installments: planInstallments,
            frequency,
            startDate,
            // Same clobber-on-save shape as the installments above: a stored
            // status is preserved, and only a genuinely new plan starts active.
            status: editingPlan ? (editingPlan.plan.status || 'active') : 'active',
            // BL-O122: `userId: 'temp'` used to sit here, commented "Will be
            // overwritten by context". addBNPLPlan does overwrite it; the EDIT
            // path (updateBNPLPlan → updateDoc) did not, so saving an edit wrote
            // the literal string 'temp' onto the plan and it fell out of the
            // collection-group query (`where userId == uid`) — vanishing from
            // the dashboard, the calendar, the obligations card and
            // Safe-to-Spend, while still sitting in the subcollection.
            // The uid is the context's to stamp, so this no longer sends one.
            apr: parseFloat(planApr) || 0,
            ...(hasInterest ? { principalAmount: total } : {}),
        };

        setIsSubmitting(true);
        try {
            if (editingPlan) {
                // UPDATE Existing Plan
                await updateBNPLPlan(
                    editingPlan.plan.id,
                    selectedProviderId,
                    newPlan,
                    selectedProviderId // Assuming no provider change for now
                );
                toast.success(`${merchant} plan updated!`);
            } else {
                // ADD New Plan
                if (!await addBNPLPlan(selectedProviderId, newPlan)) return;
                // toast is handled in context
            }
            handleClose();
        } catch (error) {
            console.error(error);
            // B3 (BL-O143): an edit the app refuses says why. The form stays open.
            toast.error(error instanceof BnplPlanEditError ? error.message : "Failed to save plan");
        } finally { setIsSubmitting(false); }
    };

    if (!isOpen) return null;

    return (
        <Modal
            isOpen
            busy={isSubmitting}
            onClose={handleClose}
            title={
                step === 'select_type' ? 'Add Debt'
                    : step === 'bnpl_provider' ? 'Add BNPL Provider'
                        : step === 'bnpl_plan' ? (editingPlan ? 'Edit BNPL Plan' : 'Add BNPL Plan')
                            : (isEditMode ? 'Edit Debt' : 'Add Debt')
            }
            size="lg"
            // Multi-step form with unsaved input; only deliberate dismissal.
            closeOnBackdrop={false}
            header={
                <div className="flex items-center gap-3">
                    {step !== 'select_type' && !isEditMode && !editingPlan && (
                        <button
                            type="button"
                            aria-label="Back"
                            onClick={() => step === 'bnpl_plan' ? setStep('bnpl_provider') : setStep('select_type')}
                            className="p-2 hover:bg-[var(--color-surface-border)] rounded-full transition-colors"
                        >
                            <ArrowLeft size={18} className="text-[var(--color-text-muted)]" />
                        </button>
                    )}
                    <h2 className="text-xl font-bold text-[var(--color-text-main)]">
                        {step === 'select_type' && 'Add Debt'}
                        {step === 'standard_form' && (isEditMode ? `Edit ${selectedType?.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}` : `Add ${selectedType?.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}`)}
                        {step === 'bnpl_provider' && 'Add BNPL Provider'}
                        {step === 'bnpl_plan' && (editingPlan ? 'Edit BNPL Plan' : 'Add BNPL Plan')}
                    </h2>
                </div>
            }
        >
                <div>
                    {/* Step 1: Select Type */}
                    {step === 'select_type' && (
                        <div className="grid grid-cols-2 gap-4">
                            <button
                                onClick={() => handleTypeSelect('credit_card')}
                                className="p-6 rounded-2xl border border-[var(--color-surface-border)] hover:border-purple-500 hover:bg-purple-500/5 transition-all text-left group"
                            >
                                <div className="p-3 rounded-xl bg-purple-500/10 w-fit mb-3 group-hover:bg-purple-500/20 transition-colors">
                                    <CreditCard size={24} className="text-purple-500" />
                                </div>
                                <h3 className="font-bold text-[var(--color-text-main)]">Credit Card</h3>
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">Revolving credit with APR</p>
                            </button>

                            <button
                                onClick={() => handleTypeSelect('loan')}
                                className="p-6 rounded-2xl border border-[var(--color-surface-border)] hover:border-orange-500 hover:bg-orange-500/5 transition-all text-left group"
                            >
                                <div className="p-3 rounded-xl bg-orange-500/10 w-fit mb-3 group-hover:bg-orange-500/20 transition-colors">
                                    <Wallet size={24} className="text-orange-500" />
                                </div>
                                <h3 className="font-bold text-[var(--color-text-main)]">Loan</h3>
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">Personal, auto, student</p>
                            </button>

                            <button
                                onClick={() => handleTypeSelect('bnpl')}
                                className="p-6 rounded-2xl border border-[var(--color-surface-border)] hover:border-pink-500 hover:bg-pink-500/5 transition-all text-left group"
                            >
                                <div className="p-3 rounded-xl bg-pink-500/10 w-fit mb-3 group-hover:bg-pink-500/20 transition-colors">
                                    <ShoppingBag size={24} className="text-pink-500" />
                                </div>
                                <h3 className="font-bold text-[var(--color-text-main)]">Buy Now Pay Later</h3>
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">Affirm, Klarna, Afterpay</p>
                            </button>

                            <button
                                onClick={() => handleTypeSelect('mortgage')}
                                className="p-6 rounded-2xl border border-[var(--color-surface-border)] hover:border-emerald-500 hover:bg-emerald-500/5 transition-all text-left group"
                            >
                                <div className="p-3 rounded-xl bg-emerald-500/10 w-fit mb-3 group-hover:bg-emerald-500/20 transition-colors">
                                    <Home size={24} className="text-emerald-500" />
                                </div>
                                <h3 className="font-bold text-[var(--color-text-main)]">Mortgage</h3>
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">Home loan payments</p>
                            </button>

                            <button
                                onClick={() => handleTypeSelect('student_loan')}
                                className="p-6 rounded-2xl border border-[var(--color-surface-border)] hover:border-blue-500 hover:bg-blue-500/5 transition-all text-left group"
                            >
                                <div className="p-3 rounded-xl bg-blue-500/10 w-fit mb-3 group-hover:bg-blue-500/20 transition-colors">
                                    <GraduationCap size={24} className="text-blue-500" />
                                </div>
                                <h3 className="font-bold text-[var(--color-text-main)]">Student Loan</h3>
                                <p className="text-xs text-[var(--color-text-muted)] mt-1">Deferred income & liability</p>
                            </button>
                        </div>
                    )}

                    {/* Step 2a: Standard Debt Form */}
                    {step === 'standard_form' && (
                        <form onSubmit={handleStandardSubmit} className="space-y-4">
                            <fieldset disabled={isSubmitting} className="contents">
                            <div>
                                <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Name</label>
                                <input
                                    type="text"
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder="e.g., Chase Sapphire"
                                    required
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Balance{selectedType === 'credit_card' ? ' (negative means credit)' : ''}</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={balance}
                                            onChange={(e) => setBalance(e.target.value)}
                                            placeholder="0.00"
                                            required
                                            className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">APR %</label>
                                    <input
                                        type="number"
                                        step="0.01"
                                        value={rate}
                                        onChange={(e) => setRate(e.target.value)}
                                        placeholder="24.99"
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Minimum per payment</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={minPayment}
                                            onChange={(e) => setMinPayment(e.target.value)}
                                            placeholder="25"
                                            className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Monthly due day</label>
                                    <select
                                        value={dueDate}
                                        disabled={debtFrequency !== 'monthly' || isSubmitting}
                                        onChange={(e) => setDueDate(e.target.value)}
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    >
                                        {Array.from({ length: 31 }, (_, i) => i + 1).map(d => {
                                            const suffix = d === 1 || d === 21 || d === 31 ? 'st' : d === 2 || d === 22 ? 'nd' : d === 3 || d === 23 ? 'rd' : 'th';
                                            const note = d > 28 ? ' *' : '';
                                            return <option key={d} value={d}>{d}{suffix}{note}</option>;
                                        })}
                                    </select>
                                    <p className="text-[10px] text-[var(--color-text-muted)] mt-1">* Uses last day of month for shorter months</p>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <label className="text-xs font-bold text-[var(--color-text-muted)]">Payment frequency
                                    <select aria-label="Payment frequency" disabled={isSubmitting} value={debtFrequency} onChange={e => setDebtFrequency(e.target.value as typeof debtFrequency)}
                                        className="block w-full mt-2 p-3 rounded-xl border bg-[var(--color-background-light)]">
                                        <option value="monthly">Monthly</option><option value="weekly">Weekly</option><option value="bi-weekly">Every two weeks</option>
                                    </select>
                                </label>
                                {debtFrequency !== 'monthly' && <label className="text-xs font-bold text-[var(--color-text-muted)]">First payment date
                                    <input aria-label="First payment date" type="date" required disabled={isSubmitting} value={debtStartDate} onChange={e => setDebtStartDate(e.target.value)}
                                        className="block w-full mt-2 p-3 rounded-xl border bg-[var(--color-background-light)]" />
                                </label>}
                            </div>
                            <p className="text-xs text-[var(--color-text-muted)]">The minimum applies to each scheduled payment. A payoff target is a separate monthly total.</p>
                            {(selectedType === 'credit_card') && (
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Credit Limit (Optional)</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={creditLimit}
                                            onChange={(e) => setCreditLimit(e.target.value)}
                                            placeholder="5000"
                                            className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                        />
                                    </div>
                                </div>
                            )}

                            {selectedType === 'student_loan' && (
                                <div className="space-y-4 pt-4 border-t border-[var(--color-surface-border)]">
                                    <h4 className="text-sm font-bold text-blue-500 uppercase">Student Loan Details</h4>

                                    <div className="grid grid-cols-2 gap-4 mb-4">
                                        <div>
                                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Disbursement Date</label>
                                            <input
                                                type="date"
                                                value={slDisbursementDate}
                                                onChange={(e) => setSlDisbursementDate(e.target.value)}
                                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Original Principal</label>
                                            <div className="relative">
                                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                                <input
                                                    type="number"
                                                    value={slOriginalPrincipal}
                                                    onChange={(e) => setSlOriginalPrincipal(e.target.value)}
                                                    placeholder="Same as Balance"
                                                    className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                                />
                                            </div>
                                            <p className="text-[10px] text-[var(--color-text-muted)] mt-1">Leave empty if same as current</p>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-4 mb-4">
                                        <div>
                                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Graduation Date</label>
                                            <input
                                                type="date"
                                                value={slGraduationDate}
                                                onChange={(e) => setSlGraduationDate(e.target.value)}
                                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                            />
                                            <p className="text-[10px] text-[var(--color-text-muted)] mt-1">When status switches to Repayment</p>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Status</label>
                                            <select
                                                value={slStatus}
                                                onChange={(e) => {
                                                    const newStatus = e.target.value as any;
                                                    setSlStatus(newStatus);
                                                    // Auto-set min payment to 0 for deferred statuses
                                                    if (newStatus === 'in_school' || newStatus === 'grace') {
                                                        setMinPayment('0');
                                                    }
                                                }}
                                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                            >
                                                <option value="in_school">In School</option>
                                                <option value="grace">Grace Period</option>
                                                <option value="repayment">Repayment</option>
                                            </select>

                                            {/* Status Helper Text */}
                                            <div className="mt-2 text-[10px] text-[var(--color-text-muted)] bg-[var(--color-background-surface)] p-2 rounded-lg border border-[var(--color-surface-border)]">
                                                {slStatus === 'in_school' && (
                                                    <div className="flex gap-1.5">
                                                        <span className="material-symbols-outlined text-[14px] text-blue-500">school</span>
                                                        <span><strong>In School:</strong> No payments required while enrolled. Interest typically still accrues.</span>
                                                    </div>
                                                )}
                                                {slStatus === 'grace' && (
                                                    <div className="flex gap-1.5">
                                                        <span className="material-symbols-outlined text-[14px] text-amber-500">hourglass_top</span>
                                                        <span><strong>Grace Period:</strong> Temporary break after leaving school (usually 6 months). No payments required yet.</span>
                                                    </div>
                                                )}
                                                {slStatus === 'repayment' && (
                                                    <div className="flex gap-1.5">
                                                        <span className="material-symbols-outlined text-[14px] text-emerald-500">payments</span>
                                                        <span><strong>Repayment:</strong> Regular monthly payments are now due.</span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Origination Fee</label>
                                            <div className="relative">
                                                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                                <input
                                                    type="number"
                                                    value={slOriginationFee}
                                                    onChange={(e) => setSlOriginationFee(e.target.value)}
                                                    placeholder="0.00"
                                                    className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            <button
                                type="submit"
                                className="w-full py-3 rounded-xl bg-primary hover:bg-primary-dark text-white font-bold transition-colors mt-6"
                            >
                                {/* H8 (BL-O151): an edit saves an existing debt. */}
                                {isEditMode ? 'Save Changes' : `Add ${selectedType?.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}`}
                            </button>
                            </fieldset>
                        </form>
                    )}

                    {/* Step 2b: BNPL Provider Selection/Creation */}
                    {step === 'bnpl_provider' && (
                        <div className="space-y-6">
                            {/* Existing Providers */}
                            {bnplProviders.length > 0 && (
                                <div>
                                    <h3 className="text-sm font-bold text-[var(--color-text-muted)] mb-3 uppercase">Select Existing Provider</h3>
                                    <div className="space-y-2">
                                        {bnplProviders.map(provider => (
                                            <button
                                                key={provider.id}
                                                onClick={() => handleSelectExistingProvider(provider.id)}
                                                className="w-full p-4 rounded-xl border border-[var(--color-surface-border)] hover:border-pink-500 hover:bg-pink-500/5 transition-all flex justify-between items-center text-left"
                                            >
                                                <div className="flex items-center gap-3">
                                                    <div className="p-2 rounded-lg bg-pink-500/10">
                                                        <ShoppingBag size={18} className="text-pink-500" />
                                                    </div>
                                                    <div>
                                                        <span className="font-bold text-[var(--color-text-main)]">{provider.name}</span>
                                                        {/* BL-O124: same dead legacy array as the Dashboard tile —
                                                            every provider on the subcollection advertised "0 active
                                                            plans" in the picker you use to add a plan to it. */}
                                                        <p className="text-xs text-[var(--color-text-muted)]">
                                                            {allBNPLPlans.filter(p => p.debtId === provider.id).length} active plans
                                                        </p>
                                                    </div>
                                                </div>
                                                <span className="text-pink-500 text-sm font-bold">Add Plan →</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Divider */}
                            {bnplProviders.length > 0 && (
                                <div className="flex items-center gap-4">
                                    <div className="flex-1 h-px bg-[var(--color-surface-border)]"></div>
                                    <span className="text-xs text-[var(--color-text-muted)] font-bold">OR</span>
                                    <div className="flex-1 h-px bg-[var(--color-surface-border)]"></div>
                                </div>
                            )}

                            {/* New Provider Form */}
                            <form onSubmit={handleProviderSubmit} className="space-y-4">
                                <fieldset disabled={isSubmitting} className="contents">
                                <h3 className="text-sm font-bold text-[var(--color-text-muted)] uppercase">Create New Provider</h3>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Provider Name</label>
                                    <input
                                        type="text"
                                        value={providerName}
                                        onChange={(e) => setProviderName(e.target.value)}
                                        placeholder="e.g., Affirm, Klarna, Afterpay"
                                        required
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Total Credit Limit (Optional)</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={providerCreditLimit}
                                            onChange={(e) => setProviderCreditLimit(e.target.value)}
                                            placeholder="5000"
                                            className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                        />
                                    </div>
                                </div>
                                <button
                                    type="submit"
                                    className="w-full py-3 rounded-xl bg-pink-500 hover:bg-pink-600 text-white font-bold transition-colors"
                                >
                                    {editingDebt?.type === 'bnpl' ? 'Save Provider' : 'Create Provider'}
                                </button>
                                </fieldset>
                            </form>
                        </div>
                    )}

                    {/* Step 3: BNPL Plan Form */}
                    {step === 'bnpl_plan' && (
                        <form onSubmit={handlePlanSubmit} className="space-y-4">
                            <fieldset disabled={isSubmitting} className="contents">
                            <div>
                                <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Merchant / Store</label>
                                <input
                                    type="text"
                                    value={merchant}
                                    onChange={(e) => setMerchant(e.target.value)}
                                    placeholder="e.g., Amazon, Nike"
                                    required
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                />
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Total Amount</label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                                        <input
                                            type="number"
                                            value={totalAmount}
                                            onChange={(e) => setTotalAmount(e.target.value)}
                                            placeholder="499.00"
                                            required
                                            className="w-full pl-8 pr-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase"># of Payments</label>
                                    <input
                                        type="number"
                                        value={installmentCount}
                                        onChange={(e) => setInstallmentCount(e.target.value)}
                                        placeholder="4"
                                        min="1"
                                        max="24"
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Frequency</label>
                                    <select
                                        value={frequency}
                                        onChange={(e) => setFrequency(e.target.value as any)}
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    >
                                        <option value="bi-weekly">Bi-weekly</option>
                                        <option value="weekly">Weekly</option>
                                        <option value="monthly">Monthly</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">First Payment</label>
                                    <input
                                        type="date"
                                        value={startDate}
                                        onChange={(e) => setStartDate(e.target.value)}
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    />
                                </div>
                            </div>

                            {/*
                              * Spec C6. There was no APR input on this form at
                              * all — `planApr` could only ever be set by loading
                              * an existing plan, so `apr` was write-only state
                              * that nothing could put a value into and nothing
                              * read. The amortisation is unreachable without it.
                              */}
                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">
                                        APR % <span className="normal-case font-medium opacity-60">(0 for pay-in-4)</span>
                                    </label>
                                    <input
                                        type="number"
                                        value={planApr}
                                        onChange={(e) => setPlanApr(e.target.value)}
                                        placeholder="0"
                                        min="0"
                                        max="100"
                                        step="0.01"
                                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                    />
                                </div>
                                {/* What the rate actually costs, before saving.
                                    Derived from the schedule below rather than
                                    recomputed, so the two cannot disagree. */}
                                {planInterestPreview > 0 && (
                                    <div className="flex flex-col justify-end pb-1">
                                        <div className="text-xs font-bold text-amber-600 dark:text-amber-400">
                                            +${planInterestPreview.toFixed(2)} interest
                                        </div>
                                        <div className="text-[10px] text-[var(--color-text-muted)]">
                                            ${(parseFloat(totalAmount) || 0).toFixed(2)} item · ${planPayablePreview.toFixed(2)} total
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Installment Preview */}
                            {/* Editable Installment Preview */}
                            {installments.length > 0 && (
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-[var(--color-text-muted)] uppercase tracking-wider">
                                        Payment Schedule (Editable)
                                    </label>
                                    {installments.some(i => i.status === 'paid') && (
                                        <p className="text-[10px] text-[var(--color-text-muted)]">
                                            Paid installments are locked — edit the remaining ones only.
                                        </p>
                                    )}
                                    <div className="max-h-40 overflow-y-auto space-y-2 pr-2 custom-scrollbar bg-[var(--color-background-light)]/50 p-2 rounded-xl border border-[var(--color-surface-border)]">
                                        {installments.map((inst, idx) => {
                                            // BL-O106: a paid row is history. It is shown, so the
                                            // schedule still reads as a whole, but it cannot be
                                            // edited away — its amount is what the cascade already
                                            // took off remainingBalance, and its date is what the
                                            // linked transaction carries.
                                            const isPaid = inst.status === 'paid';
                                            const inputClass = isPaid
                                                ? 'bg-[var(--color-background-light)] border-[var(--color-surface-border)] text-[var(--color-text-muted)] cursor-not-allowed'
                                                : 'bg-[var(--color-background-surface)] border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-pink-500 focus:outline-none';

                                            return (
                                                <div key={inst.id} className="flex gap-2 items-center">
                                                    <div className="w-6 text-[10px] font-bold text-[var(--color-text-muted)] text-center">#{idx + 1}</div>
                                                    <input
                                                        type="date"
                                                        value={inst.dueDate}
                                                        disabled={isPaid}
                                                        onChange={e => handleInstallmentChange(idx, 'dueDate', e.target.value)}
                                                        className={`w-28 px-2 py-1.5 border rounded-lg text-xs font-bold ${inputClass}`}
                                                    />
                                                    <div className="relative flex-1">
                                                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] text-[var(--color-text-muted)]">$</span>
                                                        <input
                                                            type="number"
                                                            value={inst.amount}
                                                            disabled={isPaid}
                                                            onChange={e => handleInstallmentChange(idx, 'amount', e.target.value)}
                                                            className={`w-full pl-5 pr-2 py-1.5 border rounded-lg text-xs font-bold text-right ${inputClass}`}
                                                        />
                                                    </div>
                                                    <div className="w-12 shrink-0 text-center">
                                                        {isPaid && (
                                                            <span
                                                                className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[9px] font-bold uppercase tracking-wide"
                                                                title={inst.paidDate ? `Paid ${inst.paidDate}` : 'Paid'}
                                                            >
                                                                Paid
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* Total Sum Validation */}
                                    <div className="flex justify-between items-center px-2">
                                        <span className="text-xs font-bold text-[var(--color-text-muted)]">Total:</span>
                                        {(() => {
                                            const sum = installments.reduce((acc, i) => acc + (parseFloat(i.amount) || 0), 0);
                                            const target = parseFloat(totalAmount) || 0;
                                            const diff = Math.round((sum - target) * 100) / 100;
                                            const isMatch = Math.abs(diff) < 0.01;
                                            const exceeds = diff > 0;

                                            return (
                                                <div className="flex items-center gap-2">
                                                    <span className={`text-xs font-bold ${isMatch ? 'text-emerald-500' : exceeds ? 'text-red-500' : 'text-amber-500'}`}>
                                                        ${sum.toFixed(2)}
                                                    </span>
                                                    {!isMatch && (
                                                        <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${exceeds ? 'bg-red-100 text-red-600 dark:bg-red-500/10' : 'bg-amber-100 text-amber-600 dark:bg-amber-500/10'}`}>
                                                            {exceeds ? `+ $${diff.toFixed(2)}` : ` - $${Math.abs(diff).toFixed(2)}`}
                                                        </span>
                                                    )}
                                                </div>
                                            );
                                        })()}
                                    </div>
                                </div>
                            )}

                            <button
                                type="submit"
                                className="w-full py-3 rounded-xl bg-pink-500 hover:bg-pink-600 text-white font-bold transition-colors mt-4"
                            >
                                {editingPlan ? 'Update Plan' : 'Add Plan'}
                            </button>
                            </fieldset>
                        </form>
                    )}
                </div>
        </Modal>
    );
};

export default AddDebtModal;
