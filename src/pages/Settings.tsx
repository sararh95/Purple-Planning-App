import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import SnapshotsManager from '../components/SnapshotsManager';
import DataExportCard from '../components/DataExportCard';
// import RemindersCard from '../components/RemindersCard'; // dormant (see below)
import DangerZoneCard from '../components/DangerZoneCard';
import LoanRepairCard from '../components/LoanRepairCard';
import AccountMirrorCard from '../components/AccountMirrorCard';

const SettingsScreen: React.FC = () => {
    // Guards a double-click: the wipe is a single server call now, but it is not
    // instant, and firing it twice would race the redirect.
    const [isClearing, setIsClearing] = useState(false);
    const { user } = useAuth();
    return (
        <>
            <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                <div>
                    <h2 className="text-2xl font-bold text-[var(--color-text-main)]">Settings</h2>
                    <p className="text-sm text-[var(--color-text-muted)]">Manage your account and preferences.</p>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-8">
                <div className="max-w-[800px] mx-auto w-full flex flex-col gap-6">

                    {/* Profile Settings */}
                    <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
                        <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-4">Profile</h3>
                        <div className="flex items-center gap-4 mb-6">
                            <div
                                className="size-16 max-md:shrink-0 flex items-center justify-center bg-primary text-white font-bold rounded-full bg-center bg-cover border border-surface-border"
                                style={{
                                    backgroundImage: user?.photoURL ? `url("${user.photoURL}")` : undefined
                                }}
                            >{!user?.photoURL && (user?.displayName || user?.email?.split('@')[0] || 'User')
          .trim().split(/\s+/).map(part => Array.from(part)[0]).slice(0, 2).join('').toUpperCase()}</div>
                            <div className="max-md:min-w-0 max-md:[overflow-wrap:anywhere]">
                                <h4 className="font-bold text-[var(--color-text-main)]">
                                    {user?.displayName || user?.email?.split('@')[0] || 'User'}
                                </h4>
                                <p className="text-sm text-[var(--color-text-muted)]">
                                    {user?.email || 'No email'}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Data Management & Snapshots */}
                    <SnapshotsManager />

                    {/* Bill reminders — DORMANT by Sara's request (2026-07-12).
                        Re-enable: uncomment this + the exports in
                        functions/src/index.ts, then deploy. */}
                    {/* <RemindersCard /> */}

                    {/* BL-O107 one-time loan correction. Renders nothing unless there
                        is drift to fix, and nothing again once it has been applied. */}
                    <LoanRepairCard />
                    <AccountMirrorCard />

                    {/* Data portability */}
                    <DataExportCard />

                    {/* Account deletion */}
                    <DangerZoneCard />

                    {/* "Cloud Sync / Migrate to Cloud" card removed (BL-031):
                        it migrated localStorage-era data that logout now wipes
                        — it could only do nothing or overwrite live data with
                        stale records. Data has synced to Firestore automatically
                        since the cloud migration. */}

                    {/* Data Management */}
                    <div className="p-6 rounded-2xl bg-red-500/5 border border-red-500/20">
                        <div className="flex items-center gap-3 mb-2 text-red-500">
                            <span className="material-symbols-outlined">delete_forever</span>
                            <h3 className="text-lg font-bold">⚠️ Clear All Data</h3>
                        </div>
                        <p className="text-xs text-[var(--color-text-muted)] mb-4">
                            This deletes everything you have saved and returns you to onboarding.
                            Your sign-in stays — use “Delete my account” above to remove that too.
                        </p>
                        <button
                            onClick={async () => {
                                // BL-O88 shape: the handler is async, so without this a second
                                // click during the round-trip fires a second wipe.
                                if (isClearing) return;

                                if (!window.confirm("⚠️ DELETE ALL DATA?\n\nThis will permanently delete:\n• All transactions\n• All goals\n• All budgets\n• All accounts\n• All subscriptions\n• All debts\n• All income sources\n• All sinking funds\n• All settings\n\nYou will be reset to onboarding.\n\nThis CANNOT be undone!")) {
                                    return;
                                }

                                if (!window.confirm("Are you ABSOLUTELY SURE? This is your last chance!")) {
                                    return;
                                }

                                setIsClearing(true);
                                try {
                                    // BL-O68: this used to loop over a hardcoded list of eight
                                    // collections with the client SDK. It missed five that exist
                                    // (loanAllocations, monthlyClosures, snapshots, usage,
                                    // pushSubs) and could not touch BNPL plans at all — a client
                                    // deleteDoc on a parent leaves its subcollections behind. It
                                    // then claimed "All data deleted!" and sent you to onboarding,
                                    // where the surviving monthlyClosures re-locked months and the
                                    // orphaned plans reattached to any debt reusing an id.
                                    //
                                    // The server does it now, with recursiveDelete over the whole
                                    // users/{uid} tree. NOT deleteMyAccount — that would delete the
                                    // sign-in too, and this button resets an account rather than
                                    // erasing one.
                                    const { httpsCallable } = await import('firebase/functions');
                                    const { functions } = await import('../config/firebase');

                                    await httpsCallable(functions, 'clearMyData')();

                                    // Only local caches. The redirect to onboarding is reactive:
                                    // FinanceContext maps a missing settings doc to
                                    // onboardingCompleted = false.
                                    localStorage.clear();
                                    // BL-O34: a toast rather than a blocking alert. It outlives the redirect to
                                    // onboarding because <Toaster> lives at the app root, above the router.
                                    toast.success('All data deleted. Your account is still here — taking you to onboarding.', { duration: 6000 });
                                } catch (error: any) {
                                    console.error('Clear data error:', error);
                                    // Deliberately does NOT say "nothing was changed".
                                    // recursiveDelete is not atomic, so a failure part-way
                                    // through leaves some data already gone. Claiming
                                    // otherwise would be the same false reassurance as the
                                    // old unconditional "All data deleted!" (BL-O68).
                                    toast.error('Could not finish clearing your data: ' + (error?.message || 'unknown error') + ' - some of it may already be gone. Run it again to finish.', { duration: 8000 });
                                } finally {
                                    setIsClearing(false);
                                }
                            }}
                            disabled={isClearing}
                            className="px-4 py-2 bg-red-500/10 text-red-500 hover:bg-red-500 hover:text-white border border-red-500/20 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isClearing ? 'Clearing…' : '🗑️ Clear All Data & Reset'}
                        </button>
                    </div>


                </div>
            </main>
        </>
    );
};

export default SettingsScreen;
