import React, { useState, useRef } from 'react';
import { Budget } from '../types';
import { getCurrentMonthId } from '../utils';
import Modal from './modals/Modal';

interface ImportGlobalBudgetsModalProps {
    budgets: Budget[];
    selectedMonth: string;
    onImport: (selectedBudgets: Budget[]) => Promise<boolean>;
    onClose: () => void;
}

const ImportGlobalBudgetsModal: React.FC<ImportGlobalBudgetsModalProps> = ({ budgets, selectedMonth, onImport, onClose }) => {
    /**
     * Stable key for a budget row.
     *
     * `Budget.id` is optional — legacy "global" budgets predate it, which is why
     * saveData falls back to `category` as the document id. Keying selection off
     * `keyOf(budget)` alone gave every id-less budget the same `undefined` key: they
     * shared one React key, ticking one ticked all of them, and they shared a
     * single entry in selectedTypes. Mirror saveData's fallback instead.
     */
    const [saving, setSaving] = useState(false);
    const pending = useRef(false);
    const normalized = (value: string) => value.trim().toLowerCase();
    const keyOf = (b: Budget): string => b.id ?? b.category;
    // Filter for Global Budgets (no month assigned)
    // AND exclude ones that already have a counterpart in the selected month
    const globalBudgets = budgets.filter(b => !b.month);

    // Find already active categories in this month to prevent duplicates
    const activeCategories = new Set(
        budgets
            .filter(b => b.month === selectedMonth)
            .map(b => normalized(b.category))
    );

    const availableGlobals = globalBudgets.filter(b => !activeCategories.has(normalized(b.category)));

    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(availableGlobals.map(b => keyOf(b))));
    const [selectedTypes, setSelectedTypes] = useState<Record<string, 'need' | 'want' | 'savings' | 'debt'>>({});

    const toggleSelection = (id: string) => {
        if (pending.current) return;
        const newSet = new Set(selectedIds);
        if (newSet.has(id)) {
            newSet.delete(id);
        } else {
            newSet.add(id);
        }
        setSelectedIds(newSet);
    };

    const handleTypeChange = (id: string, type: 'need' | 'want' | 'savings' | 'debt', e: React.MouseEvent) => {
        if (pending.current) return;
        e.stopPropagation(); // Prevent toggling selection
        setSelectedTypes(prev => ({ ...prev, [id]: type }));
    };

    const handleImport = async () => {
        if (pending.current) return;
        pending.current = true;
        setSaving(true);
        const toImport = availableGlobals.filter(b => selectedIds.has(keyOf(b))).map(b => ({
            ...b,
            type: selectedTypes[keyOf(b)] || b.type || 'need', // Use selected, then existing, then default
            limit: b.limit || 0 // Ensure limit exists
        }));
        try { if (await onImport(toImport)) onClose(); }
        finally { pending.current = false; setSaving(false); }
    };

    return (
        <Modal
            isOpen
            busy={saving}
            onClose={() => { if (!pending.current) onClose(); }}
            title="Import Categories"
            size="lg"
            header={
                <div>
                    <h2 className="text-xl font-bold text-[var(--color-text-main)] flex items-center gap-2">
                        <span className="material-symbols-outlined text-primary">public</span>
                        Import Categories
                    </h2>
                    <p className="text-sm text-[var(--color-text-muted)] mt-1">
                        Select categories to add to <b>{selectedMonth}</b>. Choose a group for each.
                    </p>
                </div>
            }
        >

                <div className="flex-1 overflow-y-auto custom-scrollbar p-1">
                    {availableGlobals.length === 0 ? (
                        <div className="text-center py-10 bg-slate-50 dark:bg-white/5 rounded-xl border border-dashed border-slate-200 dark:border-white/10">
                            <span className="material-symbols-outlined text-4xl text-slate-300 dark:text-white/20 mb-2">check_circle</span>
                            <p className="text-slate-500 dark:text-[var(--color-text-muted)] font-bold">No new categories found.</p>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {availableGlobals.map(budget => {
                                const activeType = selectedTypes[keyOf(budget)] || budget.type || 'need';
                                return (
                                    <div
                                        key={keyOf(budget)}
                                        className={`w-full p-3 rounded-xl border transition-all ${selectedIds.has(keyOf(budget))
                                            ? 'bg-primary/5 border-primary' // Lighter bg
                                            : 'bg-[var(--color-background-light)] border-[var(--color-surface-border)]'
                                            }`}
                                    >
                                        <div className="flex items-center justify-between mb-2">
                                            <div className="flex items-center gap-3 cursor-pointer" onClick={() => toggleSelection(keyOf(budget))}>
                                                <div className={`size-5 rounded border flex items-center justify-center transition-colors ${selectedIds.has(keyOf(budget)) ? 'bg-primary border-primary' : 'border-slate-300 dark:border-white/20'
                                                    }`}>
                                                    {selectedIds.has(keyOf(budget)) && <span className="material-symbols-outlined text-white text-[14px] font-bold">check</span>}
                                                </div>
                                                <div>
                                                    <p className="font-bold text-sm text-[var(--color-text-main)]">{budget.category}</p>
                                                    {budget.limit > 0 && <span className="text-xs text-[var(--color-text-muted)]">${budget.limit.toLocaleString()}</span>}
                                                </div>
                                            </div>
                                        </div>

                                        {/* Type Selector (Only visible if selected) */}
                                        {selectedIds.has(keyOf(budget)) && (
                                            <div className="flex gap-1 pl-8">
                                                {(['need', 'want', 'savings', 'debt'] as const).map(type => (
                                                    <button
                                                        key={type}
                                                        onClick={(e) => handleTypeChange(keyOf(budget), type, e)}
                                                        className={`px-2 py-1 rounded text-[10px] font-bold uppercase transition-colors ${activeType === type
                                                            ? type === 'need' ? 'bg-blue-500 text-white'
                                                                : type === 'want' ? 'bg-pink-500 text-white'
                                                                    : type === 'savings' ? 'bg-teal-500 text-white'
                                                                        : 'bg-red-500 text-white'
                                                            : 'bg-slate-100 dark:bg-white/10 text-slate-500 dark:text-gray-400 hover:bg-slate-200 dark:hover:bg-white/20'
                                                            }`}
                                                    >
                                                        {type}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="mt-6 flex gap-3">
                    <button
                        disabled={saving} onClick={onClose}
                        className="flex-1 px-4 py-3 rounded-xl font-bold bg-[var(--color-background-light)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-border)] transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleImport}
                        disabled={saving || selectedIds.size === 0}
                        className="flex-1 px-4 py-3 rounded-xl font-bold bg-primary text-white hover:bg-primary-dark transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-primary/20"
                    >
                        Import {selectedIds.size} Categories
                    </button>
                </div>
        </Modal>
    );
};

export default ImportGlobalBudgetsModal;
