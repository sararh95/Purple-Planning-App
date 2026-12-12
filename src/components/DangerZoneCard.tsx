import React, { useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../config/firebase';
import { useAuth } from '../context/AuthContext';
import { AlertTriangle, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';

/**
 * Permanent account deletion (Phase 2: right-to-erasure). Calls the
 * deleteMyAccount callable, which wipes Firestore (incl. subcollections),
 * Storage uploads, and the Auth user server-side.
 */
const DangerZoneCard: React.FC = () => {
    const { logout } = useAuth();
    const [confirming, setConfirming] = useState(false);
    const [confirmText, setConfirmText] = useState('');
    const [deleting, setDeleting] = useState(false);

    const handleDelete = async () => {
        if (confirmText !== 'DELETE') return;
        setDeleting(true);
        try {
            await httpsCallable(functions, 'deleteMyAccount')();
            toast.success('Your account and all data have been deleted.');
            await logout();
        } catch (err: any) {
            if (import.meta.env.DEV) console.error('Account deletion failed', err);
            toast.error('Deletion failed. Please try again or contact support.');
            setDeleting(false);
        }
    };

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-red-500/40">
            <h3 className="text-lg font-bold text-red-500 mb-1 flex items-center gap-2">
                <AlertTriangle size={18} /> Danger Zone
            </h3>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                Permanently delete your account and every piece of data — transactions,
                budgets, goals, debts, uploads, everything. This cannot be undone.
                Consider exporting your data first (above).
            </p>

            {!confirming ? (
                <button
                    onClick={() => setConfirming(true)}
                    className="py-2.5 px-4 rounded-xl border border-red-500/50 text-red-500 hover:bg-red-500/10 transition-colors flex items-center gap-2 font-bold text-sm"
                >
                    <Trash2 size={16} /> Delete my account
                </button>
            ) : (
                <div className="space-y-3">
                    <label className="block text-sm font-bold text-[var(--color-text-main)]">
                        Type <span className="font-mono text-red-500">DELETE</span> to confirm:
                    </label>
                    <input
                        type="text"
                        value={confirmText}
                        onChange={(e) => setConfirmText(e.target.value)}
                        placeholder="DELETE"
                        disabled={deleting}
                        className="w-full sm:w-64 h-11 bg-[var(--color-background-light)] border border-red-500/40 rounded-xl px-4 font-mono text-[var(--color-text-main)] focus:border-red-500 focus:outline-none"
                    />
                    <div className="flex gap-3">
                        <button
                            onClick={handleDelete}
                            disabled={confirmText !== 'DELETE' || deleting}
                            className="py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"
                        >
                            <Trash2 size={16} />
                            {deleting ? 'Deleting everything…' : 'Permanently delete'}
                        </button>
                        <button
                            onClick={() => { setConfirming(false); setConfirmText(''); }}
                            disabled={deleting}
                            className="py-2.5 px-4 rounded-xl border border-[var(--color-surface-border)] text-[var(--color-text-main)] font-bold text-sm"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default DangerZoneCard;
