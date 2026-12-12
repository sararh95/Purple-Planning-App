import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ docs: new Map<string, any>(), batches: [] as any[][], failPart: 0 }));
vi.mock('firebase/firestore', () => {
    const ref = (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') });
    const snapshot = (path: string) => ({ ref: { path }, data: () => structuredClone(store.docs.get(path)) });
    return {
        doc: ref, collection: ref, query: (r: unknown) => r, where: () => undefined,
        deleteField: () => 'DELETE',
        getDocFromServer: async (r: { path: string }) => snapshot(r.path),
        getDocsFromServer: async (r: { path: string }) => ({ docs: [...store.docs.keys()]
            .filter(path => path.startsWith(`${r.path}/`)).map(snapshot) }),
        writeBatch: () => {
            const writes: any[] = [];
            return {
                update: (r: { path: string }, patch: object) => writes.push({ path: r.path, patch }),
                commit: async () => {
                    store.batches.push(writes);
                    if (store.batches.length === store.failPart) throw new Error('Synthetic refused batch');
                    for (const { path, patch } of writes) {
                        const next = { ...store.docs.get(path), ...patch };
                        if (next._categoryRename === 'DELETE') delete next._categoryRename;
                        store.docs.set(path, next);
                    }
                }
            };
        }
    };
});
import { updateIncomeSourceCommand } from '../../services/incomeSourceRename';

const base = 'users/qa';
const source = `${base}/incomeSources/source`;
const rowPath = (i: number) => `${base}/transactions/income-${i}`;
const rename = (name = 'New label') => updateIncomeSourceCommand({} as any, 'qa', 'source', { name }, date => date.startsWith('2029-'));
function seed(months: number, rowsPerMonth = 1) {
    store.docs.set(source, { name: 'Old label', pendingInvoices: [{ id: 'invoice' }] });
    for (let i = 0; i < months * rowsPerMonth; i++) {
        const m = Math.floor(i / rowsPerMonth);
        store.docs.set(rowPath(i), { type: 'income', category: 'Old label', sourceId: 'source', amount: 100,
            date: `${2030 + Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}-01` });
    }
}
beforeEach(() => { store.docs.clear(); store.batches = []; store.failPart = 0; });

describe('income source rename parts (BL-O218)', () => {
    it('keeps the first part, resumes from persisted old label after reload, and is safe twice', async () => {
        seed(19);
        store.failPart = 2;
        await expect(rename()).rejects.toThrow('Saved parts are kept');
        expect(store.docs.get(source)).toMatchObject({ name: 'New label', _categoryRename: { from: 'Old label', to: 'New label' } });
        expect([...store.docs.values()].filter(row => row.category === 'New label')).toHaveLength(15);
        expect([...store.docs.values()].filter(row => row.category === 'Old label')).toHaveLength(4);
        expect(store.batches[0].some(write => write.path === source)).toBe(true);
        const saved = structuredClone(store.docs.get(rowPath(0)));
        store.failPart = 0;
        await rename();
        expect([...store.docs.values()].filter(row => row.category === 'New label')).toHaveLength(19);
        expect(store.docs.get(source)).toEqual({ name: 'New label', pendingInvoices: [{ id: 'invoice' }] });
        expect(store.docs.get(rowPath(0))).toEqual(saved);
        const finished = structuredClone(store.docs);
        await rename();
        expect(store.docs).toEqual(finished);
    });

    it('bounds both distinct months and document writes, including many rows in one month', async () => {
        seed(31, 510);
        await rename();
        expect([...store.docs.values()].filter(row => row.category === 'New label')).toHaveLength(15810);
        for (const batch of store.batches) {
            expect(batch.length).toBeLessThanOrEqual(500);
            const months = new Set(batch.filter(write => write.path.includes('/transactions/')).map(write => store.docs.get(write.path).date.slice(0, 7)));
            expect(months.size).toBeLessThanOrEqual(15);
        }
    });

    it('preserves closed-month rows, custom categories, expenses and invoices', async () => {
        seed(3);
        store.docs.get(rowPath(0)).date = '2029-12-01';
        store.docs.get(rowPath(1)).category = 'Custom';
        store.docs.get(rowPath(2)).type = 'expense';
        const rows = structuredClone([...store.docs.entries()].filter(([path]) => path !== source));
        await rename();
        expect([...store.docs.entries()].filter(([path]) => path !== source)).toEqual(rows);
        expect(store.docs.get(source).pendingInvoices).toEqual([{ id: 'invoice' }]);
    });

    it('retains the original name and every row if the first part fails', async () => {
        seed(19);
        const before = structuredClone(store.docs);
        store.failPart = 1;
        await expect(rename()).rejects.toThrow('Save this source again');
        expect(store.docs).toEqual(before);
        store.failPart = 0;
        await rename();
        expect([...store.docs.values()].filter(row => row.category === 'New label')).toHaveLength(19);
    });
});
