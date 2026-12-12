import React, { useEffect, useState } from 'react';
import { Layers, Wrench } from 'lucide-react';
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
 * `DEBT_SPEC` Part 6 stage 4 — the one-time tidy-up that leaves each card saved
 * once instead of twice.
 *
 * Self-retiring, exactly like `LoanRepairCard`: it renders nothing when there is
 * nothing to merge, which is the permanent case for everyone once it has run and
 * the normal case for anyone who never created a card as an account.
 *
 * It reports before it writes, and this one deletes documents, so the report
 * matters more than usual. Where the two saved copies disagree the card says so
 * in plain terms and names the number that will survive — the debt's — rather
 * than resolving the difference quietly and letting it be discovered later.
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
                <Layers size={18} className="text-amber-500" /> Some cards are saved twice
            </h3>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                Each of these is stored as both an account and a debt — two copies of one card,
                which have to be kept matching by hand. Merging them keeps one copy.
                <strong className="text-[var(--color-text-main)]"> Nothing disappears from your
                Accounts screen</strong>: it already builds the card rows from your debts.
            </p>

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
                                            ? `${p.transactionIds.length} purchase${p.transactionIds.length === 1 ? '' : 's'} moved to the kept copy`
                                            : 'No purchases to move'}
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
                                            other copy said {formatCurrency(p.accountBalance)}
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
                    Where the two copies disagree, the balance shown above is the one that is kept —
                    it is the number your Debt Manager and payoff calculator already use.
                </p>
            )}

            {report.orphanedDebtIds.length > 0 && (
                <p className="text-xs text-[var(--color-text-muted)] mb-4">
                    {report.orphanedDebtIds.length} card{report.orphanedDebtIds.length === 1 ? '' : 's'} still
                    point{report.orphanedDebtIds.length === 1 ? 's' : ''} at a second copy that is already gone.
                    That link gets cleared too — no balance changes.
                </p>
            )}

            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                Applying repairs is paused. Your accounts and links are kept unchanged.
            </p>
            <button
                disabled
                className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2"
            >
                <Wrench size={16} />
                Mirror repair paused
            </button>
        </div>
    );
};

export default AccountMirrorCard;
