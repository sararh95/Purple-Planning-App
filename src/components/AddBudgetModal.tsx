import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Budget } from '../types';
import Modal from './modals/Modal';

interface AddBudgetModalProps {
    editingBudget?: Budget;
    onSave: (budget: Budget) => void | Promise<boolean>;
    onCancel: () => void;
    initialType?: 'need' | 'want' | 'savings' | 'debt';
}

const BUDGET_TYPES = [
    { value: 'need', label: 'Need', color: 'text-blue-500', icon: 'home' },
    { value: 'want', label: 'Want', color: 'text-purple-500', icon: 'shopping_bag' },
    { value: 'savings', label: 'Savings', color: 'text-emerald-500', icon: 'savings' },
    { value: 'debt', label: 'Debt', color: 'text-red-500', icon: 'credit_card' }
];

const AddBudgetModal: React.FC<AddBudgetModalProps> = ({ editingBudget, onSave, onCancel, initialType = 'need' }) => {
    const [category, setCategory] = useState('');
    const [limit, setLimit] = useState('');
    const [type, setType] = useState<'need' | 'want' | 'savings' | 'debt'>(initialType || 'need');
    const [dueDate, setDueDate] = useState<string>('');
    const [isSaving, setIsSaving] = useState(false);

    useEffect(() => {
        if (editingBudget) {
            setCategory(editingBudget.category);
            setLimit(editingBudget.limit.toString());
            setType(editingBudget.type || 'need');
            setDueDate(editingBudget.dueDate?.toString() || '');
        } else {
            // Reset to initial type if opening clean
            setType(initialType);
            setDueDate('');
        }
    }, [editingBudget, initialType]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isSaving) return;

        if (!category.trim() || !limit) {
            toast.error('Please fill in all required fields');
            return;
        }

        const numLimit = parseFloat(limit);
        if (isNaN(numLimit) || numLimit <= 0) {
            toast.error('Please enter a valid limit amount');
            return;
        }

        setIsSaving(true);
        try { await onSave({
            ...editingBudget,
            category: category.trim(),
            limit: numLimit,
            spent: editingBudget?.spent || 0,
            type,
            dueDate: dueDate ? parseInt(dueDate) : undefined
        }); } finally { setIsSaving(false); }
    };

    return (
        <Modal isOpen busy={isSaving} onClose={onCancel} title={editingBudget ? 'Edit Budget' : 'Add Budget'} size="md">
                <form onSubmit={handleSubmit} className="space-y-3">
                    {/* Category */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Category *
                        </label>
                        <input
                            type="text"
                            value={category}
                            onChange={(e) => setCategory(e.target.value)}
                            placeholder="e.g., Groceries, Rent, Entertainment"
                            className="w-full px-4 py-3 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:outline-none focus:ring-2 focus:ring-primary"
                            disabled={!!editingBudget}
                        />
                        {editingBudget && (
                            <p className="text-xs text-[var(--color-text-muted)] mt-1">
                                Category cannot be changed when editing
                            </p>
                        )}
                    </div>

                    {/* Limit */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Monthly Limit *
                        </label>
                        <div className="relative">
                            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)] font-bold">$</span>
                            <input
                                type="number"
                                step="0.01"
                                value={limit}
                                onChange={(e) => setLimit(e.target.value)}
                                placeholder="0.00"
                                className="w-full pl-8 pr-4 py-3 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:outline-none focus:ring-2 focus:ring-primary"
                            />
                        </div>
                    </div>

                    {/* Type */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Budget Type
                        </label>
                        <div className="grid grid-cols-3 gap-2">
                            {BUDGET_TYPES.map(budgetType => (
                                <button
                                    key={budgetType.value}
                                    type="button"
                                    onClick={() => setType(budgetType.value as any)}
                                    className={`p-3 rounded-lg transition-all flex flex-col items-center gap-1 ${type === budgetType.value
                                        ? 'bg-primary text-white ring-2 ring-primary'
                                        : 'bg-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)]/80'
                                        }`}
                                >
                                    <span className={`material-symbols-outlined text-[20px] ${type === budgetType.value ? 'text-white' : budgetType.color}`}>
                                        {budgetType.icon}
                                    </span>
                                    <span className="text-xs font-bold">{budgetType.label}</span>
                                </button>
                            ))}
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mt-2">
                            Need: Essential expenses • Want: Discretionary • Savings: Financial goals
                        </p>
                    </div>

                    {/* Due Date (Optional) */}
                    <div>
                        <label className="block text-sm font-bold text-[var(--color-text-main)] mb-2">
                            Payment Day (Optional)
                        </label>
                        <div className="flex gap-2 items-center">
                            <select
                                value={dueDate}
                                onChange={(e) => setDueDate(e.target.value)}
                                className="flex-1 px-4 py-3 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:outline-none focus:ring-2 focus:ring-primary"
                            >
                                <option value="">No reminder</option>
                                {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                                    <option key={day} value={day}>Day {day}</option>
                                ))}
                            </select>
                            {dueDate && (
                                <span className="text-xs text-emerald-500 font-bold flex items-center gap-1">
                                    <span className="material-symbols-outlined text-sm">calendar_month</span>
                                    Shows on calendar
                                </span>
                            )}
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mt-1">
                            Set a day to see this budget as a reminder on your calendar
                        </p>
                    </div>

                    {/* Preview */}
                    {category && limit && (
                        <div className="p-4 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)]">
                            <p className="text-xs font-bold text-[var(--color-text-muted)] uppercase mb-2">Preview</p>
                            <div className="flex items-center justify-between">
                                <div>
                                    <p className="font-bold text-[var(--color-text-main)]">{category}</p>
                                    <p className="text-xs text-[var(--color-text-muted)] capitalize">{type}</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-lg font-bold text-[var(--color-text-main)]">${parseFloat(limit).toLocaleString()}</p>
                                    <p className="text-xs text-[var(--color-text-muted)]">Monthly Limit</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Actions */}
                    <div className="flex gap-3 pt-4">
                        <button
                            type="button"
                            onClick={onCancel}
                            disabled={isSaving}
                            className="flex-1 px-4 py-3 rounded-lg bg-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold hover:bg-[var(--color-surface-border)]/80 transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isSaving}
                            className="flex-1 px-4 py-3 rounded-lg bg-primary text-white font-bold hover:bg-primary-dark transition-colors"
                        >
                            {isSaving ? 'Saving…' : editingBudget ? 'Save Changes' : 'Add Budget'}
                        </button>
                    </div>
                </form>
        </Modal>
    );
};

export default AddBudgetModal;
