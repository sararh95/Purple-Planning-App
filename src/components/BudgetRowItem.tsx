import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useFinance } from '../context/FinanceContext';
import { Budget } from '../types';
import BudgetProgressBar from './BudgetProgressBar';
import { useNavigate } from 'react-router-dom';
import { Edit2, Trash2, MoreVertical, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { getCurrentMonthId, parseLocalDate } from '../utils/dateUtils';
import { formatBudgetCurrency as formatCurrency } from '../utils/currency';
import { normaliseCategory } from '../../functions/src/budgetMatching';

interface BudgetRowItemProps {
    item: Budget;
    onEdit?: (budget: Budget) => void;
    onDelete?: (id: string) => void;
    onUpdate?: (newLimit: number) => void; // Optional override for saving
    readOnlyLimit?: boolean;
    extraInfo?: React.ReactNode;
    breakdown?: { label: string; amount: number; subtext?: string }[];
}

const BudgetRowItem: React.FC<BudgetRowItemProps> = (props) => {
    const { item, onEdit, onDelete, onUpdate, extraInfo, breakdown } = props;
    const { transactions, updateBudget, isMonthLocked } = useFinance();
    const navigate = useNavigate();
    const [isExpanded, setIsExpanded] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(item.limit.toString());
    const inputRef = useRef<HTMLInputElement>(null);
    const editStartLimit = useRef(item.limit);

    const isLocked = item.month ? isMonthLocked(item.month) : false;

    const remaining = item.limit - item.spent;
    const isOver = remaining < 0;

    const activityMonth = item.month || getCurrentMonthId();
    // Use the row's month, with the page's local-month fallback for legacy rows.
    const categoryTransactions = useMemo(() => {
        return transactions
            .filter(t => {
                return (
                    (t.type === 'expense' || t.type === 'income') &&
                    // BL-O42: case-INSENSITIVE, matching the one rule the server
                    // uses for `spent`. This was `===`, so the card could show
                    // "$80 spent" beside "0 transactions" for the same budget —
                    // the figure counted a lowercase category that this list did not.
                    normaliseCategory(t.category) === normaliseCategory(item.category) &&
                    t.date.slice(0, 7) === activityMonth
                );
            })
            .sort((a, b) => parseLocalDate(b.date).getTime() - parseLocalDate(a.date).getTime())
            .slice(0, 5);
    }, [item.category, activityMonth, transactions]);

    useEffect(() => {
        if (isEditing && inputRef.current) {
            inputRef.current.focus();
            inputRef.current.select();
        }
    }, [isEditing]);

    const handleSave = () => {
        const val = parseFloat(editValue);
        if (!isNaN(val) && val >= 0 && val !== editStartLimit.current && val !== item.limit) {
            if (onUpdate) {
                onUpdate(val);
            } else {
                updateBudget({ ...item, limit: val });
            }
        } else {
            setEditValue(item.limit.toString()); // Revert if invalid
        }
        setIsEditing(false);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') handleSave();
        if (e.key === 'Escape') {
            setEditValue(item.limit.toString());
            setIsEditing(false);
        }
    };

    return (
        <div className="bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl shadow-sm dark:shadow-none overflow-hidden transition-all hover:shadow-md dark:hover:border-white/10 group relative">
            {/* Actions (Hover) - Moved Outside to Prevent Event Issues */}

            <div
                className="flex flex-col md:flex-row md:items-center justify-between p-6 gap-6 cursor-pointer relative"
                onClick={() => {
                    // Main click opens Edit Modal (if handler provided), otherwise expands
                    if (onEdit) onEdit(item);
                    else setIsExpanded(!isExpanded);
                }}
            >


                {/* Left: Icon & Name */}
                <div className="flex items-center gap-5 md:w-[28%] min-w-[200px]">
                    <div className="size-12 rounded-xl bg-primary/5 dark:bg-white/5 flex items-center justify-center text-[var(--color-text-muted)] group-hover:bg-primary/10 group-hover:text-primary transition-colors">
                        <span className="material-symbols-outlined text-[24px]">
                            {item.category.includes('Rent') ? 'home' :
                                item.category.includes('Food') || item.category.includes('Grocer') ? 'restaurant' :
                                    item.category.includes('Gas') || item.category.includes('Transp') ? 'local_gas_station' :
                                        item.category.includes('Shop') ? 'shopping_bag' : 'category'}
                        </span>
                    </div>
                    <div>
                        <h4 className="font-bold text-lg text-[var(--color-text-main)] group-hover:text-primary transition-colors">{item.category}</h4>
                        <p className="text-xs font-medium text-slate-500 dark:text-[var(--color-text-muted)] mt-1">
                            {categoryTransactions.length} transaction{categoryTransactions.length !== 1 ? 's' : ''}
                            {extraInfo && <span className="ml-2 text-primary font-bold">• {extraInfo}</span>}
                        </p>
                    </div>
                </div>

                {/* Middle: Progress Bar */}
                <div className="flex-1 min-w-0 w-full md:px-2">
                    <BudgetProgressBar
                        category={item.category}
                        spent={item.spent}
                        limit={item.limit}
                    />
                </div>

                {/* Right: Target & Expand */}
                <div className="flex shrink-0 items-center gap-4 justify-between md:justify-end mt-2 md:mt-0">
                    <div
                        className={`flex w-40 shrink-0 flex-col items-end py-2 rounded-xl border transition-all ${isEditing
                            ? 'px-3 bg-white dark:bg-black/20 border-primary ring-2 ring-primary/20'
                            : 'px-3 bg-primary/5 dark:bg-white/5 border-transparent hover:border-[var(--color-surface-border)]'
                            }`}
                        onClick={(e) => {
                            e.stopPropagation();
                            if (props.readOnlyLimit) { onEdit?.(item); return; }
                            if (isLocked) {
                                // BL-O18: a confirm here gated OPENING the editor. Saying yes opened
                                // an editor whose save updateBudget then refused, so the dialog only
                                // bought a dead end. Say the same thing the save would say, now.
                                toast.error('Cannot edit budget in a closed month.');
                                return;
                            }
                            if (!isEditing) {
                                editStartLimit.current = item.limit;
                                setEditValue(item.limit.toString());
                                setIsEditing(true);
                            }
                        }}
                    >
                        <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-muted)] mb-0.5">Target</span>
                        {isEditing ? (
                            <div className="flex items-center">
                                <span className="text-sm font-bold text-[var(--color-text-muted)] mr-1">$</span>
                                <input
                                    ref={inputRef}
                                    type="number"
                                    value={editValue}
                                    onChange={(e) => setEditValue(e.target.value)}
                                    onBlur={handleSave}
                                    onKeyDown={handleKeyDown}
                                    className="w-[5.5rem] bg-transparent font-bold text-base text-[var(--color-text-main)] outline-none p-0 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                                />
                            </div>
                        ) : (
                            <div className="flex items-center gap-2 group/edit">
                                <span className="whitespace-nowrap font-bold text-lg text-[var(--color-text-main)]">{formatCurrency(item.limit)}</span>
                                {isLocked ? (
                                    <Lock size={14} className="text-[var(--color-text-muted)]/50 group-hover/edit:text-red-500 transition-colors" />
                                ) : (
                                    <Edit2 size={14} className="text-[var(--color-text-muted)]/50 group-hover/edit:text-primary transition-colors" />
                                )}
                            </div>
                        )}
                        {/* Payment Day Badge - Below Target */}
                        {item.dueDate && (
                            <span className="flex items-center gap-1 mt-1.5 px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-500/20 text-purple-600 dark:text-purple-400 text-[9px] font-bold">
                                <span className="material-symbols-outlined text-[11px]">event</span>
                                Day {item.dueDate}
                            </span>
                        )}
                    </div>

                    <button
                        className="size-10 rounded-full hover:bg-primary/5 dark:hover:bg-white/5 flex items-center justify-center transition-colors text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]"
                        onClick={(e) => {
                            e.stopPropagation();
                            setIsExpanded(!isExpanded);
                        }}
                    >
                        <span className={`material-symbols-outlined transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`}>
                            expand_more
                        </span>
                    </button>
                </div>
            </div>

            {/* Row actions stay at the end for stacking order. */}
            <div className="absolute top-2 right-2 flex gap-1 z-50 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                {onEdit && (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            if (isLocked) {
                                // BL-O18: a confirm here gated OPENING the editor. Saying yes opened
                                // an editor whose save updateBudget then refused, so the dialog only
                                // bought a dead end. Say the same thing the save would say, now.
                                toast.error('Cannot edit budget in a closed month.');
                                return;
                            }
                            onEdit(item);
                        }}
                        className="p-1.5 rounded-lg hover:bg-primary/5 dark:hover:bg-white/10 text-[var(--color-text-muted)] hover:text-primary transition-colors"
                        title={isLocked ? "Edit Closed Budget" : "Edit Budget"}
                    >
                        <Edit2 size={14} />
                    </button>
                )}
                {onDelete && (
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();


                            onDelete(item.id || item.category);
                        }}
                        className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 text-[var(--color-text-muted)] hover:text-red-500 transition-colors pointer-events-auto"
                        title="Delete Budget"
                    >
                        <Trash2 size={14} />
                    </button>
                )}
            </div>

            {/* Expandable Transaction History */}
            <div className={`transition-all duration-300 ease-in-out overflow-hidden ${isExpanded ? 'max-h-[500px] opacity-100' : 'max-h-0 opacity-0'}`}>
                <div className="border-t border-[var(--color-surface-border)] bg-primary/5 dark:bg-black/20 p-6">
                    {/* Breakdown Section */}
                    {breakdown && breakdown.length > 0 && (
                        <div className="mb-6">
                            <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[var(--color-text-muted)] mb-3">Breakdown</h5>
                            <div className="space-y-2">
                                {breakdown.map((item, idx) => (
                                    <div key={idx} className="flex justify-between items-center py-2 border-b border-[var(--color-surface-border)]/50 last:border-0">
                                        <div>
                                            <p className="text-sm font-medium text-[var(--color-text-main)]">{item.label}</p>
                                            {item.subtext && <p className="text-[10px] text-[var(--color-text-muted)]">{item.subtext}</p>}
                                        </div>
                                        <p className="text-sm font-bold text-[var(--color-text-main)]">{formatCurrency(item.amount)}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="flex justify-between items-center mb-4">
                        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[var(--color-text-muted)]">Recent Activity</h5>
                        <button
                            onClick={() => navigate('/expenses')}
                            className="text-xs font-bold text-primary hover:text-primary-dark transition-colors flex items-center gap-1"
                        >
                            View All <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                        </button>
                    </div>

                    <div className="space-y-3">
                        {categoryTransactions.length > 0 ? (
                            categoryTransactions.map(tx => (
                                <div key={tx.id} className="flex items-center justify-between p-3 bg-[var(--color-background-surface)] rounded-xl border border-[var(--color-surface-border)]">
                                    <div className="flex items-center gap-3">
                                        <div className="size-8 rounded-lg bg-primary/5 dark:bg-white/5 flex items-center justify-center text-[var(--color-text-muted)]">
                                            <span className="material-symbols-outlined text-[16px]">receipt_long</span>
                                        </div>
                                        <div>
                                            <p className="text-sm font-bold text-[var(--color-text-main)]">{tx.description}</p>
                                            <p className="text-xs text-slate-500 dark:text-[var(--color-text-muted)]">
                                                {parseLocalDate(tx.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                                            </p>
                                        </div>
                                    </div>
                                    <span className={`text-sm font-bold ${tx.type === 'income' ? 'text-emerald-500' : 'text-[var(--color-text-main)]'}`}>
                                        {tx.type === 'income' ? '+' : '-'}{formatCurrency(tx.amount)}
                                    </span>
                                </div>
                            ))
                        ) : (
                            <p className="text-center py-4 text-sm text-slate-500 dark:text-[var(--color-text-muted)] italic">No transactions this month</p>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default BudgetRowItem;
