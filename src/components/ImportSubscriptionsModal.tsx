import React, { useState, useMemo } from 'react';
import { Subscription, Budget } from '../types';
import { X, Check, Search } from 'lucide-react';
import Modal from './modals/Modal';

interface ImportSubscriptionsModalProps {
    isOpen: boolean;
    onClose: () => void;
    onImport: (selectedSubs: { subscription: Subscription; type: 'need' | 'want' | 'savings' }[]) => Promise<boolean>;
    subscriptions: Subscription[];
    existingBudgets: Budget[]; // Budgets for the CURRENT month/view
}

const ImportSubscriptionsModal: React.FC<ImportSubscriptionsModalProps> = ({
    isOpen,
    onClose,
    onImport,
    subscriptions,
    existingBudgets
}) => {
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [subTypes, setSubTypes] = useState<Record<string, 'need' | 'want' | 'savings'>>({});
    const [pending, setPending] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');

    // Derived state: Determine which subs are already in the budget
    const processedSubs = useMemo(() => {
        return subscriptions.map(sub => {
            // Check if a budget with this name (or category) exists
            const isAdded = existingBudgets?.some(b =>
                b.category.toLowerCase() === sub.name.toLowerCase() ||
                b.category.toLowerCase() === sub.category.toLowerCase()
            ) ?? false;
            return { ...sub, isAdded };
        });
    }, [subscriptions, existingBudgets]);

    const filteredSubs = useMemo(() => {
        return processedSubs.filter(sub =>
            sub.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            sub.category.toLowerCase().includes(searchTerm.toLowerCase())
        );
    }, [processedSubs, searchTerm]);

    const handleToggle = (id: string) => {
        const newSet = new Set(selectedIds);
        if (newSet.has(id)) {
            newSet.delete(id);
        } else {
            newSet.add(id);
            // Default to 'want' if not set
            if (!subTypes[id]) {
                setSubTypes(prev => ({ ...prev, [id]: 'want' }));
            }
        }
        setSelectedIds(newSet);
    };

    const handleSelectAll = () => {
        // Select all that are NOT added
        const allAvailable = filteredSubs.filter(s => !s.isAdded);
        const allAvailableIds = allAvailable.map(s => s.id);

        if (selectedIds.size === allAvailableIds.length && allAvailableIds.length > 0) {
            setSelectedIds(new Set()); // Deselect all
        } else {
            setSelectedIds(new Set(allAvailableIds));
            // Set default type for all new selections
            const newTypes = { ...subTypes };
            allAvailable.forEach(s => {
                if (!newTypes[s.id]) newTypes[s.id] = 'want';
            });
            setSubTypes(newTypes);
        }
    };

    const handleTypeChange = (id: string, type: 'need' | 'want' | 'savings') => {
        setSubTypes(prev => ({ ...prev, [id]: type }));
        // Also select it if changing type
        if (!selectedIds.has(id)) {
            const newSet = new Set(selectedIds);
            newSet.add(id);
            setSelectedIds(newSet);
        }
    };

    const handleImport = async () => {
        if (pending) return;
        const selected = subscriptions
            .filter(s => selectedIds.has(s.id))
            .map(s => ({
                subscription: s,
                type: subTypes[s.id] || 'want'
            }));

        setPending(true);
        try {
            if (!await onImport(selected)) return;
            setSelectedIds(new Set());
            setSubTypes({});
            onClose();
        } finally { setPending(false); }
    };

    if (!isOpen) return null;

    return (
        <Modal
            isOpen
            busy={pending}
            onClose={onClose}
            title="Import Subscriptions"
            size="lg"
            footer={
                <div className="flex justify-end gap-3">
                    <button
                        onClick={onClose}
                        disabled={pending}
                        className="px-5 py-2.5 rounded-xl text-sm font-bold text-slate-600 dark:text-white/60 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleImport}
                        disabled={pending || selectedIds.size === 0}
                        className="px-6 py-2.5 rounded-xl text-sm font-bold bg-primary text-white hover:bg-primary-dark transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-primary/20"
                    >
                        Import {selectedIds.size} Item{selectedIds.size !== 1 && 's'}
                    </button>
                </div>
            }
            header={
                <div>
                    <h2 className="text-xl font-bold text-slate-900 dark:text-white">Import Subscriptions</h2>
                    <p className="text-sm text-slate-500 dark:text-white/60">Add monthly allowances, not dated bills. Weekly costs use 52 weeks divided by 12 months.</p>
                </div>
            }
        >

                {/* Search & Actions */}
                <div className="p-4 border-b border-slate-100 dark:border-white/5 bg-slate-50 dark:bg-[#0f0a15]/50 flex gap-3">
                    <div className="relative flex-1">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            placeholder="Search subscriptions..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full bg-white dark:bg-[#1a1122] border border-slate-200 dark:border-white/10 rounded-lg py-2 pl-9 pr-3 text-sm focus:border-primary outline-none transition-colors"
                        />
                    </div>
                    {filteredSubs?.some(s => !s.isAdded) && (
                        <button
                            onClick={handleSelectAll}
                            className="px-3 py-2 text-xs font-bold text-primary hover:bg-primary/5 rounded-lg transition-colors whitespace-nowrap"
                        >
                            Toggle All
                        </button>
                    )}
                </div>

                {/* List */}
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {filteredSubs.length === 0 ? (
                        <div className="text-center py-12 text-slate-400 dark:text-white/40">
                            <p>No subscriptions found matching keys.</p>
                        </div>
                    ) : (
                        filteredSubs.map(sub => (
                            <div
                                key={sub.id}
                                className={`flex items-center gap-3 p-3 rounded-xl transition-all border ${sub.isAdded
                                    ? 'opacity-50 cursor-not-allowed border-transparent bg-slate-50 dark:bg-white/5'
                                    : selectedIds.has(sub.id)
                                        ? 'border-primary/50 bg-primary/5 dark:bg-primary/10'
                                        : 'border-transparent hover:bg-slate-50 dark:hover:bg-white/5'
                                    }`}
                            >
                                {/* Checkbox / Status */}
                                <div
                                    onClick={() => !sub.isAdded && handleToggle(sub.id)}
                                    className={`size-5 rounded-full flex items-center justify-center shrink-0 border transition-colors cursor-pointer ${sub.isAdded
                                        ? 'bg-slate-200 dark:bg-white/10 border-transparent text-slate-400'
                                        : selectedIds.has(sub.id)
                                            ? 'bg-primary border-primary text-white'
                                            : 'border-slate-300 dark:border-white/20'
                                        }`}
                                >
                                    {(sub.isAdded || selectedIds.has(sub.id)) && <Check size={12} strokeWidth={3} />}
                                </div>

                                {/* Logo/Icon Placeholder */}
                                <div className="size-10 rounded-lg flex items-center justify-center font-bold text-xs shrink-0"
                                    style={{ backgroundColor: sub.logoBg, color: sub.logoColor }}>
                                    {sub.logoText}
                                </div>

                                {/* Details */}
                                <div className="flex-1 min-w-0" onClick={() => !sub.isAdded && handleToggle(sub.id)}>
                                    <div className="flex justify-between items-center cursor-pointer">
                                        <h4 className="font-bold text-slate-900 dark:text-white truncate">{sub.name}</h4>
                                        <span className="font-bold text-slate-900 dark:text-white">${sub.cost}</span>
                                    </div>
                                    <div className="flex justify-between items-center text-xs">
                                        <p className="text-slate-500 dark:text-white/40 truncate">{sub.category}</p>
                                        <p className="text-slate-400 dark:text-white/30">
                                            {sub.isAdded ? 'Already in Budget' : sub.frequency || 'Monthly'}
                                        </p>
                                    </div>
                                </div>

                                {/* Type Selector (Only show if not added) */}
                                {!sub.isAdded && (
                                    <div className="ml-2">
                                        <select
                                            value={subTypes[sub.id] || 'want'}
                                            onChange={(e) => handleTypeChange(sub.id, e.target.value as any)}
                                            onClick={(e) => e.stopPropagation()}
                                            className="px-2 py-1 rounded-lg bg-white dark:bg-[#0f0a15] border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-white/80 focus:border-primary outline-none cursor-pointer"
                                        >
                                            <option value="need">Need</option>
                                            <option value="want">Want</option>
                                            <option value="savings">Savings</option>
                                        </select>
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                </div>
        </Modal>
    );
};

export default ImportSubscriptionsModal;
