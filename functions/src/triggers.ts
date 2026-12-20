import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { chargeContribution, debtContribution } from './transactionContributions';
import { monthKeyOf, transactionMatchesBudget, spendContribution } from './budgetMatching';
import { pacificDateString } from './bnplAggregation';

type Row = admin.firestore.DocumentData;
type Effects = Record<string, number>;
const cents = (amount: number = 0) => Math.round(amount * 100);
const dollars = (amount: number) => amount / 100;
// Exported for paymentBaseline.ts: a baseline receipt must store the row in
// exactly this shape, or the first later event misreads it as an edit.
export const financialRow = (data: Row | undefined): Row | null => {
    if (!data) return null;
    const row: Row = {};
    for (const key of ['amount', 'principalAmount', 'type', 'category', 'date', 'linkedDebtId', 'linkedPlanId', 'linkedInstallmentId', 'sourceAccountId', 'sourceDebtId', 'sourceId', 'linkedInvoiceId']) {
        if (data[key] !== undefined) row[key] = data[key];
    }
    return row;
};

/**
 * Receipts describe the contribution already committed for each source row.
 * Every retry reads the CURRENT row, never an event's potentially stale after.
 * Receipt, balances, installment state and budgets commit in one transaction.
 *
 * Deployment prerequisite: quiesce/drain the old trigger and explicitly baseline
 * existing transactions into server-owned receipts. An unbaselined update/delete
 * cannot distinguish an old applied payment from a new delayed create. It fails
 * closed; a new row's create event can safely initialize its empty contribution.
 * This is not a repair of historical drift or a client-command retry key.
 */
export const onTransactionWrite = onDocumentWritten(
    { document: 'users/{userId}/transactions/{transactionId}', region: 'us-west2', retry: true },
    async event => {
        if (!event.data) return;
        const { userId } = event.params;
        const db = admin.firestore();
        const root = db.doc(`users/${userId}`);
        // Path parameters can be percent-decoded by the event transport. The
        // snapshot reference retains the actual Firestore document identity.
        const source = event.data.after.ref;
        const receipt = root.collection('_paymentState').doc(`tx_${source.id}`);
        await db.runTransaction(async t => {
            const [sourceSnap, receiptSnap, lifecycleSnap] = await t.getAll(source, receipt, db.doc(`_accountLifecycle/${userId}`));
            const lifecycle = lifecycleSnap.data();
            const eventSource = event.data!.after.exists ? event.data!.after : event.data!.before;
            if (lifecycle?.clearing || (lifecycle?.clearedThrough && eventSource.createTime
                && eventSource.createTime.toMillis() <= lifecycle.clearedThrough.toMillis())) return;
            const current = financialRow(sourceSnap.data());
            const prior = receiptSnap.data();
            const restoring = sourceSnap.data()?._isRestore === true;
            if (!prior && event.data!.before.exists && !restoring) {
                throw new Error(`Payment baseline required for ${source.path}; no effects applied`);
            }
            const invoiceBaselineThrough = restoring ? sourceSnap.updateTime : prior?.invoiceBaselineThrough;
            const invoiceEventRows = event.data!.before.data()?._isRestore === true ? []
                : [event.data!.before, event.data!.after].filter(snapshot => snapshot.exists && !snapshot.data()?._isRestore
                    && (!invoiceBaselineThrough || (snapshot.updateTime && snapshot.updateTime.toMillis() > invoiceBaselineThrough.toMillis())))
                    .map(snapshot => snapshot.data()!);
            const hasInvoiceCompanion = invoiceEventRows.some(row => row.sourceId && row.linkedInvoiceId);
            // A companion retry must not rebase already-applied money onto a
            // recreated target or a changed account mirror topology.
            const invoiceOnly = prior && JSON.stringify(financialRow(prior.row)) === JSON.stringify(current) && !restoring;
            if (invoiceOnly && !hasInvoiceCompanion) return;

            // Read all references before scheduling writes. The cached snapshots
            // also serialize contributions from different payments to one balance.
            const docs = new Map<string, admin.firestore.DocumentSnapshot>();
            async function read(path: string) {
                if (!docs.has(path)) docs.set(path, await t.get(db.doc(path)));
                return docs.get(path)!;
            }
            const effects: Effects = {};
            const add = (path: string, amount: number) => { effects[path] = (effects[path] || 0) + amount; };
            async function contributions(row: Row | null) {
                if (!row) return;
                const repayment = cents(debtContribution(row));
                if (row.linkedDebtId && repayment) {
                    const debtPath = `${root.path}/debts/${row.linkedDebtId}`;
                    const debt = (await read(debtPath)).data();
                    if (debt) {
                        if (debt.type !== 'bnpl') add(debtPath, -repayment);
                        if (debt.linkedAccountId) add(`${root.path}/accounts/${debt.linkedAccountId}`, repayment);
                        if (row.linkedPlanId) add(`${debtPath}/bnpl_plans/${row.linkedPlanId}`, -repayment);
                    }
                }
                if (row.sourceAccountId) {
                    // Expenses leave this account; income is deposited into it.
                    // Store the signed effect so edits/deletion reverse exactly.
                    const path = `${root.path}/accounts/${row.sourceAccountId}`;
                    const outgoing = cents(chargeContribution(row));
                    add(path, -outgoing);
                    const mirrors = await t.get(root.collection('debts').where('linkedAccountId', '==', row.sourceAccountId));
                    for (const debt of mirrors.docs) { docs.set(debt.ref.path, debt); add(debt.ref.path, outgoing); }
                }
                if (row.sourceDebtId) add(`${root.path}/debts/${row.sourceDebtId}`, cents(chargeContribution(row)));
            }
            if (!invoiceOnly) await contributions(current);
            const previousEffects: Effects = invoiceOnly ? {} : prior?.effects || {};
            const paths = new Set([...Object.keys(previousEffects), ...Object.keys(effects)]);
            // Metadata-only changes must still reconcile the paid date.
            for (const row of invoiceOnly ? [] : [prior?.row, current]) {
                if (row?.linkedDebtId && row?.linkedPlanId) paths.add(`${root.path}/debts/${row.linkedDebtId}/bnpl_plans/${row.linkedPlanId}`);
            }
            const balanceStates = new Map<string, admin.firestore.DocumentSnapshot>();
            const legacyDates = new Map<string, Row>();
            for (const path of paths) {
                const target = await read(path);
                if (!target.exists) {
                    delete effects[path];
                    if (path.includes('/bnpl_plans/') && current?.linkedInstallmentId && !restoring) {
                        const debtPath = path.split('/bnpl_plans/')[0];
                        const debt = (await read(debtPath)).data();
                        if (Array.isArray(debt?.bnplPlans) && current.linkedDebtId === debtPath.split('/').pop() && current.linkedPlanId === path.split('/').pop()) {
                            legacyDates.set(debtPath, { bnplPlans: debt.bnplPlans.map((plan: Row) => plan.id !== current.linkedPlanId ? plan : {
                                ...plan, installments: (plan.installments || []).map((inst: Row) => inst.id === current.linkedInstallmentId && inst.status === 'paid'
                                    ? { ...inst, paidDate: current.date } : inst)
                            }) });
                        }
                    }
                }
                // Preserve the signed remainder behind a zero-clamped liability.
                // Otherwise a payment beyond zero loses money on reversal/order.
                if (!path.includes('/accounts/')) {
                    const key = Buffer.from(path).toString('base64url');
                    balanceStates.set(path, await t.get(root.collection('_paymentState').doc(`balance_${key}`)));
                }
            }
            const [budgets, transactions] = await Promise.all([
                t.get(root.collection('budgets')), t.get(root.collection('transactions'))
            ]);
            const rows = transactions.docs.map(d => ({ ...d.data(), id: d.id } as Row));
            const updates = new Map<string, Row>(legacyDates);
            // Invoice state follows its money row in this same transaction.
            // Read sources before any balance receipt or other write is queued.
            if (!restoring) {
                // A client can atomically mark an invoice paid, then delete its
                // money row before this first create event runs. Event snapshots
                // identify companions to reconcile, never monetary contributions.
                const invoiceRows = [prior?.row, current, ...invoiceEventRows];
                const invoiceSources = new Set<string>(invoiceRows
                    .filter(row => row?.sourceId && row?.linkedInvoiceId).map(row => row.sourceId));
                for (const sourceId of invoiceSources) {
                    const invoiceSource = await read(`${root.path}/incomeSources/${sourceId}`);
                    if (!invoiceSource.exists) continue;
                    const touched = new Set(invoiceRows.filter(row => row?.sourceId === sourceId).map(row => row?.linkedInvoiceId));
                    const invoices = invoiceSource.data()?.pendingInvoices;
                    if (!Array.isArray(invoices)) continue;
                    updates.set(invoiceSource.ref.path, { pendingInvoices: invoices.map((invoice: Row) => {
                        if (!touched.has(invoice.id)) return invoice;
                        const payments = rows.filter(row => row.type === 'income' && row.sourceId === sourceId && row.linkedInvoiceId === invoice.id)
                            .sort((a, b) => String(a.date).localeCompare(String(b.date)));
                        const { paidAmount: _amount, paidDate: _date, transactionId: _transaction, ...rest } = invoice;
                        const latest = payments[payments.length - 1];
                        return latest ? {
                            ...rest, status: 'paid',
                            paidAmount: dollars(payments.reduce((sum, row) => sum + cents(row.amount), 0)),
                            paidDate: latest.date, transactionId: latest.id,
                        } : { ...rest, status: 'pending' };
                    }) });
                }
            }
            const targetCreatedAt: Record<string, admin.firestore.Timestamp> = {};
            for (const path of paths) {
                const snap = docs.get(path)!;
                if (!snap.exists) continue; // Deleted targets are not resurrected.
                const data = snap.data()!;
                targetCreatedAt[path] = snap.createTime!;
                const isPlan = path.includes('/bnpl_plans/');
                const field = isPlan ? 'remainingBalance' : 'balance';
                const sameTarget = !prior?.targetCreatedAt?.[path] || prior.targetCreatedAt[path].isEqual(snap.createTime);
                const delta = restoring ? 0 : (effects[path] || 0) - (sameTarget ? previousEffects[path] || 0 : 0);
                const visible = cents(data[field] || 0);
                const balanceState = balanceStates.get(path);
                const saved = balanceState?.data();
                // An explicit edit of the visible balance establishes a new base.
                const raw = saved?.visible === visible && saved.targetCreatedAt?.isEqual(snap.createTime) ? saved.raw : visible;
                const nextRaw = raw + delta;
                const next = path.includes('/accounts/') || (!isPlan && data.type === 'credit_card') ? nextRaw : Math.max(0, nextRaw);
                const patch: Row = {};
                if (delta) patch[field] = dollars(next);
                if (balanceState && delta) t.set(balanceState.ref, { raw: nextRaw, visible: next, targetCreatedAt: snap.createTime });
                if (isPlan && !restoring) {
                    // A refund/cancellation is deliberate and must not be reopened.
                    if (data.status !== 'refunded' && data.status !== 'cancelled') patch.status = next <= 0 ? 'completed' : 'active';
                    const debtId = path.split('/')[3]; const planId = snap.id;
                    const linked = rows.filter(row => row.linkedDebtId === debtId && row.linkedPlanId === planId && debtContribution(row) !== 0);
                    const touched = new Set([prior?.row, current].filter(row => row?.linkedDebtId === debtId && row?.linkedPlanId === planId).map(row => row.linkedInstallmentId));
                    if (Array.isArray(data.installments)) {
                        patch.installments = data.installments.map((inst: Row) => {
                            if (!touched.has(inst.id) || inst.status === 'cancelled') return inst;
                            const payments = linked.filter(row => row.linkedInstallmentId === inst.id).sort((a, b) => String(a.date).localeCompare(String(b.date)));
                            const { paidDate: _oldDate, transactionIds: _oldTransactions, ...rest } = inst;
                            return payments.length ? { ...rest, status: 'paid', paidDate: payments[payments.length - 1].date, transactionIds: payments.map(payment => payment.id) } : { ...rest, status: 'pending' };
                        });
                        patch.installmentsPaid = patch.installments.filter((inst: Row) => inst.status === 'paid').length;
                    }
                }
                if (Object.keys(patch).length) updates.set(path, { ...updates.get(path), ...patch });
            }
            if (!restoring && !invoiceOnly) {
                const thisMonth = pacificDateString(new Date()).slice(0, 7);
                for (const budget of budgets.docs) {
                    const b = budget.data(); const month = b.month || thisMonth;
                    const spent = rows.reduce((sum, row) => monthKeyOf(row.date) === month && transactionMatchesBudget(row, b) ? sum + cents(spendContribution(row)) : sum, 0);
                    if (cents(b.spent) !== spent) updates.set(budget.ref.path, { spent: dollars(spent) });
                }
            }
            for (const [path, patch] of updates) t.update(db.doc(path), patch);
            if (restoring) t.update(source, { _isRestore: FieldValue.delete() });
            if (!invoiceOnly) t.set(receipt, { row: current, effects, targetCreatedAt, version: 1,
                ...(invoiceBaselineThrough ? { invoiceBaselineThrough } : {}) });
        });
    }
);

