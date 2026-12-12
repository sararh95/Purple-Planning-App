import type { BNPLInstallment, BNPLPlan, Transaction } from '../types';

/**
 * Where a BNPL refund's money goes — bug hunt card B6, `BL-O145`.
 *
 * Sara's rule (Nov 4): each payment goes back to the source it recorded, its
 * account or its card. A payment with no recorded source is listed, and she is
 * asked, with the default "no money came back".
 *
 * Pure, so the refund dialog (from the browser's copy) and `refundBNPLPlan`
 * (from the rows it reads inside its transaction) split the same way, and the
 * command can refuse when the two disagree.
 */

/** The account or card a payment came from, and so where its refund goes. */
export type RefundDestination = { kind: 'account' | 'card'; id: string };
export const destinationKey = (destination: RefundDestination): string => `${destination.kind}:${destination.id}`;

/** The two fields of a payment row this reads, besides its amount. */
export interface RefundPaymentRow {
    amount: number;
    sourceAccountId?: string;
    sourceDebtId?: string;
}

export type UnrecordedReason = 'no-payment-row' | 'no-source' | 'two-sources' | 'source-gone';
export interface UnrecordedPayment { installmentId: string; dueDate: string; amount: number; reason: UnrecordedReason }
export interface RefundPart { destination: RefundDestination; amount: number; payments: number }
export interface RefundSplit {
    /** Money that goes back, one part per destination, in a fixed order. */
    parts: RefundPart[];
    /** Paid installments, or payment rows, with no place to send the money. */
    unrecorded: UnrecordedPayment[];
    unrecordedAmount: number;
    /** What comes back: the sum of the parts. */
    total: number;
    /** What was paid on the plan, placed or not. */
    paid: number;
    /**
     * Sara's pick for the unrecorded payments no longer exists, so it was
     * ignored: they credit nothing. B6 review: the dialog splits while it
     * renders, so this reports a vanished pick instead of throwing.
     */
    pickGone: boolean;
}

const cents = (amount: number) => Math.round((amount || 0) * 100);

function recordedSource(row: RefundPaymentRow): RefundDestination | UnrecordedReason {
    if (row.sourceAccountId && row.sourceDebtId) return 'two-sources';
    if (row.sourceAccountId) return { kind: 'account', id: row.sourceAccountId };
    if (row.sourceDebtId) return { kind: 'card', id: row.sourceDebtId };
    return 'no-source';
}

/**
 * Split a plan's paid money by where each payment came from.
 *
 * `payments` maps an installment id to the payment rows that paid it. A paid
 * installment with none is listed as `no-payment-row`. A row that names no
 * source, or both an account and a card, is listed too: a refund never guesses.
 * `unrecordedTo` is Sara's answer for the listed ones; without it they credit
 * nothing. A pick that no longer exists is ignored and flagged (`pickGone`),
 * never thrown: the dialog calls this while it renders. `refundBNPLPlan`
 * refuses a stale pick itself, from its own read, before it splits.
 */
export function splitPlanRefund(
    installments: BNPLInstallment[],
    payments: Record<string, RefundPaymentRow[] | undefined>,
    options: { unrecordedTo?: RefundDestination | null; sourceExists?: (destination: RefundDestination) => boolean } = {}
): RefundSplit {
    const exists = options.sourceExists ?? (() => true);
    const parts = new Map<string, { destination: RefundDestination; cents: number; payments: number }>();
    const add = (destination: RefundDestination, amount: number, count: number) => {
        const key = destinationKey(destination);
        const part = parts.get(key) ?? { destination: { kind: destination.kind, id: destination.id }, cents: 0, payments: 0 };
        part.cents += amount;
        part.payments += count;
        parts.set(key, part);
    };
    const unrecorded: UnrecordedPayment[] = [];
    let paidCents = 0;
    for (const installment of installments.filter(row => row.status === 'paid')) {
        const rows = payments[installment.id] ?? [];
        if (!rows.length) {
            paidCents += cents(installment.amount);
            unrecorded.push({ installmentId: installment.id, dueDate: installment.dueDate, amount: installment.amount, reason: 'no-payment-row' });
            continue;
        }
        for (const row of rows) {
            paidCents += cents(row.amount);
            const source = recordedSource(row);
            if (typeof source === 'string') unrecorded.push({ installmentId: installment.id, dueDate: installment.dueDate, amount: row.amount, reason: source });
            else if (!exists(source)) unrecorded.push({ installmentId: installment.id, dueDate: installment.dueDate, amount: row.amount, reason: 'source-gone' });
            else add(source, cents(row.amount), 1);
        }
    }
    const unrecordedCents = unrecorded.reduce((sum, row) => sum + cents(row.amount), 0);
    const pickGone = !!options.unrecordedTo && !exists(options.unrecordedTo);
    if (options.unrecordedTo && !pickGone && unrecordedCents > 0) add(options.unrecordedTo, unrecordedCents, unrecorded.length);
    const ordered = [...parts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, part]) => part);
    const totalCents = ordered.reduce((sum, part) => sum + part.cents, 0);
    return {
        parts: ordered.map(part => ({ destination: part.destination, amount: part.cents / 100, payments: part.payments })),
        unrecorded,
        unrecordedAmount: unrecordedCents / 100,
        total: totalCents / 100,
        paid: paidCents / 100,
        pickGone
    };
}

/**
 * What the dialog showed, as one string. The command recomputes the split from
 * the rows it reads and refuses if this differs, so money never goes somewhere
 * the dialog did not say.
 */
export const refundFingerprint = (split: RefundSplit): string =>
    split.parts.map(part => `${destinationKey(part.destination)}=${cents(part.amount)}`).join(',')
    + `|unrecorded=${split.unrecorded.map(row => `${row.installmentId}:${cents(row.amount)}:${row.reason}`).join(',')}`;

export interface RefundRowContext { debtId: string; planId: string; merchant: string; date: string }
type RefundRow = Omit<Transaction, 'id'>;

/**
 * The money rows a refund writes: one income row per destination, keyed by
 * `destinationKey`. A refund that moves no money writes one zero transfer under
 * key `''`, as before: it records the refund and is what Undo removes.
 *
 * Whether a refund counts as income is unchanged by B6: every part is income,
 * as the single row was.
 */
export function refundRows(split: RefundSplit, context: RefundRowContext): { key: string; row: RefundRow }[] {
    const base = {
        date: context.date, category: 'Debt', description: `BNPL Refund: ${context.merchant}`,
        linkedDebtId: context.debtId, linkedPlanId: context.planId, isPlanRefund: true
    };
    const parts = split.parts.filter(part => cents(part.amount) > 0);
    if (!parts.length) return [{ key: '', row: { ...base, amount: 0, type: 'transfer' } }];
    return parts.map(part => ({
        key: destinationKey(part.destination),
        row: {
            ...base, amount: part.amount, type: 'income',
            ...(part.destination.kind === 'account' ? { sourceAccountId: part.destination.id } : { sourceDebtId: part.destination.id })
        }
    }));
}

/** Every money row of a plan's refund. An older refund stored one id only. */
export const refundRowIds = (plan: Pick<BNPLPlan, 'refundTransactionId' | 'refundTransactionIds'>): string[] =>
    plan.refundTransactionIds?.length ? [...plan.refundTransactionIds]
        : plan.refundTransactionId ? [plan.refundTransactionId] : [];

/** The payment rows that paid an installment: its stored ids, else the links. */
export const paymentIdsFor = (installment: BNPLInstallment, debtId: string, planId: string, transactions: Transaction[]): string[] =>
    installment.transactionIds ?? transactions.filter(row => row.type === 'expense' && row.linkedDebtId === debtId
        && row.linkedPlanId === planId && row.linkedInstallmentId === installment.id).map(row => row.id);
