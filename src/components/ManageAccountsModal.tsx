import React, { useState, useEffect, useMemo } from 'react';
import { isLiabilityAccount, isLiabilityType } from '../utils/netWorth';
import { useNavigate } from 'react-router-dom';
import { useFinance } from '../context/FinanceContext';
import { Account } from '../types';
import Modal from './modals/Modal';

interface ManageAccountsModalProps {
    isOpen: boolean;
    onClose: () => void;
    initialView?: 'list' | 'add';
    allowedTypes?: Account['type'][];
    initialEditId?: string | null;
}

/**
 * An account is money you HOLD. Anything owed is a `Debt` — `DEBT_SPEC` Part 6.
 *
 * `credit_card`, `loan` and `bnpl` used to be offered here, and picking one
 * created an account PLUS a mirrored debt. That is the mirror this decision
 * retires, and this list is its last entry point: `handleEdit` already sends a
 * liability row to the Debt Manager, and the list above already renders debts
 * rather than liability accounts. So a card is created where it is managed, and
 * there is one object for it rather than two.
 */
const ACCOUNT_TYPES: { value: string; label: string; disabled?: boolean }[] = [
    { value: 'checking', label: 'Checking' },
    { value: 'savings', label: 'Savings' },
    { value: 'investment', label: 'Investment' }
];

const ManageAccountsModal: React.FC<ManageAccountsModalProps> = ({ isOpen, onClose, initialView = 'list', allowedTypes, initialEditId }) => {
    const navigate = useNavigate();
    const { accounts, addAccount, updateAccount, deleteAccount, debts } = useFinance();
    const [isAdding, setIsAdding] = useState(false);
    // In flight while an account write is awaited — see handleSubmit.
    const [isSaving, setIsSaving] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);

    // New Account State
    const [name, setName] = useState('');
    const [type, setType] = useState<Account['type']>('checking');
    const [balance, setBalance] = useState('');
    const [apr, setApr] = useState('');
    const [minPayment, setMinPayment] = useState('');
    const [dueDate, setDueDate] = useState('');

    // BNPL State
    const [frequency, setFrequency] = useState<Account['frequency']>('monthly');
    const [startDate, setStartDate] = useState('');
    const [installmentsTotal, setInstallmentsTotal] = useState('4');
    const [installmentsPaid, setInstallmentsPaid] = useState('1');

    // Merge Accounts & Debts for Display (Source of Truth Logic)
    const allAccounts = useMemo(() => {
        // 1. Assets from Accounts (exclude liabilities that should be in Debts)
        // BL-O54: shared rule — see src/utils/netWorth.ts
        const assetAccounts = accounts.filter(a => !isLiabilityAccount(a));

        // 2. Liabilities from Debts
        const liabilityAccounts = debts.map(d => {
            let icon = 'account_balance';
            let color = 'text-slate-500';

            if (d.type === 'credit_card') {
                icon = 'credit_card';
                color = 'text-purple-500';
            } else if (d.type === 'bnpl') {
                icon = 'shopping_bag';
                color = 'text-pink-500';
            } else if (d.type === 'loan' || d.type === 'mortgage') {
                icon = 'account_balance_wallet';
                color = 'text-orange-500';
            }

            return {
                id: `debt-${d.id}`, // Prefix to identify source
                name: d.name,
                type: d.type || 'loan',
                balance: -d.balance, // Negative for display consistency
                minPayment: d.minPayment,
                dueDate: d.dueDate,
                icon,
                color,
                // Pass raw debt object properties if needed
                frequency: d.frequency,
                startDate: d.startDate,
                installmentsTotal: d.installmentsTotal, // unavailable in Debt type? Check schema. Assuming parity or ignored.
                installmentsPaid: 0 // unavailable
            } as any;
        });

        return [...assetAccounts, ...liabilityAccounts];
    }, [accounts, debts]);

    // Group Accounts
    const groupedAccounts = useMemo(() => {
        // Filter first if allowedTypes is set
        const filtered = allowedTypes
            ? allAccounts.filter(a => allowedTypes.includes(a.type))
            : allAccounts;

        const groups = {
            'Cash & Investments': [] as any[],
            'Credit Cards': [] as any[],
            'BNPL Plans': [] as any[],
            'Loans & Mortgages': [] as any[]
        };

        filtered.forEach(acc => {
            if (['checking', 'savings', 'investment'].includes(acc.type)) groups['Cash & Investments'].push(acc);
            else if (acc.type === 'credit_card') groups['Credit Cards'].push(acc);
            else if (acc.type === 'bnpl') groups['BNPL Plans'].push(acc);
            else groups['Loans & Mortgages'].push(acc); // Loans, Mortgage, etc.
        });

        return groups;
    }, [allAccounts, allowedTypes]);


    // Helper to load account data into form
    const loadAccountToForm = (account: Account) => {
        setEditingId(account.id);
        setName(account.name);
        setType(account.type);
        setBalance((isLiabilityAccount(account) ? Math.abs(account.balance) : account.balance).toString());
        setApr(account.apr?.toString() || '');
        setMinPayment(account.minPayment?.toString() || '');
        setDueDate(account.dueDate?.toString() || '');

        // BNPL
        setFrequency(account.frequency || 'monthly');
        setStartDate(account.startDate || '');
        setInstallmentsTotal(account.installmentsTotal?.toString() || '4');
        setInstallmentsPaid(account.installmentsPaid?.toString() || '1');

        setIsAdding(true);
    };

    // Handle Initial View & Allowed Types
    useEffect(() => {
        if (isOpen) {
            // Priority: direct edit ID
            if (initialEditId) {
                const acc = accounts.find(a => a.id === initialEditId);
                if (acc) {
                    loadAccountToForm(acc);
                }
                // Do not execute the rest of init logic if editing
                return;
            }

            if (initialView === 'add') {
                setIsAdding(true);
            } else {
                setIsAdding(false);
            }

            // Set default type
            if (allowedTypes && allowedTypes.length > 0) {
                if (allowedTypes.includes('credit_card')) setType('credit_card');
                else setType(allowedTypes[0]);
            } else {
                setType('checking');
            }
        }
    }, [isOpen, initialView, initialEditId, accounts]);

    if (!isOpen) return null;

    // Filter Type Options
    const displayedTypes = allowedTypes
        ? ACCOUNT_TYPES.filter(t => !t.disabled && allowedTypes.includes(t.value as any))
        : ACCOUNT_TYPES;


    const handleEdit = (account: any) => {
        if (account.id.startsWith('debt-')) {
            onClose();
            void navigate('/debt');
            return;
        }
        loadAccountToForm(account);
    };

    const handleDelete = (id: string) => {
        if (confirm('Are you sure you want to delete this account?')) {
            deleteAccount(id);
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        // Awaiting the write keeps this form mounted across the round-trip, so
        // without this guard a second click creates a second account — the same
        // hazard as BL-O88. Previously resetForm() ran synchronously and hid the
        // form before anyone could click twice.
        if (isSaving) return;
        const numBalance = parseFloat(balance);
        if (!name || isNaN(numBalance)) return;

        const isLiability = isLiabilityType(type);
        // If liability, user usually enters positive number for "Owed", so we store as negative
        const finalBalance = isLiability && numBalance > 0 ? -numBalance : numBalance;

        const accountData: any = {
            name,
            type,
            balance: finalBalance,
            icon: type === 'savings' ? 'savings' :
                type === 'credit_card' ? 'credit_card' :
                    type === 'investment' ? 'trending_up' :
                        type === 'loan' ? 'account_balance_wallet' :
                            type === 'bnpl' ? 'shopping_bag' : 'account_balance',
            color: type === 'credit_card' ? 'text-red-400' :
                type === 'loan' ? 'text-orange-400' :
                    type === 'bnpl' ? 'text-pink-400' :
                        type === 'investment' ? 'text-emerald-400' : 'text-blue-400',
            apr: isLiability ? (apr ? parseFloat(apr) : 0) : undefined,
            minPayment: isLiability && minPayment ? parseFloat(minPayment) : undefined,
            dueDate: isLiability && dueDate ? parseInt(dueDate) : undefined,

            // BNPL Specifics
            frequency: type === 'bnpl' ? frequency : undefined,
            startDate: type === 'bnpl' ? startDate : undefined,
            installmentsTotal: type === 'bnpl' ? parseInt(installmentsTotal) : undefined,
            installmentsPaid: type === 'bnpl' ? parseInt(installmentsPaid) : undefined
        };

        setIsSaving(true);
        try {
            if (editingId) {
                // Bail before the reset: a refused edit used to clear the form
                // and close the modal, so whatever was typed was gone with
                // nothing saved. updateAccount has already reported why.
                if (!await updateAccount(editingId, accountData)) return;
            } else {
                // Gated for the same reason as the edit branch above: a refused
                // create used to wipe the form while the linked debt was written
                // anyway, leaving a card on the list with no account behind it.
                if (!await addAccount({
                    id: Date.now().toString(),
                    ...accountData
                })) return;
            }

            resetForm();
            if (initialView === 'add') {
                onClose();
            }
        } finally {
            setIsSaving(false);
        }
    };

    const resetForm = () => {
        setIsAdding(false);
        setEditingId(null);
        setName('');
        setBalance('');
        setApr('');
        setMinPayment('');
        setDueDate('');

        if (allowedTypes && allowedTypes.length > 0) {
            if (allowedTypes.includes('credit_card')) setType('credit_card');
            else setType(allowedTypes[0]);
        } else {
            setType('checking');
        }

        // BNPL Reset
        setFrequency('monthly');
        setStartDate('');
        setInstallmentsTotal('4');
        setInstallmentsPaid('1');
    };

    const isLiabilityTypeSelected = isLiabilityType(type);

    return (
        <Modal
            isOpen
            onClose={onClose}
            title={allowedTypes ? 'Manage Debts' : 'Manage Accounts'}
            size="md"
        >

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">

                    {/* List Accounts - Grouped Display */}
                    {!isAdding && (
                        <div className="space-y-6">
                            {allAccounts.length === 0 && (
                                <p className="text-center text-[var(--color-text-muted)] text-sm py-4">
                                    No accounts found. Add one to get started!
                                </p>
                            )}

                            {Object.entries(groupedAccounts).map(([groupTitle, items]: [string, any[]]) => (
                                items.length > 0 && (
                                    <div key={groupTitle} className="space-y-3">
                                        <h3 className="text-[11px] font-bold text-[var(--color-text-muted)] uppercase tracking-wider pl-1">
                                            {groupTitle}
                                        </h3>
                                        {items.map(acc => (
                                            <div key={acc.id} className="flex items-center justify-between p-3 rounded-xl bg-[var(--color-background-light)]/50 border border-[var(--color-surface-border)] hover:border-[var(--color-primary)]/30 transition-colors group">
                                                <div className="flex items-center gap-3">
                                                    <div className={`p-2 rounded-lg ${acc.color?.replace('text-', 'bg-') || 'bg-slate-500'}/10 ${acc.color || 'text-slate-500'}`}>
                                                        <span className="material-symbols-outlined text-[20px]">{acc.icon || 'account_balance'}</span>
                                                    </div>
                                                    <div>
                                                        <div className="text-sm font-bold text-[var(--color-text-main)]">{acc.name}</div>
                                                        <div className="text-[10px] uppercase font-bold text-[var(--color-text-muted)] flex items-center gap-1">
                                                            {acc.type.replace('_', ' ')}
                                                            {acc.type === 'bnpl' && <span className="text-[9px] bg-pink-500/10 text-pink-500 px-1 rounded">PAY LATER</span>}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-3">
                                                    <div className="text-right">
                                                        <div className={`text-sm font-bold ${acc.balance < 0 ? 'text-red-500' : 'text-[var(--color-text-main)]'}`}>
                                                            {acc.balance < 0 && !isLiabilityAccount(acc) ? '-' : ''}${Math.abs(acc.balance).toLocaleString()}{acc.type === 'credit_card' && acc.balance > 0 ? ' credit' : ''}
                                                        </div>
                                                        {acc.minPayment && (
                                                            <div className="text-[9px] text-[var(--color-text-muted)] flex flex-col items-end">
                                                                <span>Min: ${acc.minPayment}</span>
                                                                {acc.dueDate && <span>Due: {acc.dueDate}{[1, 21, 31].includes(acc.dueDate) ? 'st' : [2, 22].includes(acc.dueDate) ? 'nd' : [3, 23].includes(acc.dueDate) ? 'rd' : 'th'}</span>}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <button
                                                        onClick={() => handleEdit(acc)}
                                                        className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:text-primary hover:bg-primary/10 transition-colors"
                                                        title={acc.id.startsWith('debt-') ? "Go to Debt Manager" : "Edit Account"}
                                                    >
                                                        <span className="material-symbols-outlined text-[18px]">
                                                            {acc.id.startsWith('debt-') ? 'arrow_forward' : 'edit'}
                                                        </span>
                                                    </button>

                                                    {/* Hide Delete for Debt-derived accounts - force delete in Debt Manager */}
                                                    {!acc.id.startsWith('debt-') && (
                                                        <button
                                                            onClick={() => handleDelete(acc.id)}
                                                            className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10 transition-colors"
                                                            title="Delete Account"
                                                        >
                                                            <span className="material-symbols-outlined text-[18px]">delete</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )
                            ))}
                        </div>
                    )}

                    {/* Add/Edit Account Section */}
                    {isAdding ? (
                        <form onSubmit={handleSubmit} className="p-5 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] space-y-5 animate-in fade-in slide-in-from-top-2 shadow-sm">
                            <h3 className="text-sm font-bold text-[var(--color-text-main)] flex items-center gap-2">
                                {editingId ? 'Edit Account' : 'New Account Details'}
                                {isLiabilityTypeSelected && <span className="text-[10px] bg-red-500/10 text-red-500 px-1.5 py-0.5 rounded uppercase">Liability</span>}
                            </h3>

                            <div className="space-y-4">
                                <div className="space-y-1">
                                    <label className="text-xs font-bold text-[var(--color-text-muted)]">Account Name</label>
                                    <input
                                        autoFocus
                                        className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary/50 transition-all placeholder:text-[var(--color-text-muted)]/50"
                                        placeholder="e.g. Chase Sapphire, Klarna"
                                        value={name}
                                        onChange={e => setName(e.target.value)}
                                    />
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                    <div className="space-y-1">
                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Type</label>
                                        <div className="relative">
                                            <select
                                                className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary appearance-none"
                                                value={type}
                                                onChange={e => setType(e.target.value as any)}
                                            >
                                                {displayedTypes.map(t => (
                                                    <option key={t.value} value={t.value} disabled={t.disabled}>{t.label}</option>
                                                ))}
                                            </select>
                                            <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--color-text-muted)]">
                                                <span className="material-symbols-outlined text-[18px]">expand_more</span>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="space-y-1">
                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Current Balance</label>
                                        <div className="relative">
                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] text-sm">$</span>
                                            <input
                                                type="number"
                                                className="w-full pl-6 pr-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary placeholder:text-[var(--color-text-muted)]/50"
                                                placeholder="0.00"
                                                step="0.01"
                                                value={balance}
                                                onChange={e => setBalance(e.target.value)}
                                            />
                                        </div>
                                    </div>
                                </div>

                                {isLiabilityTypeSelected && (
                                    <div className="pt-2 border-t border-[var(--color-surface-border)] animate-in slide-in-from-top-2 fade-in">
                                        <div className="flex items-center gap-2 mb-3">
                                            <span className="material-symbols-outlined text-red-400 text-[16px]">payments</span>
                                            <span className="text-xs font-bold text-[var(--color-text-main)]">Repayment Details</span>
                                            <span className="text-[10px] text-[var(--color-text-muted)] ml-auto">Used for Payoff Plan</span>
                                        </div>

                                        <div className="grid grid-cols-2 gap-4">
                                            {/* Common: Min Payment */}
                                            <div className="space-y-1">
                                                <label className="text-xs font-bold text-[var(--color-text-muted)]">{type === 'bnpl' ? 'Installment Amount' : 'Min Payment'}</label>
                                                <div className="relative">
                                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] text-sm">$</span>
                                                    <input
                                                        type="number"
                                                        className="w-full pl-6 pr-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary placeholder:text-[var(--color-text-muted)]/50"
                                                        placeholder="25.00"
                                                        value={minPayment}
                                                        onChange={e => setMinPayment(e.target.value)}
                                                    />
                                                </div>
                                            </div>

                                            {/* BNPL Specifics vs Standard Liability */}
                                            {type === 'bnpl' ? (
                                                <>
                                                    <div className="space-y-1">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Frequency</label>
                                                        <select
                                                            className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary"
                                                            value={frequency}
                                                            onChange={e => setFrequency(e.target.value as any)}
                                                        >
                                                            <option value="monthly">Monthly</option>
                                                            <option value="bi-weekly">Bi-Weekly (Every 2 Weeks)</option>
                                                            <option value="weekly">Weekly</option>
                                                        </select>
                                                    </div>

                                                    <div className="space-y-1 col-span-2">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Next Payment Date</label>
                                                        <input
                                                            type="date"
                                                            className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary"
                                                            value={startDate}
                                                            onChange={e => setStartDate(e.target.value)}
                                                        />
                                                    </div>

                                                    <div className="space-y-1">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Paid So Far</label>
                                                        <input
                                                            type="number"
                                                            className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary"
                                                            value={installmentsPaid}
                                                            onChange={e => setInstallmentsPaid(e.target.value)}
                                                        />
                                                    </div>

                                                    <div className="space-y-1">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Total Installments</label>
                                                        <input
                                                            type="number"
                                                            className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary"
                                                            value={installmentsTotal}
                                                            onChange={e => setInstallmentsTotal(e.target.value)}
                                                        />
                                                    </div>
                                                </>
                                            ) : (
                                                <>
                                                    <div className="space-y-1">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">APR (%)</label>
                                                        <input
                                                            type="number"
                                                            className="w-full px-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary placeholder:text-[var(--color-text-muted)]/50"
                                                            placeholder="24.99"
                                                            value={apr}
                                                            onChange={e => setApr(e.target.value)}
                                                        />
                                                    </div>
                                                    <div className="space-y-1 col-span-2">
                                                        <label className="text-xs font-bold text-[var(--color-text-muted)]">Payment Due Day (1-31)</label>
                                                        <div className="relative">
                                                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] text-[12px] material-symbols-outlined">calendar_today</span>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                max="31"
                                                                className="w-full pl-9 pr-3 py-2.5 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-lg text-sm text-[var(--color-text-main)] focus:outline-none focus:border-primary placeholder:text-[var(--color-text-muted)]/50"
                                                                placeholder="e.g. 15"
                                                                value={dueDate}
                                                                onChange={e => {
                                                                    const val = parseInt(e.target.value);
                                                                    if (e.target.value === '' || (val >= 1 && val <= 31)) {
                                                                        setDueDate(e.target.value);
                                                                    }
                                                                }}
                                                            />
                                                        </div>
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                        <p className="text-[10px] text-[var(--color-text-muted)] mt-2 italic flex items-center gap-1">
                                            <span className="material-symbols-outlined text-[12px] text-primary">info</span>
                                            We'll automatically add this to your monthly budget.
                                        </p>
                                    </div>
                                )}
                            </div>

                            <div className="flex gap-2 pt-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (initialView === 'add') {
                                            onClose();
                                        } else {
                                            resetForm();
                                        }
                                    }}
                                    className="flex-1 px-4 py-2.5 rounded-lg border border-[var(--color-surface-border)] text-xs font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] transition-colors"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={isSaving}
                                    className="flex-1 px-4 py-2.5 rounded-lg bg-primary text-white text-xs font-bold hover:bg-primary-dark transition-colors shadow-lg shadow-primary/20 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isSaving ? 'Saving…' : (editingId ? 'Update Account' : 'Save Account')}
                                    <span className="material-symbols-outlined text-[16px]">check</span>
                                </button>
                            </div>
                        </form>
                    ) : (
                        <div className="space-y-4">
                            {!isAdding && (
                                <button
                                    onClick={() => setIsAdding(true)}
                                    className="w-full py-4 rounded-xl border border-dashed border-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:text-primary hover:border-primary hover:bg-primary/5 transition-all text-sm font-bold flex items-center justify-center gap-2 group"
                                >
                                    <span className="material-symbols-outlined group-hover:scale-110 transition-transform">add_circle</span>
                                    Add New Account
                                </button>
                            )}
                        </div>
                    )}
                </div>
        </Modal>
    );
};

export default ManageAccountsModal;
