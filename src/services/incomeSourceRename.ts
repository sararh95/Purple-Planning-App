import { collection, deleteField, doc, getDocFromServer, getDocsFromServer, query, where, writeBatch, type Firestore } from 'firebase/firestore';

/** Labels may save in parts. Keep the old label on the source until all parts
 * finish so a fresh tab can resume after the source name has already changed. */
export async function updateIncomeSourceCommand(db: Firestore, uid: string, id: string, updates: Record<string, unknown>, isMonthLocked: (date: string) => boolean) {
    const sourceRef = doc(db, 'users', uid, 'incomeSources', id);
    const source = (await getDocFromServer(sourceRef)).data();
    if (!source) throw new Error('This income source no longer exists.');
    const pending = source._categoryRename as { from: string; to: string } | undefined;
    const name = typeof updates.name === 'string' ? updates.name : source.name;
    if (pending && name !== pending.to) throw new Error(`Save this source as "${pending.to}" to finish its earlier rename first.`);
    const from = pending?.from ?? source.name;
    const renaming = pending || name !== from;
    const snapshot = renaming ? await getDocsFromServer(query(collection(db, 'users', uid, 'transactions'), where('sourceId', '==', id))) : undefined;
    const rows = (snapshot?.docs ?? []).filter(row => row.data().type === 'income'
        && row.data().category === from && !isMonthLocked(row.data().date))
        .sort((a, b) => String(a.data().date).localeCompare(String(b.data().date)));
    // Leave room for the source document, as well as lifecycle rules reads.
    let offset = 0;
    let first = true;
    do {
        const batch = writeBatch(db);
        const months = new Set<string>();
        let count = 0;
        while (offset < rows.length && count < 499) {
            const row = rows[offset];
            const month = String(row.data().date ?? '').slice(0, 7);
            if (!months.has(month) && months.size === 15) break;
            months.add(month);
            batch.update(row.ref, { category: name });
            offset++;
            count++;
        }
        const last = offset === rows.length;
        if (first) batch.update(sourceRef, { ...updates, _categoryRename: last ? deleteField() : { from, to: name } });
        else if (last) batch.update(sourceRef, { _categoryRename: deleteField() });
        try {
            await batch.commit();
        } catch {
            throw new Error('Could not finish renaming this source. Saved parts are kept. Save this source again to finish; if a month was closed, reopen it first.');
        }
        first = false;
    } while (offset < rows.length);
}
