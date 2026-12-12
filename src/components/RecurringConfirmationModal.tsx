import React from 'react';
import { X, CheckCircle2, AlertCircle, Clock } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import Modal from './modals/Modal';

const RecurringConfirmationModal: React.FC = () => {
    const {
        pendingRecurringConfirmations,
        confirmRecurringTransaction,
        ignoreRecurringTransaction,
        snoozeRecurringTransaction
    } = useFinance();

    if (pendingRecurringConfirmations.length === 0) return null;

    // We'll show one at a time to keep it simple, or a list? 
    // Let's do a list if multiple, but focuses on the first one is effective for "swiping" through cards.
    // For V1, a list is safer to see the magnitude.

    return (
        <Modal
            isOpen
            onClose={() => snoozeRecurringTransaction()}
            title="Recurring Bills Detected"
            size="md"
            headerBleed
            showCloseButton={false}
            closeOnBackdrop={false}
            header={
                <div className="p-6 bg-purple-600 text-white relative overflow-hidden">
                    <div className="relative z-10">
                        <h2 className="text-2xl font-black mb-1">Recurring Bills Detected</h2>
                        <p className="text-purple-100 text-sm font-medium">
                            {pendingRecurringConfirmations.length} subscription{pendingRecurringConfirmations.length > 1 ? 's' : ''} {pendingRecurringConfirmations.length > 1 ? 'are' : 'is'} overdue.
                        </p>
                    </div>
                    <div className="absolute top-0 right-0 -mt-4 -mr-4 w-24 h-24 bg-white/10 rounded-full blur-2xl"></div>
                    <div className="absolute bottom-0 left-0 -mb-4 -ml-4 w-32 h-32 bg-purple-500/20 rounded-full blur-2xl"></div>
                </div>
            }
        >
                {/* Body - Scrollable List */}
                <div className="space-y-4">
                    {pendingRecurringConfirmations.map((item) => {
                        const { subscription, date } = item;
                        // Format date nicely: "Oct 24"
                        const dateObj = new Date(date);
                        // Add timezone offset correction if needed, but usually ISO string YYYY-MM-DD is safe to parse as local if we split it
                        const [y, m, d] = date.split('-').map(Number);
                        const displayDate = new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

                        return (
                            <div key={`${subscription.id}-${date}`} className="bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] rounded-2xl p-4 border border-[var(--color-surface-border)] shadow-sm">
                                <div className="flex justify-between items-start mb-3">
                                    <div className="flex items-center gap-3">
                                        <div
                                            className="w-10 h-10 rounded-xl flex items-center justify-center text-lg font-bold shadow-sm"
                                            style={{ backgroundColor: subscription.logoBg, color: subscription.logoColor }}
                                        >
                                            {subscription.logoText}
                                        </div>
                                        <div>
                                            <h3 className="font-bold text-[var(--color-text-main)]">{subscription.name}</h3>
                                            <p className="text-xs text-[var(--color-text-muted)] flex items-center gap-1">
                                                <AlertCircle size={10} className="text-orange-500" />
                                                Due on {displayDate} • {item.remaining.toLocaleString('en-US', { style: 'currency', currency: 'USD' })}
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex flex-col gap-2">
                                    <div className="flex gap-2">
                                        <button
                                            onClick={() => confirmRecurringTransaction(subscription.id, date)}
                                            className="flex-1 bg-green-500 hover:bg-green-600 text-white py-2 rounded-xl text-xs font-bold transition-colors flex items-center justify-center gap-1 shadow-lg shadow-green-500/20"
                                        >
                                            <CheckCircle2 size={14} />
                                            Yes, I Paid It
                                        </button>
                                        <button
                                            onClick={() => ignoreRecurringTransaction(subscription.id, date)}
                                            className="flex-1 bg-[var(--color-background-surface)] hover:bg-[var(--color-background-light)] text-[var(--color-text-muted)] border border-[var(--color-surface-border)] py-2 rounded-xl text-xs font-bold transition-colors"
                                        >
                                            Skip
                                        </button>
                                    </div>
                                    <p className="text-[10px] text-center text-[var(--color-text-muted)] opacity-70">
                                        paid on a different day? click <b>skip</b> & log manually
                                    </p>
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* Footer */}
                <div className="p-4 border-t border-[var(--color-surface-border)] bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                    <button
                        onClick={() => snoozeRecurringTransaction()}
                        className="w-full py-3 text-[var(--color-text-muted)] text-xs font-bold hover:text-[var(--color-text-main)] transition-colors flex items-center justify-center gap-2"
                    >
                        <Clock size={14} />
                        Remind Me Later (Snooze All)
                    </button>
                </div>

        </Modal>
    );
};

export default RecurringConfirmationModal;
