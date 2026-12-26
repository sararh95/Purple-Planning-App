import { deleteField, doc, runTransaction, updateDoc, type Firestore } from 'firebase/firestore';
import { debtSchema } from '../schemas/finance.schemas';
import type { Debt } from '../types';
import { parseLocalDate } from '../utils/dateUtils';

/** A statement correction sets a balance; its audit row never moves money. */
export function correctDebtBalanceCommand(db: Firestore, uid: string, id: string, balance: number, expectedBalance: number, commandId: string, date: string) {
    if (![balance, expectedBalance].every(Number.isFinite) || !id || id.includes('/') || !commandId || commandId.includes('/')) return Promise.reject(new Error('Enter a valid balance.'));
    const desired = Math.round(balance * 100); const expected = Math.round(expectedBalance * 100);
    const intent = JSON.stringify([id, desired, expected, date]);
    const debtRef = doc(db, 'users', uid, 'debts', id);
    const commandRef = doc(db, 'users', uid, 'debtCorrectionCommands', commandId);
    const auditRef = doc(db, 'users', uid, 'transactions', `correction_${commandId}`);
    return runTransaction(db, async tx => {
        const [debt, command, closure, audit] = await Promise.all([tx.get(debtRef), tx.get(commandRef),
            tx.get(doc(db, 'users', uid, 'monthlyClosures', date.slice(0, 7))), tx.get(auditRef)]);
        if (command.exists()) {
            if (command.data().intent !== intent) throw new Error('Correction changed. Reopen the balance editor.');
            return;
        }
        if (!debt.exists()) throw new Error('This debt no longer exists.');
        if (closure.data()?.isClosed || closure.data()?.status === 'finalized') throw new Error('This month is closed. Reopen it before correcting a balance.');
        const current = debt.data();
        if (!Number.isFinite(current.balance) || Math.round(current.balance * 100) !== expected) throw new Error('The balance changed. Cancel and reopen the editor to review it.');
        if (current.type !== 'credit_card' && desired < 0) throw new Error('Only a credit card can have a credit balance.');
        if (audit.exists()) throw new Error('Correction audit already exists without its receipt.');
        const difference = desired - expected;
        if (difference) {
            // BL-O142: a balance typed on purpose already includes the interest to
            // date. A student loan's interest clock restarts in the same write, or
            // the next app load charges that interest again. The dotted path
            // leaves the rest of `studentLoanDetails` as stored.
            const restartsInterest = current.type === 'student_loan' && typeof current.studentLoanDetails === 'object' && current.studentLoanDetails !== null;
            tx.update(debtRef, { balance: desired / 100, ...(restartsInterest ? { 'studentLoanDetails.lastInterestDate': date } : {}) });
            tx.set(auditRef, { id: auditRef.id, date, amount: Math.abs(difference) / 100, type: 'transfer', category: 'Balance Reconciliation',
                description: `Manual Balance Adjustment for ${current.name}: ${difference > 0 ? 'increased' : 'reduced'} by $${(Math.abs(difference) / 100).toFixed(2)}` });
        }
        tx.set(commandRef, { intent });
    });
}

/**
 * The `studentLoanDetails` fields the debt edit form owns. Not
 * `lastInterestDate`: only the interest ticker and a balance correction write
 * it (BL-O142).
 */
const LOAN_FORM_FIELDS = ['disbursementDate', 'status', 'graduationDate', 'originationFee', 'originalPrincipal'] as const;

export type DebtDetailsEdit = Omit<Partial<Debt>, 'id' | 'balance' | 'studentLoanDetails' | 'creditLimit' | 'startDate'> & {
    // Null explicitly clears the field. Undefined leaves the loaded value in place.
    creditLimit?: number | null;
    startDate?: string | null;
    studentLoanDetails?: Omit<NonNullable<Debt['studentLoanDetails']>, 'lastInterestDate'>;
};

/**
 * BL-O142: the debt edit form's save.
 *
 * Everything is checked before anything is written, the typed balance included,
 * so a refused edit changes nothing. The details go first, as a partial update
 * whose loan fields are dotted paths: the rest of `studentLoanDetails`, and
 * `lastInterestDate` above all, stays as stored, however old the browser's copy
 * is. A changed balance goes last, through the checked correction. If that
 * refuses, only details were saved, and details move no money.
 *
 * `beforeSave` runs between the checks and the first write (BL-O448): a typed
 * balance waits there, so a wrong date is refused at once and not after a wait.
 */
export async function editDebtCommand(db: Firestore, uid: string, loaded: Debt, edit: DebtDetailsEdit,
    correction: { balance: number; commandId: string } | null, date: string, beforeSave: () => Promise<void> = async () => undefined) {
    const { studentLoanDetails: loan, creditLimit, startDate, ...fields } = edit;
    const changes = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (creditLimit != null && creditLimit !== loaded.creditLimit) changes.creditLimit = creditLimit;
    if (startDate != null && startDate !== loaded.startDate) changes.startDate = startDate;

    const intended = {
        ...loaded, ...changes, id: loaded.id,
        balance: correction ? correction.balance : loaded.balance,
        studentLoanDetails: loan ? { ...loaded.studentLoanDetails, ...loan } : loaded.studentLoanDetails,
    };
    if (creditLimit === null) delete intended.creditLimit;
    if (startDate === null) delete intended.startDate;
    if (startDate === null && (intended.frequency === 'weekly' || intended.frequency === 'bi-weekly')) {
        throw new Error('Enter a first payment date for weekly or every-two-weeks payments.');
    }
    if (correction && !Number.isFinite(correction.balance)) throw new Error('Enter a valid balance.');
    const checked = debtSchema.safeParse(intended);
    if (!checked.success) throw new Error(`Invalid update data: ${checked.error.issues[0]?.message ?? 'Check the entered values'}`);
    await beforeSave();
    const update: Record<string, unknown> = JSON.parse(JSON.stringify(changes));
    if (creditLimit === null) update.creditLimit = deleteField();
    if (startDate === null) update.startDate = deleteField();
    if (loan) for (const key of LOAN_FORM_FIELDS) update[`studentLoanDetails.${key}`] = loan[key] ?? deleteField();
    if (Object.keys(update).length > 0) await updateDoc(doc(db, 'users', uid, 'debts', loaded.id), update);
    if (correction) await correctDebtBalanceCommand(db, uid, loaded.id, correction.balance, loaded.balance, correction.commandId, date);
}

/**
 * B7 (BL-O146): move an in-school student loan to repayment once its
 * graduation date has come.
 *
 * Changes one field, `studentLoanDetails.status`, as a dotted path, so the
 * balance and the rest of the map stay as stored. It used to save the whole
 * debt from the browser's copy, which undid any payment or interest that
 * reached the server after that copy was read. The rule is checked again on
 * the stored loan inside the transaction, and the result is checked against
 * `debtSchema` before the write. Returns whether the loan changed.
 */
export function graduateStudentLoanCommand(db: Firestore, uid: string, id: string, today: string): Promise<boolean> {
    const debtRef = doc(db, 'users', uid, 'debts', id);
    return runTransaction(db, async tx => {
        const snapshot = await tx.get(debtRef);
        if (!snapshot.exists()) return false;
        const stored = snapshot.data();
        const details = stored.studentLoanDetails;
        if (stored.type !== 'student_loan' || details?.status !== 'in_school' || !details.graduationDate
            || parseLocalDate(details.graduationDate) > parseLocalDate(today)) return false;
        const checked = debtSchema.safeParse({ ...stored, id, studentLoanDetails: { ...details, status: 'repayment' } });
        if (!checked.success) throw new Error(`Invalid update data: ${checked.error.issues[0]?.message ?? 'Check the loan\'s details'}`);
        tx.update(debtRef, { 'studentLoanDetails.status': 'repayment' });
        return true;
    });
}
