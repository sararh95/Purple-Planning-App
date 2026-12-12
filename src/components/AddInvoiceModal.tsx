import React, { useState, useRef } from 'react';
import toast from 'react-hot-toast';
import Modal from './modals/Modal';

interface AddInvoiceModalProps {
    /**
     * Income source the invoice belongs to. Income.tsx has always passed this;
     * the prop was never declared, so React dropped it and the modal could not
     * say which source you were invoicing. See BL-O79.
     */
    sourceName?: string;
    onSave: (description: string, amount: number, dueDate: string, invoiceId: string) => Promise<boolean>;
    onCancel: () => void;
}

const AddInvoiceModal: React.FC<AddInvoiceModalProps> = ({ sourceName, onSave, onCancel }) => {
    const [description, setDescription] = useState('');
    const [amount, setAmount] = useState('');
    const [dueDate, setDueDate] = useState('');
    const [saving, setSaving] = useState(false);
    const invoiceId = useRef(crypto.randomUUID());

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (saving) return;

        if (!description || !amount || !dueDate) {
            toast.error('Please fill in all fields');
            return;
        }

        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            toast.error('Please enter a valid amount');
            return;
        }

        setSaving(true);
        try { await onSave(description, numAmount, dueDate, invoiceId.current); }
        finally { setSaving(false); }
    };

    return (
        <Modal isOpen onClose={onCancel} title={sourceName ? `Add Expected Invoice — ${sourceName}` : 'Add Expected Invoice'} size="md" busy={saving}>
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-1 uppercase">Description / Client</label>
                        <input
                            type="text"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="e.g. Website Redesign Project"
                            className="w-full px-4 py-2 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:ring-2 focus:ring-purple-500 outline-none"
                            autoFocus
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-1 uppercase">Expected Amount</label>
                        <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]">$</span>
                            <input
                                type="number"
                                value={amount}
                                onChange={(e) => setAmount(e.target.value)}
                                placeholder="0.00"
                                step="0.01"
                                className="w-full pl-7 pr-4 py-2 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:ring-2 focus:ring-purple-500 outline-none"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-1 uppercase">Expected Date</label>
                        <input
                            type="date"
                            value={dueDate}
                            onChange={(e) => setDueDate(e.target.value)}
                            className="w-full px-4 py-2 rounded-lg bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:ring-2 focus:ring-purple-500 outline-none"
                        />
                    </div>

                    <div className="flex gap-3 mt-6">
                        <button
                            type="button"
                            onClick={onCancel}
                            disabled={saving}
                            className="flex-1 px-4 py-2 rounded-lg bg-[var(--color-surface-border)] text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] font-bold transition-colors"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={saving}
                            className="flex-1 px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold transition-colors shadow-lg shadow-purple-500/20"
                        >
                            Add Invoice
                        </button>
                    </div>
                </form>
        </Modal>
    );
};

export default AddInvoiceModal;
