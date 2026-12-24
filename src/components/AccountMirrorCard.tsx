import React, { useEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import { formatCurrency } from '../utils';

interface MirrorPair {
    accountId: string;
    debtId: string;
    name: string;
    debtBalance: number;
    accountBalance: number;
    drift: number;
    transactionIds: string[];
}

interface MirrorReport {
    applied: boolean;
    pairs: MirrorPair[];
    orphanedDebtIds: string[];
    totalTransactions: number;
    hasDrift: boolean;
    accountsRetired: number;
    alreadyRetiredCount: number;
}

/**
 * `DEBT_SPEC` Part 6 stage 4 — a report of cards saved as both an account and a
 * debt. Report only: applying the merge is paused on the server, so this offers
 * no control and only ever asks for the dry run.
 *
 * It renders nothing when no card is saved twice. Where the two saved copies
 * disagree it names the number the app uses — the debt's — so the difference is
 * seen rather than discovered later.
 */
const AccountMirrorCard: React.FC = () => {
    const [report, setReport] = useState<MirrorReport | null>(null);

    const call = async (): Promise<MirrorReport | null> => {
        const { httpsCallable } = await import('firebase/functions');
        const { functions } = await import('../config/firebase');
        const fn = httpsCallable(functions, 'reconcileAccountMirrors');
        const res = await fn({ apply: false });
        return res.data as MirrorReport;
    };

    // Dry run on mount, quiet on failure — the user did not ask for this check
    // and a function that is not deployed yet must not shout at them.
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const data = await call();
                if (!cancelled) setReport(data);
            } catch (err) {
                if (import.meta.env.DEV) console.error('[AccountMirrorCard] dry run failed', err);
            }
        })();
        return () => { cancelled = true; };
    }, []);


    const pending = (report?.pairs.length ?? 0) + (report?.orphanedDebtIds.length ?? 0);

    // Nothing duplicated, nothing deployed, or already merged → render nothing.
    if (!report || pending === 0) return null;

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-amber-500/40">
            <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-1 flex items-center gap-2">
                <Layers size={18} className="text-amber-500" /> {report.pairs.length > 0 ? 'Some cards are saved twice' : 'Old card links'}
            </h3>
            {report.pairs.length > 0 && (
                <p className="text-sm text-[var(--color-text-muted)] mb-4">
                    Each of these is stored as both an account and a debt. The app uses the
                    balance shown here and counts each card once.
                    {!report.hasDrift && (
                        <strong className="text-[var(--color-text-main)]"> You do not need to do anything.</strong>
                    )}
                </p>
            )}

            {report.pairs.length > 0 && (
                <div className="rounded-xl border border-[var(--color-surface-border)] divide-y divide-[var(--color-surface-border)] mb-4">
                    {report.pairs.map(p => {
                        const drifted = Math.abs(p.drift) > 0.005;
                        return (
                            <div key={p.accountId} className="flex items-center justify-between p-3 gap-3">
                                <div className="min-w-0">
                                    <div className="font-bold text-sm text-[var(--color-text-main)] truncate">{p.name}</div>
                                    <div className="text-[11px] text-[var(--color-text-muted)]">
                                        {p.transactionIds.length > 0
                                            ? `${p.transactionIds.length} purchase${p.transactionIds.length === 1 ? '' : 's'} saved on the other copy`
                                            : 'No purchases on the other copy'}
                                    </div>
                                </div>
                                <div className="text-right shrink-0">
                                    <div className="text-sm font-bold text-[var(--color-text-main)]">
                                        {formatCurrency(p.debtBalance)}
                                    </div>
                                    {/* The only place a human judgement is needed, so it is
                                        stated rather than resolved quietly. */}
                                    {drifted ? (
                                        <div className="text-[11px] text-amber-600 dark:text-amber-400 font-bold">
                                            other copy says {formatCurrency(p.accountBalance)}
                                        </div>
                                    ) : (
                                        <div className="text-[11px] text-[var(--color-text-muted)]">both copies agree</div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {report.hasDrift && (
                <p className="text-xs text-amber-700 dark:text-amber-400 mb-4">
                    Where the two copies disagree, check the balance with your card company. If the
                    number shown here is wrong, correct it in Debt Manager.
                </p>
            )}

            {report.orphanedDebtIds.length > 0 && (
                <p className="text-xs text-[var(--color-text-muted)]">
                    {report.orphanedDebtIds.length} card{report.orphanedDebtIds.length === 1 ? '' : 's'} still
                    point{report.orphanedDebtIds.length === 1 ? 's' : ''} at a second copy that is already gone.
                    No balance is affected.
                </p>
            )}
        </div>
    );
};

export default AccountMirrorCard;
