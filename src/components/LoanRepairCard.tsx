import React, { useEffect, useState } from 'react';
import { AlertTriangle, Wrench } from 'lucide-react';
import { formatCurrency } from '../utils';

interface DriftRow {
    debtId: string;
    name: string;
    currentBalance: number;
    understatedBy: number;
    transactionCount: number;
}

interface DriftReport {
    applied: boolean;
    totalUnderstated: number;
    debts: DriftRow[];
    alreadyRepairedCount: number;
}

/**
 * BL-O107 — the one-time correction for loans written down by their own
 * disbursement income.
 *
 * **This card is deliberately self-retiring.** It renders nothing when there is
 * no drift, which is the normal case for anyone who never used the Loan
 * Allocator and the permanent case for everyone once the correction has run. It
 * costs one callable on the Settings page and then disappears for good, rather
 * than becoming another maintenance button nobody dares press.
 *
 * Inspection remains available. Apply is paused until historical eligibility
 * and interruption-safe correction are established.
 */
const LoanRepairCard: React.FC = () => {
    const [report, setReport] = useState<DriftReport | null>(null);

    const call = async (): Promise<DriftReport | null> => {
        const { httpsCallable } = await import('firebase/functions');
        const { functions } = await import('../config/firebase');
        const fn = httpsCallable(functions, 'reconcileLoanAllocations');
        const res = await fn({ apply: false });
        return res.data as DriftReport;
    };

    // Dry run on mount. Quiet on failure: this is a check the user did not ask
    // for, and a missing function (not yet deployed) must not shout at them.
    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const data = await call();
                if (!cancelled) setReport(data);
            } catch (err) {
                if (import.meta.env.DEV) console.error('[LoanRepairCard] dry run failed', err);
            }
        })();
        return () => { cancelled = true; };
    }, []);


    // Nothing wrong, nothing deployed, or already fixed → render nothing.
    if (!report || report.totalUnderstated <= 0) return null;

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-amber-500/40">
            <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-1 flex items-center gap-2">
                <AlertTriangle size={18} className="text-amber-500" /> Loan allocation review
            </h3>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                These are historical correction estimates, not confirmed errors.
                Applying repairs is paused while eligibility is verified. Your records are unchanged.
            </p>

            <div className="rounded-xl border border-[var(--color-surface-border)] divide-y divide-[var(--color-surface-border)] mb-4">
                {report.debts.map(d => (
                    <div key={d.debtId} className="flex items-center justify-between p-3">
                        <div>
                            <div className="font-bold text-sm text-[var(--color-text-main)]">{d.name}</div>
                            <div className="text-[11px] text-[var(--color-text-muted)]">
                                {d.transactionCount} disbursement {d.transactionCount === 1 ? 'payment' : 'payments'} to review
                            </div>
                        </div>
                        <div className="text-right">
                            <div className="text-sm font-bold text-[var(--color-text-main)]">
                                {formatCurrency(d.currentBalance)} → {formatCurrency(d.currentBalance + d.understatedBy)}
                            </div>
                            <div className="text-[11px] text-amber-600 dark:text-amber-400 font-bold">
                                +{formatCurrency(d.understatedBy)}
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            <button
                disabled
                className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-60 text-white font-bold text-sm transition-colors flex items-center justify-center gap-2"
            >
                <Wrench size={16} />
                Loan repair paused
            </button>
        </div>
    );
};

export default LoanRepairCard;
