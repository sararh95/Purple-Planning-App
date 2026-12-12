import React, { useRef, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { Modal } from './modals/Modal';
import type { Goal } from '../types';

export default function GoalContributionModal({ goal, onClose }: { goal: Goal; onClose: () => void }) {
    const { contributeToGoal } = useFinance();
    const [amount, setAmount] = useState('');
    const [busy, setBusy] = useState(false);
    const commandId = useRef(crypto.randomUUID());
    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
            if ((await contributeToGoal(goal.id, Number(amount), commandId.current)).ok) onClose();
        } finally { setBusy(false); }
    };
    return <Modal isOpen title={`Contribute to ${goal.name}`} onClose={onClose} busy={busy} size="sm">
        <form onSubmit={submit} className="space-y-4">
            <p className="text-sm text-[var(--color-text-muted)]">Earmark money already in your bank accounts. This does not move cash or record spending.</p>
            <label className="block text-sm font-bold">Amount to add
                <input aria-label="Amount to add" autoFocus type="number" min="0.01" step="0.01" required disabled={busy}
                    value={amount} onChange={event => { setAmount(event.target.value); commandId.current = crypto.randomUUID(); }} placeholder="0.00"
                    className="mt-2 w-full border rounded-xl p-3 bg-[var(--color-background-surface)]" />
            </label>
            <button type="submit" disabled={busy || !amount} className="w-full bg-primary text-white rounded-xl p-3 font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Add Funds'}</button>
        </form>
    </Modal>;
}
