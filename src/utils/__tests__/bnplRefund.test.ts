import { describe, expect, it } from 'vitest';
import { splitPlanRefund, refundRows, refundFingerprint, refundRowIds, type RefundPaymentRow } from '../bnplRefund';
import { bnplRefundId } from '../paymentCommandId';
import { chargeContribution, debtContribution } from '../../../functions/src/transactionContributions';
import type { BNPLInstallment } from '../../types';

/**
 * B6, `BL-O145`: where a BNPL refund's money goes.
 *
 * Sara's rule (Nov 4): each payment goes back to the source it recorded, its
 * account or its card. A payment with no recorded source is listed, and she is
 * asked, with the default "no money came back".
 *
 * Before this, the refund wrote one row to one optional account. A plan paid
 * from Checking and from Savings could only send all of it to one of them (the
 * dialog started on "No account linked"), a card could not get its money back
 * at all, and a chosen account was also credited for installments that never
 * took cash from it.
 *
 * The account and card effects are checked with the server's own rule,
 * `chargeContribution`: the trigger adds it to a card's balance and subtracts
 * it from an account's.
 */

const paid = (id: string, amount: number, dueDate = '2026-10-01'): BNPLInstallment => ({ id, amount, dueDate, status: 'paid' });
const pending = (id: string, amount: number, dueDate = '2026-12-01'): BNPLInstallment => ({ id, amount, dueDate, status: 'pending' });
const fromAccount = (amount: number, sourceAccountId: string): RefundPaymentRow => ({ amount, sourceAccountId });
const fromCard = (amount: number, sourceDebtId: string): RefundPaymentRow => ({ amount, sourceDebtId });
const ctx = { debtId: 'afterpay', planId: 'boots', merchant: 'QA Boots', date: '2026-11-05' };
const accountEffect = (row: any) => -chargeContribution(row);

describe('B6: each payment goes back to the source it recorded', () => {
    it('one plan paid from two accounts gives each account its own part back', () => {
        const split = splitPlanRefund(
            [paid('b1', 25), paid('b2', 25), pending('b3', 25), pending('b4', 25)],
            { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25, 'savings')] });
        expect(split.parts).toEqual([
            { destination: { kind: 'account', id: 'checking' }, amount: 25, payments: 1 },
            { destination: { kind: 'account', id: 'savings' }, amount: 25, payments: 1 }
        ]);
        expect(split.unrecorded).toEqual([]);
        expect(split.total).toBe(50);
        expect(split.paid).toBe(50);

        const rows = refundRows(split, ctx);
        expect(rows.map(({ key, row }) => [key, row.type, row.amount, row.sourceAccountId, row.sourceDebtId])).toEqual([
            ['account:checking', 'income', 25, 'checking', undefined],
            ['account:savings', 'income', 25, 'savings', undefined]
        ]);
        // What the trigger does with them: each account gets its own 25 back.
        expect(rows.map(({ row }) => accountEffect(row))).toEqual([25, 25]);
        for (const { row } of rows) {
            expect(row).toMatchObject({ isPlanRefund: true, linkedDebtId: 'afterpay', linkedPlanId: 'boots', date: '2026-11-05', category: 'Debt' });
            expect(debtContribution(row)).toBe(0); // a refund never pays the provider down
        }
    });

    it('two payments from one account are one part', () => {
        const split = splitPlanRefund([paid('b1', 25), paid('b2', 25.5)],
            { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25.5, 'checking')] });
        expect(split.parts).toEqual([{ destination: { kind: 'account', id: 'checking' }, amount: 50.5, payments: 2 }]);
    });

    it('a refund to a card lowers what that card owes', () => {
        const split = splitPlanRefund([paid('c1', 30), pending('c2', 30)], { c1: [fromCard(30, 'visa')] });
        expect(split.parts).toEqual([{ destination: { kind: 'card', id: 'visa' }, amount: 30, payments: 1 }]);
        const [{ key, row }] = refundRows(split, ctx);
        expect(key).toBe('card:visa');
        expect(row).toMatchObject({ type: 'income', amount: 30, sourceDebtId: 'visa' });
        expect(row.sourceAccountId).toBeUndefined();
        // The trigger adds chargeContribution to the card's balance: 30 less owed.
        expect(chargeContribution(row)).toBe(-30);
    });

    it('an installment marked paid with no payment row is listed and credits nothing by default', () => {
        const split = splitPlanRefund([paid('c1', 30, '2026-10-01'), pending('c2', 30)], {});
        expect(split.parts).toEqual([]);
        expect(split.unrecorded).toEqual([{ installmentId: 'c1', dueDate: '2026-10-01', amount: 30, reason: 'no-payment-row' }]);
        expect(split.unrecordedAmount).toBe(30);
        expect(split.total).toBe(0);
        expect(split.paid).toBe(30);
        // Nothing comes back: one zero record, no income, no account, no card.
        const rows = refundRows(split, ctx);
        expect(rows).toHaveLength(1);
        expect(rows[0].key).toBe('');
        expect(rows[0].row).toMatchObject({ type: 'transfer', amount: 0, isPlanRefund: true });
        expect(rows[0].row.sourceAccountId).toBeUndefined();
        expect(rows[0].row.sourceDebtId).toBeUndefined();
    });

    it('a payment row with no Paid From is listed, not credited to an account', () => {
        const split = splitPlanRefund([paid('b1', 25), paid('b2', 25)], { b1: [fromAccount(25, 'checking')], b2: [{ amount: 25 }] });
        expect(split.parts).toEqual([{ destination: { kind: 'account', id: 'checking' }, amount: 25, payments: 1 }]);
        expect(split.unrecorded).toEqual([{ installmentId: 'b2', dueDate: '2026-10-01', amount: 25, reason: 'no-source' }]);
        expect(split.total).toBe(25);
    });

    it('credits an unrecorded payment only when Sara picks a place', () => {
        const installments = [paid('b1', 25), paid('b2', 25), paid('b3', 10)];
        const payments = { b1: [fromAccount(25, 'checking')], b2: [{ amount: 25 }] };
        const toChecking = splitPlanRefund(installments, payments, { unrecordedTo: { kind: 'account', id: 'checking' } });
        expect(toChecking.parts).toEqual([{ destination: { kind: 'account', id: 'checking' }, amount: 60, payments: 3 }]);
        expect(toChecking.unrecordedAmount).toBe(35);
        expect(toChecking.total).toBe(60);
        const toCard = splitPlanRefund(installments, payments, { unrecordedTo: { kind: 'card', id: 'visa' } });
        expect(toCard.parts).toEqual([
            { destination: { kind: 'account', id: 'checking' }, amount: 25, payments: 1 },
            { destination: { kind: 'card', id: 'visa' }, amount: 35, payments: 2 }
        ]);
    });

    it('does not guess between two recorded sources on one row, or credit a source that is gone', () => {
        const split = splitPlanRefund([paid('b1', 25), paid('b2', 25)],
            { b1: [{ amount: 25, sourceAccountId: 'checking', sourceDebtId: 'visa' }], b2: [fromAccount(25, 'closed')] },
            { sourceExists: destination => destination.id !== 'closed' });
        expect(split.parts).toEqual([]);
        expect(split.unrecorded.map(row => [row.installmentId, row.reason])).toEqual([['b1', 'two-sources'], ['b2', 'source-gone']]);
        // A pick that is gone is ignored and flagged, not thrown (B6 review, below).
        expect(splitPlanRefund([paid('b1', 25)], {}, { unrecordedTo: { kind: 'account', id: 'closed' }, sourceExists: d => d.id !== 'closed' }))
            .toMatchObject({ parts: [], total: 0, pickGone: true });
    });

    it('adds money in cents', () => {
        const split = splitPlanRefund([paid('a', 0.1), paid('b', 0.2)], { a: [fromAccount(0.1, 'checking')], b: [fromAccount(0.2, 'checking')] });
        expect(split.total).toBe(0.3);
        expect(split.parts[0].amount).toBe(0.3);
    });

    it('ignores pending and cancelled installments', () => {
        const split = splitPlanRefund([pending('a', 10), { ...pending('b', 10), status: 'cancelled' }], { a: [fromAccount(10, 'checking')] });
        expect(split).toMatchObject({ parts: [], unrecorded: [], total: 0, paid: 0 });
    });

    it('the fingerprint changes when what the dialog showed is no longer what the server holds', () => {
        const installments = [paid('b1', 25), paid('b2', 25)];
        const shown = refundFingerprint(splitPlanRefund(installments, { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25, 'savings')] }));
        expect(refundFingerprint(splitPlanRefund(installments, { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25, 'savings')] }))).toBe(shown);
        expect(refundFingerprint(splitPlanRefund(installments, { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25, 'checking')] }))).not.toBe(shown);
        expect(refundFingerprint(splitPlanRefund(installments, { b1: [fromAccount(25, 'checking')], b2: [{ amount: 25 }] }))).not.toBe(shown);
    });
});

/**
 * B6 review finding (Codex, coordinator, Nov 5): the refund dialog calls
 * `splitPlanRefund` while it renders, with Sara's pick for the unrecorded
 * payments. If that account or card is deleted while the dialog is open (in
 * another tab, say), the next snapshot made the split throw, during render,
 * and the whole screen fell to "Something went wrong". No balance was written.
 *
 * The split must never throw. A pick that is gone credits nothing and says
 * so, and the dialog goes back to "No money came back". The refund command
 * still refuses a stale pick on its own, by reading the place in its
 * transaction before it splits.
 */
describe('B6 review: a picked place that disappears', () => {
    it('does not throw: the unrecorded payments credit nothing, and the split says the pick is gone', () => {
        const installments = [paid('c1', 30), paid('c2', 20)];
        const payments = { c2: [fromAccount(20, 'checking')] };
        const visaGone = (destination: { kind: string; id: string }) => destination.id !== 'visa';
        let split: unknown;
        expect(() => { split = splitPlanRefund(installments, payments, { unrecordedTo: { kind: 'card', id: 'visa' }, sourceExists: visaGone }); }).not.toThrow();
        expect(split).toMatchObject({
            parts: [{ destination: { kind: 'account', id: 'checking' }, amount: 20, payments: 1 }],
            unrecorded: [{ installmentId: 'c1', amount: 30, reason: 'no-payment-row' }],
            unrecordedAmount: 30, total: 20, pickGone: true
        });
        // The same as no pick at all, so the dialog and the command agree.
        expect(refundFingerprint(split as ReturnType<typeof splitPlanRefund>)).toBe(refundFingerprint(splitPlanRefund(installments, payments, { sourceExists: visaGone })));
    });

    it('a pick that is still there is not flagged', () => {
        expect(splitPlanRefund([paid('c1', 30)], {}, { unrecordedTo: { kind: 'card', id: 'visa' } })).toMatchObject({ total: 30, pickGone: false });
        expect(splitPlanRefund([paid('c1', 30)], {})).toMatchObject({ total: 0, pickGone: false });
    });
});

describe('B6: undo reverses exactly what the refund did', () => {
    it('finds every row of a split refund, and the one row of an older refund', () => {
        expect(refundRowIds({ refundTransactionId: 'a', refundTransactionIds: ['a', 'b'] })).toEqual(['a', 'b']);
        expect(refundRowIds({ refundTransactionId: 'refund' })).toEqual(['refund']);
        expect(refundRowIds({})).toEqual([]);
    });

    it('each row is undone by the same rule that applied it, card included', () => {
        const split = splitPlanRefund([paid('b1', 25), paid('b2', 25), paid('c1', 30)],
            { b1: [fromAccount(25, 'checking')], b2: [fromAccount(25, 'savings')], c1: [fromCard(30, 'visa')] });
        const effects: Record<string, number> = {};
        for (const { row } of refundRows(split, ctx)) {
            if (row.sourceAccountId) effects[row.sourceAccountId] = accountEffect(row);
            if (row.sourceDebtId) effects[row.sourceDebtId] = chargeContribution(row);
        }
        // Refund: both accounts up 25, the card owes 30 less. The trigger stores
        // these per row and takes them back when the row is deleted.
        expect(effects).toEqual({ checking: 25, savings: 25, visa: -30 });
    });

    it('row ids are stable per destination, so a retried refund cannot write twice', async () => {
        const a = await bnplRefundId('afterpay', 'boots', 'account:checking');
        expect(await bnplRefundId('afterpay', 'boots', 'account:checking')).toBe(a);
        expect(await bnplRefundId('afterpay', 'boots', 'account:savings')).not.toBe(a);
        expect(await bnplRefundId('afterpay', 'boots', 'card:visa')).not.toBe(a);
        // A zero refund keeps the id it always had.
        expect(await bnplRefundId('afterpay', 'boots', '')).toBe(await bnplRefundId('afterpay', 'boots'));
        expect(a.startsWith('bnpl_refund_')).toBe(true);
    });
});
