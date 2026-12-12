import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// Exercise the real download handlers and rendered avatar sources. Only external
// boundaries (Firestore, browser download, context) are replaced with fixtures.
const fixture = vi.hoisted(() => ({
    user: { uid: 'export-user', displayName: 'Example Person', email: 'example-person@example.com', photoURL: '' },
    settings: { currency: 'USD', budgetIncomeByMonth: { '2026-11': { manualIncome: 3000 } },
        budgetStrategy: 'zero-based', budgetActive: true, debtStrategy: 'snowball', futurePreference: { keep: false } },
    failed: '', reads: [] as string[], cacheReads: [] as string[],
    pendingSnapshots: [] as string[], pendingDocuments: [] as string[], stalledReads: false,
    waitForWrites: vi.fn<() => Promise<void>>(),
    transactions: [] as Record<string, unknown>[],
    success: vi.fn(), warning: vi.fn(),
}));
vi.mock('react', async original => {
    const actual = await original<typeof import('react')>();
    const useState = (initial: unknown) => [initial, () => undefined];
    return { ...actual, useState, default: { ...actual, useState } };
});
vi.mock('../../config/firebase', () => ({ db: {} }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('../../hooks/useSettings', () => ({ useSettings: () => ({ settings: { currency: 'USD', theme: 'dark' } }) }));
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => ({
    transactions: fixture.transactions, budgets: [], goals: [], accounts: [], subscriptions: [], debts: [],
    allBNPLPlans: [], incomeSources: [], sinkingFunds: [], loanAllocations: [], monthlyClosures: [],
}) }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(fixture.warning, { success: fixture.success }) }));
vi.mock('react-router-dom', () => ({
    Link: ({ children }: { children: React.ReactNode }) => <a href="#/">{children}</a>,
    useLocation: () => ({ pathname: '/settings' }), useNavigate: () => () => undefined,
}));
vi.mock('../../components/SnapshotsManager', () => ({ default: () => null }));
vi.mock('../../components/DangerZoneCard', () => ({ default: () => null }));
vi.mock('../../components/LoanRepairCard', () => ({ default: () => null }));
vi.mock('../../components/AccountMirrorCard', () => ({ default: () => null }));
vi.mock('../../components/gamification/StreakCounter', () => ({ StreakCounter: () => null }));
vi.mock('firebase/firestore', () => {
    const collection = (_db: unknown, ...parts: string[]) => parts.join('/');
    const metadata = (target: string, fromCache: boolean, document = false) => ({
        fromCache, hasPendingWrites: (document ? fixture.pendingDocuments : fixture.pendingSnapshots).includes(target),
    });
    const getDocs = async (target: string, fromCache = false) => {
        (fromCache ? fixture.cacheReads : fixture.reads).push(target);
        if (fixture.stalledReads) return new Promise<never>(() => {});
        if (target.endsWith(fixture.failed) && fixture.failed) throw new Error('Synthetic read failure');
        if (target === 'bnpl_plans') return { metadata: metadata(target, fromCache), docs: ['alpha', 'beta'].map(owner => ({
            metadata: metadata(target, fromCache, true),
            id: 'same-plan', ref: { parent: { parent: { id: owner } } },
            data: () => ({ id: 'untrusted-id', debtId: 'untrusted-owner', userId: 'export-user', merchant: 'Same shop',
                totalAmount: 100, remainingBalance: 0, status: 'completed', installments: [{ id: 'one', amount: 100, status: 'paid' }] }),
        })) };
        const name = target.split('/').pop();
        return { metadata: metadata(target, fromCache), docs: [{ metadata: metadata(target, fromCache, true),
            id: `${name}-id`, data: () => ({ id: 'untrusted-id', storedOnly: fromCache ? 'stale-cache' : name }) }] };
    };
    const getDoc = async (target: string, fromCache = false) => {
        (fromCache ? fixture.cacheReads : fixture.reads).push(target);
        if (fixture.stalledReads) return new Promise<never>(() => {});
        if (fixture.failed && target.endsWith(fixture.failed)) throw new Error('Synthetic read failure');
        return { metadata: metadata(target, fromCache), exists: () => true,
            data: () => fromCache ? { currency: 'stale-cache' } : fixture.settings };
    };
    return { collection, doc: collection, collectionGroup: (_db: unknown, name: string) => name,
        query: (target: string) => target, where: () => undefined,
        getDocs: (target: string) => getDocs(target, true), getDocsFromServer: (target: string) => getDocs(target),
        getDoc: (target: string) => getDoc(target, true), getDocFromServer: (target: string) => getDoc(target),
        waitForPendingWrites: fixture.waitForWrites };
});
import DataExportCard from '../../components/DataExportCard';
import Settings from '../../pages/Settings';
import Sidebar from '../../components/Sidebar';

type Element = { type: unknown; props: Record<string, any> };
function* walk(node: unknown): Generator<Element> {
    if (Array.isArray(node)) { for (const child of node) yield* walk(child); return; }
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    yield node as Element;
    yield* walk((node as Element).props.children);
}
let downloaded: Blob | undefined;
function clickDownload(kind: 'JSON' | 'CSV') {
    const buttons = [...walk(DataExportCard({}))].filter(el => el.type === 'button');
    buttons[kind === 'JSON' ? 0 : 1].props.onClick();
}
async function download(kind: 'JSON' | 'CSV') {
    clickDownload(kind);
    await vi.waitFor(() => expect(downloaded).toBeDefined());
    return downloaded!.text();
}
beforeEach(() => {
    vi.clearAllMocks(); fixture.failed = ''; fixture.reads = []; fixture.transactions = [];
    fixture.cacheReads = []; fixture.pendingSnapshots = []; fixture.pendingDocuments = []; fixture.stalledReads = false;
    fixture.waitForWrites.mockReset().mockResolvedValue(undefined);
    fixture.user.displayName = 'Example Person'; fixture.user.email = 'example-person@example.com';
    fixture.user.photoURL = ''; downloaded = undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { downloaded = blob as Blob; return 'blob:synthetic'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.stubGlobal('document', { createElement: () => ({ click: () => undefined }) });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('BL-O224 JSON backup', () => {
    it('keeps equal completed plans attached to their actual provider paths', async () => {
        const payload = JSON.parse(await download('JSON'));
        expect(payload.bnplPlans).toHaveLength(2);
        expect(payload.bnplPlans.map((p: Record<string, unknown>) => [p.id, p.debtId])).toEqual([
            ['same-plan', 'alpha'], ['same-plan', 'beta'],
        ]);
        expect(payload.bnplPlans[0].installments).toEqual([{ id: 'one', amount: 100, status: 'paid' }]);
    });
    it('exports every stored preferences key from the server without screen mapping', async () => {
        const payload = JSON.parse(await download('JSON'));
        expect(payload.settings).toEqual(fixture.settings);
        expect(fixture.reads).toContain('users/export-user/settings/preferences');
    });
    it('preserves raw money collections and snapshot history, with document IDs', async () => {
        const payload = JSON.parse(await download('JSON'));
        for (const name of ['transactions', 'budgets', 'goals', 'accounts', 'subscriptions', 'debts',
            'incomeSources', 'sinkingFunds', 'loanAllocations', 'monthlyClosures', 'snapshots']) {
            expect(payload[name], name).toEqual([{ id: `${name}-id`, storedOnly: name }]);
        }
        expect(payload.exportComplete).toBe(true);
        expect(fixture.reads).toHaveLength(13);
        expect(fixture.cacheReads).toEqual([]);
        expect(payload.omittedCollections).toMatchObject({ _paymentState: expect.any(String), goalCommands: expect.any(String) });
    });
    it.each(['bnpl_plans', 'preferences', 'budgets', 'snapshots'])('marks file and message incomplete when %s fails', async failed => {
        fixture.failed = failed;
        const payload = JSON.parse(await download('JSON'));
        expect(payload.exportComplete).toBe(false);
        expect(payload.failedReads).toContain(failed === 'preferences' ? 'settings/preferences' : failed);
        expect(fixture.success).not.toHaveBeenCalled();
        expect(fixture.warning.mock.calls[0][0]).toMatch(/incomplete/i);
    });
    it('waits for pending writes before starting server reads', async () => {
        let settle!: () => void;
        fixture.waitForWrites.mockImplementation(() => new Promise<void>(resolve => { settle = resolve; }));
        clickDownload('JSON');
        await Promise.resolve();
        expect(fixture.reads).toEqual([]);
        expect(downloaded).toBeUndefined();
        settle();
        await vi.waitFor(() => expect(downloaded).toBeDefined());
        expect(JSON.parse(await downloaded!.text()).exportComplete).toBe(true);
        expect(fixture.success).toHaveBeenCalledOnce();
    });
    it('marks the backup incomplete after three seconds of unsettled writes', async () => {
        vi.useFakeTimers();
        let settle!: () => void;
        fixture.waitForWrites.mockImplementation(() => new Promise<void>(resolve => { settle = resolve; }));
        clickDownload('JSON');
        await vi.advanceTimersByTimeAsync(2999);
        expect(downloaded).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        const payload = JSON.parse(await downloaded!.text());
        expect(payload.exportComplete).toBe(false);
        expect(payload.incompleteReasons.join(' ')).toMatch(/pending writes.*3 seconds/i);
        expect(fixture.success).not.toHaveBeenCalled();
        expect(fixture.warning.mock.calls[0][0]).toMatch(/incomplete.*not.*confirmed/i);
        settle();
        await vi.advanceTimersByTimeAsync(3000);
        expect(URL.createObjectURL).toHaveBeenCalledOnce();
    });
    it('marks the backup incomplete when waiting for writes rejects', async () => {
        fixture.waitForWrites.mockRejectedValue(new Error('Synthetic auth change'));
        const payload = JSON.parse(await download('JSON'));
        expect(payload.exportComplete).toBe(false);
        expect(payload.incompleteReasons.join(' ')).toMatch(/pending writes.*not.*confirmed/i);
        expect(fixture.success).not.toHaveBeenCalled();
        expect(fixture.warning.mock.calls[0][0]).toMatch(/incomplete.*not.*confirmed/i);
    });
    it('finishes an incomplete download offline even when writes and reads never settle', async () => {
        vi.useFakeTimers();
        fixture.waitForWrites.mockImplementation(() => new Promise<void>(() => {}));
        fixture.stalledReads = true;
        clickDownload('JSON');
        // 3 s for unsaved changes, then 20 s for the reads.
        await vi.advanceTimersByTimeAsync(22999);
        expect(downloaded).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(downloaded).toBeDefined();
        const payload = JSON.parse(await downloaded!.text());
        expect(payload.exportComplete).toBe(false);
        expect(payload.failedReads).toHaveLength(13);
        expect(fixture.warning.mock.calls[0][0]).toMatch(/incomplete/i);
        expect(fixture.success).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
    it.each([
        ['snapshot', 'settings/preferences'], ['snapshot', 'bnpl_plans'], ['document', 'bnpl_plans'],
        ['snapshot', 'transactions'], ['document', 'transactions'], ['snapshot', 'snapshots'], ['document', 'snapshots'],
    ])('rejects pending writes in a %s for %s even after the initial wait', async (kind, name) => {
        const target = name === 'bnpl_plans' ? name : `users/export-user/${name}`;
        (kind === 'snapshot' ? fixture.pendingSnapshots : fixture.pendingDocuments).push(target);
        const payload = JSON.parse(await download('JSON'));
        expect(payload.exportComplete).toBe(false);
        expect(payload.failedReads).toContain(name);
        expect(payload.incompleteReasons.join(' ')).toContain(name);
        expect(payload.incompleteReasons.join(' ')).toMatch(/unconfirmed/i);
        if (name === 'bnpl_plans') expect(payload.bnplPlansComplete).toBe(false);
        expect(fixture.success).not.toHaveBeenCalled();
        expect(fixture.warning.mock.calls[0][0]).toMatch(/incomplete.*not.*confirmed/i);
    });
});

describe('BL-O227 CSV', () => {
    it.each(['=1+1', '+SUM(A1)', '-1+1', '@SUM(A1)', '\tformula', '\rformula'])('neutralizes text starting with %j and keeps negative amounts numeric', async value => {
        fixture.transactions = [{ date: '2026-11-05', type: value, category: value, description: value, amount: -12.5 }];
        const csv = await download('CSV');
        const escaped = /[",\n\r]/.test(value) ? `"'${value.replace(/"/g, '""')}"` : `'${value}`;
        expect(csv).toBe(`date,type,category,description,amount\n2026-11-05,${escaped},${escaped},${escaped},-12.5`);
    });
    it('quotes punctuation and escapes date as text too', async () => {
        fixture.transactions = [{ date: '=TODAY()', type: 'expense', category: 'Food, home', description: 'a "quote"\nnext', amount: 0 }];
        expect(await download('CSV')).toBe('date,type,category,description,amount\n\'=TODAY(),expense,"Food, home","a ""quote""\nnext",0');
    });
});

describe('BL-O225 avatar source', () => {
    describe.each([['Sidebar', Sidebar], ['Settings', Settings]] as const)('%s initials', (_name, Component) => {
        it.each([
            ['emoji', '\u{1F600} Person', 'unused@example.test', '\u{1F600}P'],
            ['supplementary letter', '\u{10428} Person', 'unused@example.test', '\u{10400}P'],
            ['accented letter', '\u00C9lodie Person', 'unused@example.test', '\u00C9P'],
            ['one word', 'Solo', 'unused@example.test', 'S'],
            ['empty name', '', '', 'U'],
            ['email only', '', 'mail-only@example.test', 'M'],
        ])('renders whole initials for %s', (_case, displayName, email, expected) => {
            fixture.user.displayName = displayName;
            fixture.user.email = email;
            expect(renderToStaticMarkup(<Component />)).toContain(`>${expected}</div>`);
        });
    });
    it.each([['Sidebar', Sidebar], ['Settings', Settings]] as const)('%s draws local initials without an external identity URL', (_name, Component) => {
        const html = renderToStaticMarkup(<Component />);
        expect(html).not.toContain('ui-avatars.com');
        expect(html).toMatch(/>EP<\//);
    });
    it.each([['Sidebar', Sidebar], ['Settings', Settings]] as const)('%s retains a real photo', (_name, Component) => {
        fixture.user.photoURL = 'https://photos.example.test/profile.png';
        expect(renderToStaticMarkup(<Component />)).toContain('https://photos.example.test/profile.png');
    });
});
