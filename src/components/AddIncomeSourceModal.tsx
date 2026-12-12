import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { IncomeSource } from '../types';
import Modal from './modals/Modal';

interface AddIncomeSourceModalProps {
    editingSource: IncomeSource | null;
    onSave: (data: Omit<IncomeSource, 'id' | 'receivedThisMonth' | 'lastReceived'>) => Promise<boolean>;
    onCancel: () => void;
}

// BL-O81: `daily` and `one-time` were missing, though both `IncomeSource` and
// incomeSourceSchema have always allowed them. A source stored as either rendered
// here with NO option selected. Added rather than narrowing the schema, which
// would have made existing rows fail validation on save. Nothing computes with
// this value — Income.tsx uses it for the frequency label only — so the six
// options are display-safe.
const FREQUENCY_OPTIONS = [
    { value: 'monthly', label: 'Monthly' },
    { value: 'biweekly', label: 'Bi-weekly' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'daily', label: 'Daily' },
    { value: 'variable', label: 'Variable' },
    { value: 'one-time', label: 'One-time' }
];

const ICON_OPTIONS = [
    'payments', 'account_balance', 'work', 'business_center',
    'store', 'shopping_bag', 'credit_card', 'attach_money'
];

const COLOR_OPTIONS = [
    { value: 'text-purple-500', label: 'Purple', bg: 'bg-purple-500' },
    { value: 'text-blue-500', label: 'Blue', bg: 'bg-blue-500' },
    { value: 'text-emerald-500', label: 'Green', bg: 'bg-emerald-500' },
    { value: 'text-orange-500', label: 'Orange', bg: 'bg-orange-500' },
    { value: 'text-pink-500', label: 'Pink', bg: 'bg-pink-500' },
    { value: 'text-yellow-500', label: 'Yellow', bg: 'bg-yellow-500' }
];

const AddIncomeSourceModal: React.FC<AddIncomeSourceModalProps> = ({ editingSource, onSave, onCancel }) => {
    const [name, setName] = useState('');
    const [type, setType] = useState<'salary' | 'gig' | 'windfall' | 'reimbursement'>('salary');
    const [expectedMonthly, setExpectedMonthly] = useState('');
    // Must span IncomeSource['frequency'], not just the four FREQUENCY_OPTIONS
    // buttons — editing a source stored as 'daily' or 'one-time' assigns it here.
    // The value round-trips correctly; no button simply renders as selected.
    // See BL-O81 for the missing options.
    const [frequency, setFrequency] = useState<IncomeSource['frequency']>('monthly');
    const [icon, setIcon] = useState('payments');
    const [color, setColor] = useState('text-purple-500');

    useEffect(() => {
        if (editingSource) {
            setName(editingSource.name);
            setType(editingSource.type || 'salary');
            setExpectedMonthly(editingSource.expectedMonthly.toString());
            setFrequency(editingSource.frequency);
            setIcon(editingSource.icon || 'payments');
            setColor(editingSource.color || 'text-purple-500');
        }
    }, [editingSource]);

    const [saving, setSaving] = useState(false);
    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving) return;

        if (!name.trim() || !expectedMonthly) {
            toast.error('Please fill in all required fields');
            return;
        }

        const amount = parseFloat(expectedMonthly);
        if (isNaN(amount) || amount < 0) {
            toast.error('Please enter a valid amount');
            return;
        }

        setSaving(true);
        try { await onSave({
            name: name.trim(),
            type,
            expectedMonthly: amount,
            frequency,
            icon,
            color
        }); } finally { setSaving(false); }
    };

    return (
        <Modal isOpen onClose={onCancel} title={editingSource ? 'Edit Income Source' : 'Add Income Source'} size="lg" busy={saving}>

                <form onSubmit={handleSubmit} className="space-y-4">
                    {/* Source Type Toggle */}
                    <div className="grid grid-cols-2 gap-2 mb-4">
                        <button
                            type="button"
                            onClick={() => setType('salary')}
                            className={`py-3 text-sm font-bold rounded-xl transition-all border ${type === 'salary'
                                ? 'bg-purple-600 text-white border-purple-600 shadow-md'
                                : 'bg-[var(--color-background-light)] text-[var(--color-text-muted)] border-[var(--color-surface-border)] hover:border-purple-500/50'
                                }`}
                        >
                            Regular Salary
                        </button>
                        <button
                            type="button"
                            onClick={() => setType('gig')}
                            className={`py-3 text-sm font-bold rounded-xl transition-all border ${type === 'gig'
                                ? 'bg-blue-500 text-white border-blue-500 shadow-md'
                                : 'bg-[var(--color-background-light)] text-[var(--color-text-muted)] border-[var(--color-surface-border)] hover:border-blue-500/50'
                                }`}
                        >
                            Gig / Freelance
                        </button>
                        <button
                            type="button"
                            onClick={() => { setType('windfall'); setFrequency('variable'); }}
                            className={`py-3 text-sm font-bold rounded-xl transition-all border ${type === 'windfall'
                                ? 'bg-emerald-500 text-white border-emerald-500 shadow-md'
                                : 'bg-[var(--color-background-light)] text-[var(--color-text-muted)] border-[var(--color-surface-border)] hover:border-emerald-500/50'
                                }`}
                        >
                            Windfall / Gift
                        </button>
                        <button
                            type="button"
                            onClick={() => { setType('reimbursement'); setFrequency('variable'); }}
                            className={`py-3 text-sm font-bold rounded-xl transition-all border ${type === 'reimbursement'
                                ? 'bg-orange-500 text-white border-orange-500 shadow-md'
                                : 'bg-[var(--color-background-light)] text-[var(--color-text-muted)] border-[var(--color-surface-border)] hover:border-orange-500/50'
                                }`}
                        >
                            Reimbursement
                        </button>
                    </div>

                    {/* Name */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Source Name *
                        </label>
                        <input
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder={
                                type === 'gig' ? "e.g., Uber, Upwork, Selling Items" :
                                    type === 'windfall' ? "e.g., Bonus, Gift, Tax Return" :
                                        type === 'reimbursement' ? "e.g., Work Expense, Split Bill" :
                                            "e.g., Salary, Main Job"
                            }
                            className="w-full px-4 py-3 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:outline-none focus:ring-2 focus:ring-primary"
                        />
                    </div>

                    {/* Expected Monthly Amount */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Expected Monthly Amount *
                        </label>
                        <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] font-bold">$</span>
                            <input
                                type="number"
                                step="0.01"
                                value={expectedMonthly}
                                onChange={(e) => setExpectedMonthly(e.target.value)}
                                placeholder="0.00"
                                className="w-full pl-8 pr-4 py-3 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:outline-none focus:ring-2 focus:ring-primary"
                            />
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mt-1">
                            Average amount you expect to receive per month
                        </p>
                    </div>

                    {/* Frequency */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Frequency
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            {FREQUENCY_OPTIONS.map(option => (
                                <button
                                    key={option.value}
                                    type="button"
                                    onClick={() => setFrequency(option.value as any)}
                                    className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors ${frequency === option.value
                                        ? 'bg-primary text-white'
                                        : 'bg-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/80'
                                        }`}
                                >
                                    {option.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Icon Selector */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Icon
                        </label>
                        <div className="grid grid-cols-8 gap-2">
                            {ICON_OPTIONS.map(iconName => (
                                <button
                                    key={iconName}
                                    type="button"
                                    onClick={() => setIcon(iconName)}
                                    className={`p-3 rounded-lg transition-all ${icon === iconName
                                        ? 'bg-primary text-white ring-2 ring-primary'
                                        : 'bg-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/80'
                                        }`}
                                >
                                    <span className="material-symbols-outlined text-[20px]">{iconName}</span>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Color Selector */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Color
                        </label>
                        <div className="grid grid-cols-6 gap-2">
                            {COLOR_OPTIONS.map(colorOption => (
                                <button
                                    key={colorOption.value}
                                    type="button"
                                    onClick={() => setColor(colorOption.value)}
                                    className={`p-3 rounded-lg transition-all ${color === colorOption.value
                                        ? 'ring-2 ring-offset-2 ring-primary'
                                        : ''
                                        }`}
                                >
                                    <div className={`w-full h-8 rounded ${colorOption.bg}`}></div>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Preview */}
                    <div className="p-4 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)]">
                        <p className="text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Preview</p>
                        <div className="flex items-center gap-3">
                            <div className={`size-12 rounded-xl ${color.replace('text-', 'bg-')}/10 flex items-center justify-center`}>
                                <span className={`material-symbols-outlined text-[24px] ${color}`}>{icon}</span>
                            </div>
                            <div>
                                <p className="font-bold text-[var(--color-text-main)]">{name || 'Source Name'}</p>
                                <p className="text-sm text-[var(--color-text-muted)]">
                                    ${expectedMonthly || '0'}/month · {FREQUENCY_OPTIONS.find(f => f.value === frequency)?.label}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Actions */}
                    <div className="flex gap-3 pt-4">
                        <button
                            type="button"
                            onClick={onCancel} disabled={saving}
                            className="flex-1 px-4 py-3 rounded-lg bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:bg-[var(--color-surface-border)]/80 transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit" disabled={saving}
                            className="flex-1 px-4 py-3 rounded-lg bg-primary text-white font-bold hover:bg-primary-dark transition-colors"
                        >
                            {editingSource ? 'Save Changes' : 'Add Source'}
                        </button>
                    </div>
                </form>
        </Modal>
    );
};

export default AddIncomeSourceModal;

