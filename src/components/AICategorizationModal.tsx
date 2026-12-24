import React, { useEffect, useState } from 'react';
import { Transaction } from '../types';
import { suggestCategories, CategorySuggestion } from '../services/ai/cloudAIService';
import { formatCurrency } from '../utils';
import { Sparkles, Check, X, Loader } from 'lucide-react';
import toast from 'react-hot-toast';
import Modal from './modals/Modal';

interface AICategorizationModalProps {
    isOpen: boolean;
    transactions: Transaction[]; // The "Uncategorized" candidates
    onClose: () => void;
    onApply: (suggestions: CategorySuggestion[]) => Promise<void>;
}

const AICategorizationModal: React.FC<AICategorizationModalProps> = ({ isOpen, transactions, onClose, onApply }) => {
    const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    // Reset state when opening
    useEffect(() => {
        if (isOpen && transactions.length > 0) {
            void fetchSuggestions();
        } else {
            setSuggestions([]);
            setSelectedIds(new Set());
        }
    }, [isOpen, transactions]);

    const fetchSuggestions = async () => {
        setIsLoading(true);
        try {
            const results = await suggestCategories(transactions);
            setSuggestions(results);
            // Default select all high confidence matches
            const initialSelected = new Set(results.map(s => s.transactionId));
            setSelectedIds(initialSelected);
        } catch (error) {
            console.error("AI Error:", error);
            toast.error("Failed to get suggestions");
        } finally {
            setIsLoading(false);
        }
    };

    const toggleSelection = (id: string) => {
        const newSet = new Set(selectedIds);
        if (newSet.has(id)) {
            newSet.delete(id);
        } else {
            newSet.add(id);
        }
        setSelectedIds(newSet);
    };

    const handleApply = async () => {
        const toApply = suggestions.filter(s => selectedIds.has(s.transactionId));
        if (toApply.length === 0) {
            onClose();
            return;
        }
        await onApply(toApply);
        onClose();
    };

    const getTransaction = (id: string) => transactions.find(t => t.id === id);

    if (!isOpen) return null;

    return (
        <Modal
            isOpen
            onClose={onClose}
            title="AI Categorization"
            size="lg"
            footer={
                <div className="flex justify-between gap-3">
                    <button
                        onClick={onClose}
                        className="px-4 py-2 text-sm font-bold text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-[var(--color-surface-border)] rounded-lg transition-colors"
                    >
                        Cancel
                    </button>
                    {suggestions.length > 0 && (
                        <button
                            onClick={handleApply}
                            disabled={selectedIds.size === 0}
                            className="flex-1 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-bold shadow-lg shadow-purple-500/25 transition-all disabled:opacity-50 disabled:shadow-none flex items-center justify-center gap-2"
                        >
                            <Sparkles size={16} />
                            Apply {selectedIds.size} Update{selectedIds.size !== 1 ? 's' : ''}
                        </button>
                    )}
                </div>
            }
            header={
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-purple-500/20 text-purple-500 rounded-lg">
                        <Sparkles size={20} />
                    </div>
                    <div>
                        <h2 className="text-xl font-bold text-[var(--color-text-main)]">AI Categorization</h2>
                        <p className="text-xs text-[var(--color-text-muted)]">Automatically organize your expenses</p>
                    </div>
                </div>
            }
        >
                {/* Content */}
                <div className="min-h-[300px]">
                    {isLoading ? (
                        <div className="h-full flex flex-col items-center justify-center space-y-4 text-[var(--color-text-muted)] py-12">
                            <Loader size={40} className="animate-spin text-purple-500" />
                            <p className="text-sm font-medium animate-pulse">Analyzing {transactions.length} transactions...</p>
                        </div>
                    ) : suggestions.length === 0 ? (
                        <div className="h-full flex flex-col items-center justify-center text-center space-y-4 py-12">
                            <div className="size-16 bg-[var(--color-surface-border)] rounded-full flex items-center justify-center text-[var(--color-text-muted)]">
                                <Sparkles size={32} />
                            </div>
                            <div>
                                <h3 className="font-bold text-[var(--color-text-main)]">No suggestions found</h3>
                                <p className="text-sm text-[var(--color-text-muted)] mt-1 max-w-xs mx-auto">
                                    We couldn't confidently categorize these items. You may need to categorize them manually.
                                </p>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <div className="flex items-center justify-between text-xs text-[var(--color-text-muted)] px-1">
                                <span>Found {suggestions.length} matches</span>
                                <button
                                    onClick={() => setSelectedIds(new Set(suggestions.map(s => s.transactionId)))}
                                    className="text-primary hover:underline font-bold"
                                >
                                    Select All
                                </button>
                            </div>

                            {suggestions.map((suggestion) => {
                                const tx = getTransaction(suggestion.transactionId);
                                if (!tx) return null;
                                const isSelected = selectedIds.has(suggestion.transactionId);

                                return (
                                    <div
                                        key={suggestion.transactionId}
                                        onClick={() => toggleSelection(suggestion.transactionId)}
                                        className={`group relative p-3 rounded-xl border cursor-pointer transition-all duration-200 ${isSelected
                                            ? 'bg-purple-500/10 border-purple-500/50 ring-1 ring-purple-500/20'
                                            : 'bg-[var(--color-background-main)] border-[var(--color-surface-border)] hover:border-purple-500/30'
                                            }`}
                                    >
                                        <div className="flex items-center gap-3">
                                            {/* Checkbox Visual */}
                                            <div className={`size-5 rounded-md border flex items-center justify-center transition-colors ${isSelected
                                                ? 'bg-purple-500 border-purple-500 text-white'
                                                : 'border-[var(--color-surface-border)] group-hover:border-purple-500/50'
                                                }`}>
                                                {isSelected && <Check size={12} strokeWidth={3} />}
                                            </div>

                                            <div className="flex-1 min-w-0">
                                                <div className="flex justify-between items-start mb-0.5">
                                                    <div className="font-bold text-sm text-[var(--color-text-main)] truncate">{tx.description}</div>
                                                    <div className="font-mono text-xs text-[var(--color-text-muted)]">{formatCurrency(tx.amount)}</div>
                                                </div>

                                                <div className="flex items-center gap-2 text-xs">
                                                    <span className="text-[var(--color-text-muted)]">→</span>
                                                    <span className={`font-bold flex items-center gap-1.5 px-2 py-0.5 rounded-md ${suggestion.visuals?.color || 'text-purple-500 bg-purple-500/10'}`}>
                                                        <span className="material-symbols-outlined text-[14px]">{suggestion.visuals?.icon || 'auto_awesome'}</span>
                                                        {suggestion.suggestedCategory}
                                                    </span>
                                                </div>
                                                <div className="text-[10px] text-[var(--color-text-muted)] mt-1 ml-1 flex items-center gap-1">
                                                    <Sparkles size={8} />
                                                    {suggestion.reason}
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
        </Modal>
    );
};

export default AICategorizationModal;
