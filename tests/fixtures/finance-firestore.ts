// Controlled Firestore boundary: real provider/components, deliberately delayed
// snapshots (including callbacks delivered after unsubscribe), and captured writes.
type Target = { path: string; filters?: any[] };
const observers: { target: Target; next: Function; error?: Function; active: boolean }[] = [];
const records = new Map<string, any>();
const writes: any[] = [];
let holdWrites = false;
const pendingWrites: { path: string; resolve: Function; reject: Function; rollback: Function }[] = [];
export const deleteField = () => ({ __deleteField: true });
export const collection = (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') });
export const doc = collection;
export const collectionGroup = (_db: unknown, name: string) => ({ path: `group/${name}` });
export const where = (...args: any[]) => args;
export const query = (target: Target, ...filters: any[]) => ({ ...target, filters });
const snapshot = (target: Target, data: any[]) => {
    const docs = data.map((value) => ({ id: value.__docId || value.id, data: () => value, metadata: { fromCache: false, hasPendingWrites: false }, ref: { parent: { parent: { id: value.debtId } } } }));
    return { docs, empty: !docs.length, exists: () => !!data.length, data: () => data[0], metadata: { fromCache: false, hasPendingWrites: false } };
};
export function onSnapshot(target: Target, ...args: any[]) {
    const offset = typeof args[0] === 'function' ? 0 : 1;
    const observer = { target, next: args[offset], error: args[offset + 1], active: true };
    observers.push(observer);
    return () => { observer.active = false; };
}
function write(kind: string, target: Target, value?: any) {
    const before = records.get(target.path);
    writes.push({ kind, path: target.path, value });
    if (kind === 'delete') records.delete(target.path);
    else {
        const next = { ...records.get(target.path), ...value };
        for (const key of Object.keys(next)) if (next[key]?.__deleteField) delete next[key];
        records.set(target.path, next);
    }
    if (holdWrites) return new Promise<void>((resolve, reject) => pendingWrites.push({ path: target.path, resolve, reject, rollback: () => before === undefined ? records.delete(target.path) : records.set(target.path, before) }));
    return Promise.resolve();
}
export const setDoc = (target: Target, value: any) => write('set', target, value);
export const updateDoc = (target: Target, value: any) => write('update', target, value);
export const deleteDoc = (target: Target) => write('delete', target);
export const writeBatch = () => {
    const pending: any[] = [];
    return {
        set: (target: Target, value: any) => pending.push(['set', target, value]),
        update: (target: Target, value: any) => pending.push(['update', target, value]),
        delete: (target: Target) => pending.push(['delete', target]),
        commit: () => Promise.all(pending.map(([kind, target, value]) => write(kind, target, value)))
    };
};
export const getDocs = async (target: Target) => snapshot(target, []);
// The app reads some collections straight from the server; the harness has no server.
export const getDocsFromServer = getDocs;
export const waitForPendingWrites = async () => {};
export const getDoc = async (target: Target) => {
    const value = records.get(target.path);
    await new Promise(resolve => setTimeout(resolve, 20));
    return { exists: () => value !== undefined, data: () => value, metadata: { fromCache: false, hasPendingWrites: false } };
};
export const getDocFromServer = getDoc;
let transactionQueue = Promise.resolve();
export const runTransaction = (_db: any, callback: any) => {
    const operation = transactionQueue.then(async () => {
        const batch = writeBatch();
        const result = await callback({ get: getDoc, set: batch.set, update: batch.update, delete: batch.delete });
        await batch.commit();
        return result;
    });
    transactionQueue = operation.catch(() => {});
    return operation;
};
(window as any).firestoreHarness = {
    writes,
    holdWrites: () => { holdWrites = true; },
    settleWrites: (success: boolean) => { holdWrites = false; for (const pending of pendingWrites.splice(0)) { if (success) pending.resolve(); else { pending.rollback(); pending.reject(new Error('Synthetic refused write')); } } },
    settleWrite(path: string, success: boolean) {
        const index = pendingWrites.findIndex(pending => pending.path === path);
        if (index === -1) return false;
        const [pending] = pendingWrites.splice(index, 1);
        if (success) pending.resolve();
        else {
            pending.rollback();
            pending.reject(new Error('Synthetic refused write'));
        }
        return true;
    },
    seed: (path: string, value: any) => records.set(path, value),
    record: (path: string) => records.get(path),
    subscriptions: () => observers.filter(o => o.active).map(o => o.target),
    deliver(uid: string, name: string, data: any[] = [], stale = false, fromCache = false) {
        const path = name === 'bnpl_plans' ? 'group/bnpl_plans' : `users/${uid}/${name}`;
        for (const o of [...observers]) {
            if (o.target.path !== path || (!stale && !o.active)) continue;
            if (name === 'bnpl_plans' && !o.target.filters?.some(f => f[0] === 'userId' && f[2] === uid)) continue;
            for (const row of data) records.set(`${path}/${row.__docId || row.id}`, row);
            const value = snapshot(o.target, data);
            value.metadata.fromCache = fromCache;
            o.next(value);
        }
    },
    // As in the SDK, an error ends the listener.
    fail(uid: string, name: string, code?: string) {
        for (const o of observers.filter(o => o.active && o.target.path === `users/${uid}/${name}`)) {
            o.active = false;
            o.error?.(Object.assign(new Error('Synthetic read failure'), code ? { code } : {}));
        }
    }
};
