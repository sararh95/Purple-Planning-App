import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Firestore } from 'firebase/firestore';

/**
 * B2, `BL-O142`: a balance typed on purpose into the debt edit form goes
 * through `correctDebtBalanceCommand`. On a student loan that number already
 * includes the interest to date, so the command must restart the interest
 * clock in the same transaction. Otherwise the next app load charges the
 * interest since `lastInterestDate` a second time.
 *
 * Firestore is replaced by an in-memory transaction, enough to read what the
 * command writes. Made-up data, fixed dates.
 */
const store = vi.hoisted(() => ({ docs: new Map<string, Record<string, any>>() }));

vi.mock('firebase/firestore', () => {
    // `update` takes dotted field paths, and a dotted path changes one field
    // inside a map without replacing the map. A key without a dot replaces the
    // whole value, maps included. `deleteField()` removes the field. Model all
    // three, since they are the point.
    const DELETE = Symbol('deleteField');
    const applyUpdate = (path: string, patch: Record<string, unknown>) => {
        const next = structuredClone(store.docs.get(path)!);
        for (const [key, value] of Object.entries(patch)) {
            const parts = key.split('.');
            let target = next;
            for (const part of parts.slice(0, -1)) target = target[part] ??= {};
            if (value === DELETE) delete target[parts[parts.length - 1]];
            else target[parts[parts.length - 1]] = structuredClone(value);
        }
        store.docs.set(path, next);
    };
    return {
        deleteField: () => DELETE,
        updateDoc: async (ref: { path: string }, patch: Record<string, unknown>) => {
            if (!store.docs.has(ref.path)) throw Object.assign(new Error('No document to update'), { code: 'not-found' });
            applyUpdate(ref.path, patch);
        },
        doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/'), id: segments[segments.length - 1] }),
        runTransaction: async (_db: unknown, update: (tx: unknown) => Promise<unknown>) => {
            const writes: Array<() => void> = [];
            const result = await update({
                get: async (ref: { path: string }) => {
                    const data = store.docs.get(ref.path);
                    return { exists: () => data !== undefined, data: () => data };
                },
                update: (ref: { path: string }, patch: Record<string, unknown>) => { writes.push(() => applyUpdate(ref.path, patch)); },
                set: (ref: { path: string }, data: Record<string, unknown>) => { writes.push(() => store.docs.set(ref.path, data)); },
            });
            writes.forEach(write => write());
            return result;
        },
    };
});
import { correctDebtBalanceCommand, editDebtCommand, graduateStudentLoanCommand } from '../../services/debtCorrection';
import type { Debt } from '../../types';

const db = {} as Firestore;
const loanPath = 'users/u1/debts/loan';
const inSchoolLoan = {
    id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 9900, rate: 5, minPayment: 0,
    studentLoanDetails: { disbursementDate: '2024-11-05', status: 'in_school', originalPrincipal: 10000, lastInterestDate: '2026-11-04' },
};

describe('correctDebtBalanceCommand (B2, BL-O142)', () => {
    beforeEach(() => { store.docs.clear(); });

    it('restarts a student loan\'s interest clock on the correction date, keeping its other details', async () => {
        store.docs.set(loanPath, structuredClone(inSchoolLoan));
        await correctDebtBalanceCommand(db, 'u1', 'loan', 9500, 9900, 'cmd-1', '2026-11-05');
        expect(store.docs.get(loanPath)).toMatchObject({
            balance: 9500,
            studentLoanDetails: { disbursementDate: '2024-11-05', status: 'in_school', originalPrincipal: 10000, lastInterestDate: '2026-11-05' },
        });
        expect(store.docs.get('users/u1/transactions/correction_cmd-1')).toMatchObject({ amount: 400, type: 'transfer', category: 'Balance Reconciliation' });
    });

    it('refuses a balance that changed since the form loaded, and writes nothing', async () => {
        store.docs.set(loanPath, structuredClone(inSchoolLoan));
        await expect(correctDebtBalanceCommand(db, 'u1', 'loan', 9500, 10000, 'cmd-2', '2026-11-05'))
            .rejects.toThrow('The balance changed. Cancel and reopen the editor to review it.');
        expect(store.docs.get(loanPath)).toEqual(inSchoolLoan);
        expect(store.docs.has('users/u1/transactions/correction_cmd-2')).toBe(false);
    });

    it('gives a credit card no student-loan fields', async () => {
        const cardPath = 'users/u1/debts/card';
        store.docs.set(cardPath, { id: 'card', name: 'Amex', type: 'credit_card', balance: 2000, rate: 20, minPayment: 25 });
        await correctDebtBalanceCommand(db, 'u1', 'card', 1800, 2000, 'cmd-3', '2026-11-05');
        expect(store.docs.get(cardPath)).toEqual({ id: 'card', name: 'Amex', type: 'credit_card', balance: 1800, rate: 20, minPayment: 25 });
    });
});

/**
 * B2 review findings, `BL-O142`. The debt edit form's save.
 *
 * 1. It ran the balance correction before the other fields were checked, so an
 *    edit refused for APR 101 had already moved the balance and written an
 *    audit row. A refused edit must change nothing.
 * 2. It wrote the whole `studentLoanDetails` map with `lastInterestDate` copied
 *    from the browser's copy. With offline persistence, an older copy can land
 *    after another device's ticker moved the date on, and the date goes back.
 *    Only the ticker and the correction may write `lastInterestDate`.
 */
describe('editDebtCommand (B2 review, BL-O142)', () => {
    beforeEach(() => { store.docs.clear(); });

    // What the edit form sends: every field but the balance, with an emptied
    // optional field as undefined.
    const formEdit = (overrides: Record<string, unknown> = {}) => ({
        name: 'Grad Loan', rate: 5, minPayment: 0, type: 'student_loan' as const, dueDate: 15, frequency: 'monthly' as const,
        startDate: undefined, creditLimit: undefined,
        studentLoanDetails: { disbursementDate: '2024-11-05', graduationDate: '2027-05-15', status: 'in_school' as const, originationFee: undefined, originalPrincipal: 10000 },
        ...overrides,
    });
    const stored = (overrides: Record<string, unknown> = {}) => ({
        id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 10000, rate: 5, minPayment: 0, dueDate: 15, frequency: 'monthly',
        studentLoanDetails: { disbursementDate: '2024-11-05', graduationDate: '2027-05-15', status: 'in_school', originalPrincipal: 10000, lastInterestDate: '2026-11-05' },
        ...overrides,
    });
    const auditRows = () => [...store.docs.keys()].filter(path => path.startsWith('users/u1/transactions/'));

    it.each([
        ['an APR over 100', { rate: 101 }, 9500, 'Interest rate must be between 0-100'],
        ['a negative balance on a loan', {}, -50, 'Only a credit card can have a credit balance'],
    ])('refuses %s before writing anything, the balance included', async (_case, overrides, typed, message) => {
        store.docs.set(loanPath, stored());
        await expect(editDebtCommand(db, 'u1', stored() as Debt, formEdit({ name: 'Grad Loan Navient', ...overrides }), { balance: typed, commandId: 'cmd-a' }, '2026-11-05'))
            .rejects.toThrow(message);
        expect(store.docs.get(loanPath)).toEqual(stored());
        expect(auditRows()).toEqual([]);
        expect(store.docs.has('users/u1/debtCorrectionCommands/cmd-a')).toBe(false);
    });

    it('waits for payments after its own checks, and writes nothing when that wait is refused (BL-O448)', async () => {
        store.docs.set(loanPath, stored());
        const wait = vi.fn(async () => { throw new Error('A payment is still being counted.'); });
        const save = (rate: number) => editDebtCommand(db, 'u1', stored() as Debt, formEdit({ name: 'Grad Loan Navient', rate }), { balance: 9500, commandId: 'cmd-w' }, '2026-11-05', wait);
        await expect(save(101)).rejects.toThrow('Interest rate must be between 0-100');
        expect(wait).not.toHaveBeenCalled();
        await expect(save(5)).rejects.toThrow('A payment is still being counted.');
        expect(store.docs.get(loanPath)).toEqual(stored());
        expect(auditRows()).toEqual([]);
    });

    it('never writes lastInterestDate, even when the browser\'s copy is older than the stored one', async () => {
        // Offline since yesterday. Another device's ticker has since moved the date to today.
        store.docs.set(loanPath, stored());
        const olderCopy = stored({ studentLoanDetails: { ...stored().studentLoanDetails, lastInterestDate: '2026-11-04' } }) as Debt;
        const edit = formEdit({ name: 'Grad Loan Navient' });
        // Even if a caller hands the old date over, it is not the edit's to write.
        (edit.studentLoanDetails as Record<string, unknown>).lastInterestDate = '2026-11-04';
        await editDebtCommand(db, 'u1', olderCopy, edit, null, '2026-11-05');
        expect(store.docs.get(loanPath)).toMatchObject({ name: 'Grad Loan Navient', balance: 10000 });
        expect(store.docs.get(loanPath)!.studentLoanDetails.lastInterestDate).toBe('2026-11-05');
        expect(auditRows()).toEqual([]);
    });

    it('clears an emptied optional loan field and keeps the rest of the map as stored', async () => {
        store.docs.set(loanPath, stored({ studentLoanDetails: { ...stored().studentLoanDetails, originationFee: 50 } }));
        await editDebtCommand(db, 'u1', stored() as Debt, formEdit({ studentLoanDetails: { ...formEdit().studentLoanDetails, graduationDate: undefined, status: 'grace' } }), null, '2026-11-05');
        expect(store.docs.get(loanPath)!.studentLoanDetails).toEqual({ disbursementDate: '2024-11-05', status: 'grace', originalPrincipal: 10000, lastInterestDate: '2026-11-05' });
    });

    it('saves the details, then corrects a changed balance and restarts the interest clock', async () => {
        store.docs.set(loanPath, stored({ studentLoanDetails: { ...stored().studentLoanDetails, lastInterestDate: '2026-11-04' } }));
        const loaded = structuredClone(store.docs.get(loanPath)) as Debt;
        await editDebtCommand(db, 'u1', loaded, formEdit({ name: 'Grad Loan Navient' }), { balance: 9500, commandId: 'cmd-b' }, '2026-11-05');
        expect(store.docs.get(loanPath)).toMatchObject({ name: 'Grad Loan Navient', balance: 9500, studentLoanDetails: { lastInterestDate: '2026-11-05', graduationDate: '2027-05-15' } });
        expect(store.docs.get('users/u1/transactions/correction_cmd-b')).toMatchObject({ amount: 500, category: 'Balance Reconciliation' });
    });

    it('leaves only the details saved when the balance moved since the form loaded, so no money moves', async () => {
        // A $100 payment landed while the form was open.
        store.docs.set(loanPath, stored({ balance: 9900 }));
        await expect(editDebtCommand(db, 'u1', stored() as Debt, formEdit({ name: 'Grad Loan Navient' }), { balance: 9500, commandId: 'cmd-c' }, '2026-11-05'))
            .rejects.toThrow('The balance changed. Cancel and reopen the editor to review it.');
        expect(store.docs.get(loanPath)).toMatchObject({ name: 'Grad Loan Navient', balance: 9900, studentLoanDetails: { lastInterestDate: '2026-11-05' } });
        expect(auditRows()).toEqual([]);
    });
});

/**
 * B7, `BL-O146`: auto-graduation saved the whole debt from the browser's copy,
 * the balance and the whole `studentLoanDetails` map included. A payment, or
 * another device's interest ticker, that landed after that copy was read was
 * undone, and `lastInterestDate` went back. Graduation changes one field:
 * `studentLoanDetails.status`, decided again from the stored loan.
 */
describe('graduateStudentLoanCommand (B7, BL-O146)', () => {
    beforeEach(() => { store.docs.clear(); });

    const graduating = (overrides: Record<string, unknown> = {}, details: Record<string, unknown> = {}) => ({
        id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 10000, rate: 5, minPayment: 0, dueDate: 15, frequency: 'monthly',
        studentLoanDetails: { disbursementDate: '2024-11-05', graduationDate: '2026-11-04', status: 'in_school', originalPrincipal: 10000, originationFee: 50, lastInterestDate: '2026-11-04', ...details },
        ...overrides,
    });

    it('changes only studentLoanDetails.status, so a payment and an interest date that landed after the browser read the loan stand', async () => {
        // The browser read the loan at 10000, interest to 2026-11-04. Since
        // then a $100 payment landed, and another device's ticker moved the date.
        const stored = graduating({ balance: 9900 }, { lastInterestDate: '2026-11-05' });
        store.docs.set(loanPath, structuredClone(stored));
        expect(await graduateStudentLoanCommand(db, 'u1', 'loan', '2026-11-05')).toBe(true);
        expect(store.docs.get(loanPath)).toEqual({ ...stored, studentLoanDetails: { ...stored.studentLoanDetails, status: 'repayment' } });
    });

    it('graduates on the graduation day itself', async () => {
        store.docs.set(loanPath, graduating({}, { graduationDate: '2026-11-05' }));
        expect(await graduateStudentLoanCommand(db, 'u1', 'loan', '2026-11-05')).toBe(true);
        expect(store.docs.get(loanPath)!.studentLoanDetails.status).toBe('repayment');
    });

    it.each([
        ['is no longer in school', {}, { status: 'grace' }],
        ['has a graduation date still ahead', {}, { graduationDate: '2026-12-01' }],
        ['has no graduation date', {}, { graduationDate: undefined }],
        ['is not a student loan', { type: 'personal_loan' }, {}],
    ])('changes nothing when the stored loan %s', async (_case, overrides, details) => {
        const stored = JSON.parse(JSON.stringify(graduating(overrides, details)));
        store.docs.set(loanPath, structuredClone(stored));
        expect(await graduateStudentLoanCommand(db, 'u1', 'loan', '2026-11-05')).toBe(false);
        expect(store.docs.get(loanPath)).toEqual(stored);
    });

    it('refuses before writing when the stored loan would not pass the debt check', async () => {
        const stored = graduating({ rate: 101 });
        store.docs.set(loanPath, structuredClone(stored));
        await expect(graduateStudentLoanCommand(db, 'u1', 'loan', '2026-11-05')).rejects.toThrow('Interest rate must be between 0-100');
        expect(store.docs.get(loanPath)).toEqual(stored);
    });

    it('changes nothing when the loan no longer exists', async () => {
        expect(await graduateStudentLoanCommand(db, 'u1', 'loan', '2026-11-05')).toBe(false);
        expect(store.docs.has(loanPath)).toBe(false);
    });
});
