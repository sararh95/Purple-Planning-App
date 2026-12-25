import React from 'react';
import { useFinance } from '../context/FinanceContext';
import { useAuth } from '../context/AuthContext';
import { db } from '../config/firebase';
import { collection, collectionGroup, doc, getDocFromServer, getDocsFromServer, query, waitForPendingWrites, where } from 'firebase/firestore';
import { getTodayLocalDateString } from '../utils/dateUtils';
import { Download, FileJson, FileSpreadsheet } from 'lucide-react';
import toast from 'react-hot-toast';

// Unsaved changes get a short wait. Reading a large account on a slow connection gets longer,
// so a big backup is not marked incomplete for no reason.
const WRITE_WAIT_MS = 3000;
const READ_WAIT_MS = 20000;
const withExportTimeout = async <T,>(operation: Promise<T>, waitMs: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Export timed out')), waitMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const downloadBlob = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
};

const csvEscape = (v: unknown): string => {
    // date, type, category and description are text; amount remains numeric.
    let s = String(v ?? '');
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

/** Raw server reads retain fields omitted by screen mappings (BL-O224).
 * BNPL keeps the userId collection-group query/index (BL-O132 / BL-O138).
 * Receipts and commands are deliberately excluded: they must not be replayed.
 */
const DataExportCard: React.FC = () => {
    const finance = useFinance();
    const { user } = useAuth();
    const [isExporting, setIsExporting] = React.useState(false);

    const exportJSON = async () => {
        if (isExporting || !user) return;
        setIsExporting(true);
        try {
            const failedReads: string[] = [];
            const incompleteReasons: string[] = [];
            try {
                await withExportTimeout(waitForPendingWrites(db), WRITE_WAIT_MS);
            } catch {
                incompleteReasons.push('Pending writes could not be confirmed within 3 seconds.');
            }
            const requireSettled = (name: string, snap: { metadata: { hasPendingWrites: boolean } }) => {
                if (snap.metadata.hasPendingWrites) {
                    incompleteReasons.push(`Unconfirmed changes in ${name}.`);
                    throw new Error('Unconfirmed changes');
                }
            };
            const read = async <T,>(name: string, operation: () => Promise<T>, fallback: T): Promise<T> => {
                try { return await withExportTimeout(operation(), READ_WAIT_MS); }
                catch {
                    failedReads.push(name);
                    return fallback;
                }
            };
            const names = ['transactions', 'budgets', 'goals', 'accounts', 'subscriptions',
                'debts', 'deletedCards', 'incomeSources', 'sinkingFunds', 'loanAllocations', 'monthlyClosures', 'snapshots'];
            const [settings, bnplPlans, records] = await Promise.all([
                read('settings/preferences', async () => {
                    const snap = await getDocFromServer(doc(db, 'users', user.uid, 'settings', 'preferences'));
                    requireSettled('settings/preferences', snap);
                    return snap.exists() ? snap.data() : null;
                }, null),
                read('bnpl_plans', async () => {
                    const snap = await getDocsFromServer(query(
                        collectionGroup(db, 'bnpl_plans'), where('userId', '==', user.uid)
                    ));
                    requireSettled('bnpl_plans', snap);
                    return snap.docs.map(d => {
                        requireSettled('bnpl_plans', d);
                        const debtId = d.ref.parent.parent?.id;
                        if (!debtId) throw new Error('Missing BNPL provider path');
                        // The path wins over stale identity fields stored in the document.
                        return { ...d.data(), id: d.id, debtId };
                    });
                }, []),
                Promise.all(names.map(async name => [name, await read(name, async () => {
                    const snap = await getDocsFromServer(collection(db, 'users', user.uid, name));
                    requireSettled(name, snap);
                    return snap.docs.map(d => {
                        requireSettled(name, d);
                        return { ...d.data(), id: d.id };
                    });
                }, [])] as const)),
            ]);
            const exportComplete = failedReads.length === 0 && incompleteReasons.length === 0;
            const payload = {
                exportedAt: new Date().toISOString(), app: 'Purple Planning',
                ...Object.fromEntries(records), settings, bnplPlans,
                bnplPlansComplete: !failedReads.includes('bnpl_plans'),
                exportComplete, failedReads, incompleteReasons,
                omittedCollections: {
                    _paymentState: 'Server payment receipts; not portable and must not be replayed.',
                    goalCommands: 'Idempotency command log; current money is in goals and transactions.',
                    monthCloseCommands: 'Idempotency command log; results are in monthlyClosures and budgets.',
                    debtCorrectionCommands: 'Idempotency command log; results are in debts and transactions.',
                    usage: 'Server AI quota counters, not money records.',
                    pushSubs: 'Device push registrations, not money records; register again on the device.',
                    'settings/userPreferences': 'Retired legacy document; settings/preferences is authoritative.',
                },
            };
            downloadBlob(JSON.stringify(payload, null, 2),
                'purple-planning-export-' + getTodayLocalDateString() + '.json', 'application/json');
            if (exportComplete) toast.success('Full data export downloaded');
            else if (incompleteReasons.length) toast('Incomplete export downloaded: some changes are not yet confirmed by the server. Try again when you are online and saving has finished.', { icon: '\u26A0\uFE0F' });
            else toast('Incomplete export downloaded: some data could not be read. See failedReads in the file.', { icon: '\u26A0\uFE0F' });
        } finally {
            setIsExporting(false);
        }
    };

    const exportTransactionsCSV = () => {
        const header = ['date', 'type', 'category', 'description', 'amount'];
        const rows = [...finance.transactions]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(t => [t.date, t.type, t.category, t.description, t.amount].map(csvEscape).join(','));
        downloadBlob(
            [header.join(','), ...rows].join('\n'),
            `purple-planning-transactions-${getTodayLocalDateString()}.csv`,
            'text/csv'
        );
        toast.success(`${rows.length} transactions exported`);
    };

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-1 flex items-center gap-2">
                <Download size={18} /> Export Your Data
            </h3>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                Your data belongs to you. Download a full copy at any time.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
                <button
                    onClick={() => { void exportJSON(); }}
                    disabled={isExporting}
                    className="flex-1 py-3 px-4 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] hover:border-purple-500 transition-colors flex items-center justify-center gap-2 font-bold text-sm text-[var(--color-text-main)]"
                >
                    <FileJson size={16} /> Everything (JSON)
                </button>
                <button
                    onClick={exportTransactionsCSV}
                    className="flex-1 py-3 px-4 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] hover:border-purple-500 transition-colors flex items-center justify-center gap-2 font-bold text-sm text-[var(--color-text-main)]"
                >
                    <FileSpreadsheet size={16} /> Transactions (CSV)
                </button>
            </div>
        </div>
    );
};

export default DataExportCard;
