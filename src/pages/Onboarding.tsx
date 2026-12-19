import React, { useState } from 'react';
import { formatLocalDateString } from '../utils/dateUtils';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '../context/FinanceContext';
import { useAuth } from '../context/AuthContext';
import { Check, ChevronRight, Shield, Lock, Wallet, Home, Plane, TrendingUp, AlertCircle, Sparkles, User, ArrowRight, Plus, Trash2, CreditCard } from 'lucide-react';
import type { Account, Goal } from '../types';
import { isLiabilityType } from '../utils/netWorth';
import { buildCardPayload, type CorrectionField, type SaveFailure, saveFailureLabels, saveFailureReason, saveItemProblemMessage } from '../utils/onboardingSave';
import { typedAccountStep } from '../utils/onboardingTypedAccount';

const correctionLabels: Record<CorrectionField, string> = {
    name: 'name',
    balance: 'balance',
    apr: 'interest rate',
    limit: 'credit limit'
};

const accountKind = (type: Account['type']) => isLiabilityType(type) ? 'card' : 'account';

type OnboardingAccount = Account & { originalName: string };

const Onboarding: React.FC = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const { addGoal, addAccount, addDebt, completeOnboarding } = useFinance();
    const [step, setStep] = useState(1); // 1: Name, 2: Add Accounts, 3: Goals, 4: Success
    const totalSteps = 4;

    // State
    const [name, setName] = useState('');
    const [accounts, setAccounts] = useState<OnboardingAccount[]>([]);
    const [newAccount, setNewAccount] = useState({ name: '', type: 'checking', balance: '', apr: '', limit: '' });
    const [balanceHasBadInput, setBalanceHasBadInput] = useState(false);
    const [accountProblem, setAccountProblem] = useState('');
    const [selectedGoal, setSelectedGoal] = useState<string | null>(null);
    const [goalId] = useState(() => crypto.randomUUID());

    // Handlers
    const addFormAccount = (accountName: string) => {
        const type = newAccount.type as Account['type'];
        const account: OnboardingAccount = {
            id: Date.now().toString(),
            name: accountName,
            originalName: accountName,
            type: type,
            balance: parseFloat(newAccount.balance),
            icon: type === 'credit_card' ? 'credit_card' : type === 'savings' ? 'savings' : 'account_balance',
            color: type === 'credit_card' ? 'text-yellow-400' : type === 'savings' ? 'text-emerald-400' : 'text-blue-400',
            apr: newAccount.apr ? parseFloat(newAccount.apr) : undefined,
            limit: newAccount.limit ? parseFloat(newAccount.limit) : undefined
        };

        setAccounts(previous => [...previous, account]);
        setNewAccount({ name: '', type: 'checking', balance: '', apr: '', limit: '' });
        setBalanceHasBadInput(false);
    };

    const handleAddAccount = () => {
        setAccountProblem('');
        if (!newAccount.name || !newAccount.balance) return;
        addFormAccount(newAccount.name);
    };

    const changeAccountForm = (field: keyof typeof newAccount, value: string) => {
        setNewAccount(previous => ({ ...previous, [field]: value }));
        setAccountProblem('');
    };

    const removeAccount = (id: string) => {
        setAccounts(accounts.filter(a => a.id !== id));
    };

    const handleGoalSelection = (goalId: string) => {
        setSelectedGoal(goalId);
    };

    const [isFinishing, setIsFinishing] = useState(false);
    const [saveProblem, setSaveProblem] = useState('');
    const [saveFailures, setSaveFailures] = useState<SaveFailure[]>([]);
    const [correctionText, setCorrectionText] = useState<Record<string, string>>({});
    const failureLabels = saveFailureLabels(saveFailures);

    const correctAccount = (failure: SaveFailure, field: CorrectionField, key: string, text: string) => {
        setCorrectionText(previous => ({ ...previous, [key]: text }));
        const value = text.trim() === '' ? NaN : Number(text);
        const optionalValue = (field === 'apr' || field === 'limit') && text.trim() === '' ? undefined : value;
        const change = field === 'name' ? { name: text } : { [field]: optionalValue };
        setAccounts(previous => previous.map(account =>
            account.id === failure.id && accountKind(account.type) === failure.kind ? { ...account, ...change } : account
        ));
    };

    const finalizeAndExit = async () => {
        setIsFinishing(true);
        setSaveProblem('');
        let failureMessage = 'We could not save your name.';
        try {
            // 1. Save Name to Firestore (not localStorage)
            if (user) {
                const { setDoc, doc } = await import('firebase/firestore');
                const { updateProfile } = await import('firebase/auth');
                const { db } = await import('../config/firebase');

                // Sync name to Firestore Preferences
                await setDoc(doc(db, 'users', user.uid, 'settings', 'preferences'), {
                    userName: name
                }, { merge: true });

                // Sync name to Firebase Auth (for Sidebar cache)
                await updateProfile(user, { displayName: name });
            }
            failureMessage = 'We could not finish setup.';

            // BL-O127: cards go to the Debt Manager. Keep results in form order.
            const results = await Promise.all(accounts.map(async ({ originalName, ...account }): Promise<SaveFailure & { ok: boolean }> => {
                const kind = accountKind(account.type);
                const card = kind === 'card' ? buildCardPayload(account) : null;
                const ok = card ? await addDebt(card) : await addAccount(account);
                const reason = ok ? null : saveFailureReason(kind, card ?? account);
                return { label: account.name || originalName, id: account.id, kind, ok, ...reason };
            }));

            // 3. Create Goal based on selection
            if (selectedGoal) {
                const newGoalBase = {
                    id: goalId,
                    savedAmount: 0,
                    monthlyContribution: 0
                };

                // Default target date: 1 year from now for short-term, 5 years for long-term
                const oneYearFromNow = new Date();
                oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);
                const fiveYearsFromNow = new Date();
                fiveYearsFromNow.setFullYear(fiveYearsFromNow.getFullYear() + 5);

                let goal: Goal | undefined;
                switch (selectedGoal) {
                    case 'debt':
                        goal = { ...newGoalBase, name: 'Debt Payoff', targetAmount: 5000, type: 'short-term', color: '#ef4444', icon: 'trending_down', deadline: formatLocalDateString(oneYearFromNow) };
                        break;
                    case 'home':
                        goal = { ...newGoalBase, name: 'New Home Fund', targetAmount: 50000, type: 'long-term', color: '#3b82f6', icon: 'home', deadline: formatLocalDateString(fiveYearsFromNow) };
                        break;
                    case 'vacation':
                        goal = { ...newGoalBase, name: 'Dream Vacation', targetAmount: 5000, type: 'short-term', color: '#10b981', icon: 'flight', deadline: formatLocalDateString(oneYearFromNow) };
                        break;
                    case 'wealth':
                        goal = { ...newGoalBase, name: 'Investment Portfolio', targetAmount: 100000, type: 'long-term', color: '#f59e0b', icon: 'account_balance', deadline: formatLocalDateString(fiveYearsFromNow) };
                        break;
                }
                if (goal) results.push({ label: goal.name, id: goal.id, kind: 'goal', ok: await addGoal(goal) });
            }

            const failed = results.filter(result => !result.ok);
            setSaveFailures(failed);
            if (failed.length > 0) {
                setSaveProblem(saveItemProblemMessage(failed, results.some(result => result.ok)));
                setIsFinishing(false);
                return;
            }

            // 4. Mark onboarding as complete (context update)
            await completeOnboarding();

            // Navigation will happen automatically via ProtectedRoute once state updates, 
            // but explicit navigation is safer.
            void navigate('/dashboard');
        } catch (error) {
            console.error("Onboarding finalization failed", error);
            setSaveProblem(`${failureMessage} Press Go to Dashboard to try again.`);
            setIsFinishing(false);
        }
    };

    const nextStep = () => setStep(prev => Math.min(prev + 1, totalSteps));

    const continueFromAccounts = () => {
        if (balanceHasBadInput) {
            setAccountProblem('Enter the balance as a number, or clear the boxes.');
            return;
        }
        const decision = typedAccountStep(newAccount);
        if (decision.action === 'refuse') {
            setAccountProblem(decision.message);
            return;
        }
        if (decision.action === 'add') addFormAccount(newAccount.name.trim());
        nextStep();
    };

    return (
        <div className="font-display min-h-screen bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] text-[var(--color-text-main)] flex flex-col items-center justify-center p-6 relative overflow-hidden">

            {/* Background Ambience */}
            <div className="absolute top-[-20%] right-[-10%] w-[600px] h-[600px] rounded-full bg-primary/10 blur-[100px] pointer-events-none"></div>
            <div className="absolute bottom-[-10%] left-[-10%] w-[500px] h-[500px] rounded-full bg-blue-500/10 blur-[100px] pointer-events-none"></div>

            {/* Header / Progress */}
            <div className="w-full max-w-2xl mb-12 flex justify-between items-center relative z-10">
                <div className="flex items-center gap-2">
                    <div className="size-8 flex items-center justify-center rounded-lg bg-gradient-to-br from-primary to-purple-400 text-white shadow-lg shadow-primary/20">
                        <span className="material-symbols-outlined text-[20px] font-medium">savings</span>
                    </div>
                    <span className="font-bold text-lg tracking-tight text-[var(--color-text-main)]">Purple Planning</span>
                </div>

                <div className="flex gap-2">
                    {Array.from({ length: totalSteps }).map((_, i) => (
                        <div
                            key={i}
                            className={`h-1.5 rounded-full transition-all duration-500 ${i + 1 <= step ? 'w-8 bg-primary shadow-sm shadow-primary/50' : 'w-2 bg-slate-200 dark:bg-white/10'}`}
                        ></div>
                    ))}
                </div>
            </div>

            {/* Main Content Card */}
            <div className="w-full max-w-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-3xl p-8 md:p-12 shadow-2xl shadow-slate-200/50 dark:shadow-black/50 relative z-10 backdrop-blur-xl transition-all duration-300">

                {/* STEP 1: WELCOME & NAME */}
                {step === 1 && (
                    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                        <div className="text-center mb-10">
                            <div className="inline-flex items-center justify-center p-3 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 text-indigo-500 mb-6">
                                <User size={32} />
                            </div>
                            <h2 className="text-3xl font-bold mb-3 text-[var(--color-text-main)]">Let's get to know you</h2>
                            <p className="text-[var(--color-text-muted)] max-w-md mx-auto">
                                We'll use this to personalize your financial dashboard.
                            </p>
                        </div>

                        <div className="mb-8">
                            <label className="block text-xs font-bold uppercase text-[var(--color-text-muted)] mb-2">First Name</label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Alex"
                                className="w-full h-14 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] px-5 text-lg font-bold text-[var(--color-text-main)] focus:border-primary outline-none transition-all placeholder:font-normal placeholder:text-[var(--color-text-muted)]/50"
                                autoFocus
                                onKeyDown={(e) => e.key === 'Enter' && name && nextStep()}
                            />
                        </div>

                        <button
                            onClick={nextStep}
                            disabled={!name.trim()}
                            className="w-full py-4 bg-primary hover:bg-primary-dark disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl font-bold text-sm shadow-lg shadow-primary/25 transition-all flex items-center justify-center gap-2"
                        >
                            Next Step <ArrowRight size={18} />
                        </button>
                    </div>
                )}

                {/* STEP 2: MANUAL ACCOUNTS */}
                {step === 2 && (
                    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                        <div className="text-center mb-10">
                            <div className="inline-flex items-center justify-center p-3 rounded-2xl bg-blue-50 dark:bg-blue-500/10 text-blue-500 mb-6">
                                <Wallet size={32} />
                            </div>
                            <h2 className="text-3xl font-bold mb-3 text-[var(--color-text-main)]">Add your Accounts</h2>
                            <p className="text-[var(--color-text-muted)] max-w-md mx-auto">
                                Enter your bank accounts and credit cards to track your net worth.
                            </p>
                        </div>

                        {/* Add Account Form */}
                        <div className="p-4 bg-[var(--color-background-light)] rounded-2xl mb-6 border border-[var(--color-surface-border)]">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                                <div className="md:col-span-2">
                                    <label className="text-xs font-bold uppercase text-[var(--color-text-muted)] mb-1 block">Account Name</label>
                                    <input
                                        type="text"
                                        placeholder="e.g. Chase Sapphire"
                                        value={newAccount.name}
                                        onChange={e => changeAccountForm('name', e.target.value)}
                                        className="w-full bg-[var(--color-background-surface)] rounded-lg px-4 py-2 text-sm font-bold border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold uppercase text-[var(--color-text-muted)] mb-1 block">Type</label>
                                    <select
                                        value={newAccount.type}
                                        onChange={e => changeAccountForm('type', e.target.value)}
                                        className="w-full bg-[var(--color-background-surface)] rounded-lg px-2 py-2 text-sm font-bold border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                    >
                                        <option value="checking">Checking</option>
                                        <option value="savings">Savings</option>
                                        <option value="credit_card">Credit Card</option>
                                        <option value="investment">Investment</option>
                                    </select>
                                </div>
                                <div className="">
                                    <label className="text-xs font-bold uppercase text-[var(--color-text-muted)] mb-1 block">Balance</label>
                                    {/* An unfinished number can leave the DOM value unchanged, so track validity on input. */}
                                    <input
                                        type="number"
                                        placeholder="0.00"
                                        value={newAccount.balance}
                                        onInput={e => {
                                            setBalanceHasBadInput(e.currentTarget.validity.badInput);
                                            setAccountProblem('');
                                        }}
                                        onChange={e => changeAccountForm('balance', e.target.value)}
                                        className="w-full bg-[var(--color-background-surface)] rounded-lg px-4 py-2 text-sm font-bold border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                    />
                                </div>
                                {newAccount.type === 'credit_card' && (
                                    <>
                                        <div>
                                            <label className="text-xs font-bold uppercase text-[var(--color-text-muted)] mb-1 block">APR (%)</label>
                                            <input
                                                type="number"
                                                placeholder="e.g. 24.99"
                                                value={newAccount.apr}
                                                onChange={e => changeAccountForm('apr', e.target.value)}
                                                className="w-full bg-[var(--color-background-surface)] rounded-lg px-4 py-2 text-sm font-bold border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                            />
                                        </div>
                                        <div>
                                            <label className="text-xs font-bold uppercase text-[var(--color-text-muted)] mb-1 block">Credit Limit</label>
                                            <input
                                                type="number"
                                                placeholder="e.g. 10000"
                                                value={newAccount.limit}
                                                onChange={e => changeAccountForm('limit', e.target.value)}
                                                className="w-full bg-[var(--color-background-surface)] rounded-lg px-4 py-2 text-sm font-bold border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                            />
                                        </div>
                                        {/* BL-O127. Says where the card actually lands, so the Debt
                                            Manager is not a surprise. */}
                                        <p className="sm:col-span-2 text-xs text-[var(--color-text-muted)]">
                                            Cards are saved to your Debt Manager, where you can set the
                                            minimum payment and due date and see a payoff plan.
                                        </p>
                                    </>
                                )}
                            </div>

                            <div className="flex justify-end mt-4">
                                <button
                                    onClick={handleAddAccount}
                                    disabled={!newAccount.name || !newAccount.balance}
                                    className="px-6 py-2.5 bg-primary text-white rounded-lg font-bold text-sm hover:bg-primary-dark disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center gap-2"
                                >
                                    <Plus size={16} /> Add Account
                                </button>
                            </div>
                        </div>

                        {/* List of Accounts */}
                        <div className="space-y-3 mb-8 max-h-48 overflow-y-auto custom-scrollbar">
                            {accounts.length === 0 && (
                                <div className="text-center py-4 text-[var(--color-text-muted)] text-sm font-medium">
                                    No accounts added yet.
                                </div>
                            )}
                            {accounts.map(acc => (
                                <div key={acc.id} className="flex justify-between items-center p-3 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] animate-in slide-in-from-bottom-2">
                                    <div className="flex items-center gap-3">
                                        <div className={`p-2 rounded-lg ${acc.type === 'credit_card' ? 'bg-yellow-500/10 text-yellow-500' : acc.type === 'savings' ? 'bg-emerald-500/10 text-emerald-500' : 'bg-blue-500/10 text-blue-500'}`}>
                                            {acc.type === 'credit_card' ? <CreditCard size={18} /> : acc.type === 'savings' ? <User size={18} /> : <Home size={18} />}
                                        </div>
                                        <div>
                                            <div className="font-bold text-sm text-[var(--color-text-main)]">{acc.name}</div>
                                            <div className="text-[10px] uppercase font-bold text-[var(--color-text-muted)] flex gap-2">
                                                {acc.type.replace('_', ' ')}
                                                {acc.apr && <span className="text-red-400">• {acc.apr}% APR</span>}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-4">
                                        <div className={`font-bold ${acc.type === 'credit_card' ? 'text-red-500' : 'text-[var(--color-text-main)]'}`}>
                                            {acc.type === 'credit_card' && '-'}${Math.abs(acc.balance).toLocaleString()}
                                        </div>
                                        <button onClick={() => removeAccount(acc.id)} className="text-slate-300 hover:text-red-500 transition-colors">
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {accountProblem && (
                            <p role="alert" className="mb-3 wrap-anywhere text-sm font-medium text-red-700 dark:text-red-300">
                                {accountProblem}
                            </p>
                        )}
                        <div className="flex flex-col gap-3">
                            <button
                                onClick={continueFromAccounts}
                                className="w-full py-4 bg-primary hover:bg-primary-dark text-white rounded-xl font-bold text-sm shadow-lg shadow-primary/25 transition-all"
                            >
                                {accounts.length > 0 ? `Continue (${accounts.length} Accounts)` : 'Continue'}
                            </button>

                            <button
                                onClick={nextStep}
                                className="w-full py-3 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] font-bold text-xs hover:bg-[var(--color-background-light)] rounded-xl transition-all"
                            >
                                Skip for now
                            </button>
                        </div>
                    </div>
                )}

                {/* STEP 3: GOALS */}
                {step === 3 && (
                    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                        <div className="text-center mb-10">
                            <div className="inline-flex items-center justify-center p-3 rounded-2xl bg-purple-50 dark:bg-purple-500/10 text-purple-500 mb-6">
                                <TrendingUp size={32} />
                            </div>
                            <h2 className="text-3xl font-bold mb-3 text-[var(--color-text-main)]">What's your main focus?</h2>
                            <p className="text-[var(--color-text-muted)] max-w-md mx-auto">
                                Pick a primary goal to start your journey. You can add more later.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
                            {[
                                { id: 'debt', label: 'Pay off Debt', icon: AlertCircle, color: 'text-red-500' },
                                { id: 'home', label: 'Buy a Home', icon: Home, color: 'text-blue-500' },
                                { id: 'vacation', label: 'Plan a Trip', icon: Plane, color: 'text-emerald-500' },
                                { id: 'wealth', label: 'Build Wealth', icon: Sparkles, color: 'text-amber-500' },
                            ].map((goal) => (
                                <button
                                    key={goal.id}
                                    onClick={() => handleGoalSelection(goal.id)}
                                    className={`p-4 rounded-xl border text-left transition-all ${selectedGoal === goal.id ? 'bg-primary/5 border-primary shadow-[0_0_0_1px_rgba(124,58,237,1)]' : 'bg-transparent border-[var(--color-surface-border)] hover:border-slate-300 dark:hover:border-white/20'}`}
                                >
                                    <div className={`mb-3 ${goal.color}`}>
                                        <goal.icon size={24} />
                                    </div>
                                    <div className="font-bold text-sm text-[var(--color-text-main)]">{goal.label}</div>
                                </button>
                            ))}
                        </div>

                        <button
                            onClick={() => { if (selectedGoal) nextStep(); }}
                            disabled={!selectedGoal}
                            className="w-full py-4 bg-primary disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary-dark text-white rounded-xl font-bold text-sm shadow-lg shadow-primary/25 transition-all"
                        >
                            Set Goal & Continue
                        </button>
                    </div>
                )}

                {/* STEP 4: SUCCESS */}
                {step === 4 && (
                    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 text-center">
                        <div className="inline-flex relative mb-8">
                            <div className="absolute inset-0 bg-primary blur-[40px] opacity-40"></div>
                            <div className="relative size-24 bg-gradient-to-br from-primary to-purple-400 rounded-3xl flex items-center justify-center text-white shadow-xl shadow-primary/30">
                                <span className="material-symbols-outlined text-[48px]">auto_awesome</span>
                            </div>
                        </div>

                        <h2 className="text-4xl font-bold mb-4 bg-clip-text text-[var(--color-text-main)]">You're all set, {name}!</h2>
                        <p className="text-[var(--color-text-muted)] max-w-md mx-auto mb-10 text-lg">
                            We've customized your dashboard based on your goals. Let's make it happen.
                        </p>

                        {saveProblem && (
                            <p role="alert" className="mb-6 wrap-anywhere text-sm font-medium text-red-700 dark:text-red-300">
                                {saveProblem}
                            </p>
                        )}

                        {saveFailures.map((failure, index) => {
                            const { field } = failure;
                            if (!field) return null;
                            const account = accounts.find(item => item.id === failure.id && accountKind(item.type) === failure.kind);
                            if (!account) return null;

                            const key = `${failure.kind}-${failure.id}-${field}`;
                            const label = `Corrected ${correctionLabels[field]} for ${failureLabels[index]}`;
                            const current = account[field];
                            const initialValue = typeof current === 'string' || Number.isFinite(current) ? String(current) : '';
                            return (
                                <label key={key} className="mb-4 block min-w-0 text-left text-sm font-medium wrap-anywhere">
                                    {label}
                                    <input
                                        type={field === 'name' ? 'text' : 'number'}
                                        step={field === 'name' ? undefined : 'any'}
                                        placeholder={label}
                                        value={correctionText[key] ?? initialValue}
                                        onChange={e => correctAccount(failure, field, key, e.target.value)}
                                        disabled={isFinishing}
                                        className="mt-1 min-w-0 w-full max-w-full overflow-x-auto bg-[var(--color-background-surface)] rounded-lg px-4 py-2 border border-[var(--color-surface-border)] outline-none focus:border-primary text-[var(--color-text-main)]"
                                    />
                                </label>
                            );
                        })}

                        <button
                            onClick={finalizeAndExit}
                            disabled={isFinishing}
                            className="w-full py-4 bg-slate-900 dark:bg-white dark:text-slate-900 text-white rounded-xl font-bold text-sm shadow-lg hover:shadow-xl hover:scale-[1.02] transition-all disabled:opacity-70 disabled:cursor-not-allowed disabled:hover:scale-100 flex items-center justify-center gap-2"
                        >
                            {isFinishing ? (
                                <>
                                    <span className="size-4 border-2 border-current border-t-transparent rounded-full animate-spin"></span>
                                    Finalizing Setup...
                                </>
                            ) : (
                                'Go to Dashboard'
                            )}
                        </button>
                    </div>
                )}

            </div>

            <div className="mt-8 text-center">
                <p className="text-[10px] text-[var(--color-text-muted)] font-medium">© 2024 Purple Planning. Secure & Encrypted.</p>
            </div>

        </div>
    );
};

export default Onboarding;
