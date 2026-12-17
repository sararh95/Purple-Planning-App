import React, { useState, useEffect } from 'react';
import { useFinance } from '../context/FinanceContext';
import { Snapshot } from '../types';
import { collection, query, where, getDocs, onSnapshot } from 'firebase/firestore';
import { db } from '../config/firebase';
import { useAuth } from '../context/AuthContext';
import { format } from 'date-fns';
import { Save, RotateCcw, Trash2, Clock, Plus, AlertCircle, Check } from 'lucide-react';
import { SNAPSHOT_RESTORE_ENABLED, SNAPSHOT_RESTORE_DISABLED_MESSAGE } from '../config/features';
import toast from 'react-hot-toast';

/**
 * BL-O100: `format(new Date(x), …)` throws RangeError on a missing or malformed
 * `createdAt`, and the throw happens during render — so ONE bad snapshot row
 * took down the whole Settings page through the error boundary, including the
 * Export button (the actual backup) and the Danger Zone. Found by seeding a
 * snapshot without `createdAt` while testing the clear-data path.
 *
 * Degrade to a placeholder instead: a snapshot with an unreadable date is still
 * worth listing and deleting.
 */
const safeFormat = (value: unknown, pattern: string, fallback = 'Date unknown'): string => {
    if (typeof value !== 'string' && typeof value !== 'number') return fallback;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? fallback : format(d, pattern);
};

const SnapshotsManager: React.FC = () => {
    const { user } = useAuth();
    const { createSnapshot, restoreSnapshot, deleteSnapshot } = useFinance();

    const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
    const [loading, setLoading] = useState(true);
    const [isCreating, setIsCreating] = useState(false);

    // Create Form State
    const [newName, setNewName] = useState('');
    const [newDesc, setNewDesc] = useState('');

    useEffect(() => {
        if (!user) return;

        const q = query(
            collection(db, 'users', user.uid, 'snapshots')
            // Add orderBy if your indexes allow it, otherwise sort in client for MVP
            // orderBy('createdAt', 'desc') 
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
            const data = snapshot.docs.map(doc => ({
                id: doc.id,
                ...doc.data()
            })) as Snapshot[];

            // Client-side sort to avoid index requirements for now
            data.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

            setSnapshots(data);
            setLoading(false);
        });

        return () => unsubscribe();
    }, [user]);

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newName.trim()) return;

        try {
            await createSnapshot(newName, newDesc);
            setNewName('');
            setNewDesc('');
            setIsCreating(false);
        } catch (error) {
            console.error(error);
        }
    };

    const handleRestore = async (snapshot: Snapshot) => {
        if (!SNAPSHOT_RESTORE_ENABLED) {
            toast.error(SNAPSHOT_RESTORE_DISABLED_MESSAGE);
            return;
        }
        if (confirm(`Are you sure you want to restore "${snapshot.name}"? \n\nThis will OVERWRITE your current data with the data from ${safeFormat(snapshot.createdAt, 'PPP')}.`)) {
            await restoreSnapshot(snapshot.id);
        }
    };

    const handleDelete = async (id: string) => {
        if (confirm('Are you sure you want to delete this snapshot?')) {
            await deleteSnapshot(id);
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex justify-between items-center bg-[var(--color-surface-elevated)] p-6 rounded-3xl border border-[var(--color-surface-border)] shadow-sm">
                <div>
                    <h2 className="text-xl font-bold flex items-center gap-2 text-[var(--color-text-main)]">
                        <Clock className="text-purple-500" />
                        Snapshots & Scenarios
                    </h2>
                    <p className="text-sm text-[var(--color-text-muted)] mt-1">
                        {SNAPSHOT_RESTORE_ENABLED
                            ? 'Save your current financial state before testing new strategies.'
                            : 'Keep a dated record of your finances. Restoring is off — use Settings → Export to back up.'}
                    </p>
                </div>
                <button
                    onClick={() => setIsCreating(!isCreating)}
                    className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-purple-500 to-pink-500 text-white rounded-xl font-bold hover:opacity-90 transition-opacity shadow-lg shadow-purple-500/20"
                >
                    <Plus size={18} />
                    {isCreating ? 'Cancel' : 'New Snapshot'}
                </button>
            </div>

            {/* Create Form */}
            {isCreating && (
                <div className="bg-[var(--color-background-surface)] p-6 rounded-3xl border border-purple-500/30 shadow-xl animate-in fade-in slide-in-from-top-4">
                    <form onSubmit={handleCreate} className="space-y-4">
                        <h3 className="font-bold text-[var(--color-text-main)]">Create New Snapshot</h3>
                        <div>
                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-1 uppercase">Name</label>
                            <input
                                type="text"
                                value={newName}
                                onChange={e => setNewName(e.target.value)}
                                placeholder="e.g. Before buying a boat"
                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-purple-500 focus:outline-none"
                                autoFocus
                            />
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-1 uppercase">Description (Optional)</label>
                            <input
                                type="text"
                                value={newDesc}
                                onChange={e => setNewDesc(e.target.value)}
                                placeholder="Testing aggressive avalanche strategy..."
                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-purple-500 focus:outline-none"
                            />
                        </div>
                        <div className="flex justify-end pt-2">
                            <button
                                type="submit"
                                disabled={!newName.trim()}
                                className="px-6 py-2 bg-purple-500 text-white rounded-xl font-bold disabled:opacity-50 hover:bg-purple-600 transition-colors"
                            >
                                <div className="flex items-center gap-2">
                                    <Save size={18} />
                                    Save Snapshot
                                </div>
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Snapshot List */}
            <div className="grid gap-3">
                {loading ? (
                    <div className="text-center p-8 text-[var(--color-text-muted)]">Loading snapshots...</div>
                ) : snapshots.length === 0 ? (
                    <div className="text-center p-8 border-2 border-dashed border-[var(--color-surface-border)] rounded-3xl text-[var(--color-text-muted)]">
                        No snapshots yet. Create one to safeguard your data!
                    </div>
                ) : (
                    snapshots.map(snap => (
                        <div key={snap.id} className="group flex min-w-0 items-center justify-between p-4 bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] rounded-2xl hover:border-purple-500/50 transition-colors shadow-sm">
                            <div className="flex min-w-0 items-start gap-4">
                                <div className="p-3 rounded-xl bg-[var(--color-background-light)] text-purple-500">
                                    <Save size={20} />
                                </div>
                                <div className="min-w-0 [overflow-wrap:anywhere]">
                                    <h4 className="font-bold text-[var(--color-text-main)]">{snap.name}</h4>
                                    {snap.description && <p className="text-xs text-[var(--color-text-muted)] mt-0.5">{snap.description}</p>}
                                    <div className="flex items-center gap-2 mt-2">
                                        <span className="text-[10px] font-mono bg-[var(--color-background-light)] px-1.5 py-0.5 rounded text-[var(--color-text-muted)] border border-[var(--color-surface-border)]">
                                            {safeFormat(snap.createdAt, 'MMM d, yyyy • h:mm a')}
                                        </span>
                                        <span className="text-[10px] text-[var(--color-text-muted)]">
                                            {/* BL-O100: `snap.data.debts.length` assumed every stored
                                                snapshot is complete. One row without `data` threw during
                                                render and the error boundary took the entire Settings
                                                page with it — Export and Danger Zone included. */}
                                            {snap.data?.debts?.length ?? 0} Debts • {snap.data?.budgets?.length ?? 0} Budgets
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                                {/* BL-O48: restore is switched off — see src/config/features.ts.
                                    The button is removed rather than disabled, because a greyed
                                    button invites a click and this one could corrupt data. */}
                                {SNAPSHOT_RESTORE_ENABLED && (
                                    <button
                                        onClick={() => handleRestore(snap)}
                                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-500 bg-emerald-500/10 hover:bg-emerald-500/20 rounded-lg transition-colors border border-emerald-500/20"
                                        title="Restore this version"
                                    >
                                        <RotateCcw size={14} />
                                        Restore
                                    </button>
                                )}
                                <button
                                    onClick={() => handleDelete(snap.id)}
                                    className="p-2 text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors"
                                    title="Delete snapshot"
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
};

export default SnapshotsManager;
