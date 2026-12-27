/**
 * Future-dated balance guard (G12: BL-O243, M-13, D-3).
 *
 * The server trigger (`onTransactionWrite`) moves an account, card or debt
 * balance when a row is saved, not on its date. A balance-moving row dated
 * after today would change today's balance immediately.
 */

export interface FutureBalanceRow {
    date?: string;
    type?: string;
    amount?: number;
    principalAmount?: number;
    sourceAccountId?: string;
    sourceDebtId?: string;
    linkedDebtId?: string;
    linkedPlanId?: string;
    linkedInstallmentId?: string;
    isPlanRefund?: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PREFIX = 'This date is in the future. Saving it now would change your balance today.';

export const FUTURE_EXPENSE_MESSAGE =
    `${PREFIX} Choose today or an earlier date, choose no account, or add it as an upcoming bill in Subscriptions.`;

export const FUTURE_INCOME_MESSAGE =
    `${PREFIX} Choose today or an earlier date, choose no account, or add it as an expected invoice on the Income page.`;

export const FUTURE_DEBT_PAYMENT_MESSAGE =
    `${PREFIX} Choose today or an earlier date.`;

const hasId = (value: string | undefined): boolean =>
    typeof value === 'string' && value.length > 0;

/**
 * Whether saving this row causes `onTransactionWrite` (or a plan refund) to
 * move an account, card, debt or BNPL plan balance.
 *
 * Income with only `linkedDebtId` (student loan allocation) and rows with no
 * balance link (Emergency Dip, plain rows) do not move a balance.
 */
export function movesBalance(row: FutureBalanceRow | null | undefined): boolean {
    if (!row) return false;
    return hasId(row.sourceAccountId)
        || hasId(row.sourceDebtId)
        || (row.type === 'expense' && hasId(row.linkedDebtId))
        || row.isPlanRefund === true;
}

const sameNumber = (a: number | undefined, b: number | undefined): boolean => {
    if (a === undefined && b === undefined) return true;
    if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= 1e-9;
};

const effectivePrincipal = (row: FutureBalanceRow): number | undefined =>
    row.principalAmount ?? row.amount;

const sameId = (a: string | undefined, b: string | undefined): boolean =>
    (a || '') === (b || '');

function sameStoredFutureBalance(row: FutureBalanceRow, before: FutureBalanceRow, today: string): boolean {
    if (!before.date || !ISO_DATE_RE.test(before.date) || before.date <= today) return false;
    if (!movesBalance(before)) return false;
    return row.date === before.date
        && (row.type || '') === (before.type || '')
        && sameNumber(row.amount, before.amount)
        && sameNumber(effectivePrincipal(row), effectivePrincipal(before))
        && sameId(row.sourceAccountId, before.sourceAccountId)
        && sameId(row.sourceDebtId, before.sourceDebtId)
        && sameId(row.linkedDebtId, before.linkedDebtId)
        && sameId(row.linkedPlanId, before.linkedPlanId)
        && sameId(row.linkedInstallmentId, before.linkedInstallmentId)
        && Boolean(row.isPlanRefund) === Boolean(before.isPlanRefund);
}

function messageFor(row: FutureBalanceRow): string {
    if (row.isPlanRefund === true || (row.type === 'expense' && hasId(row.linkedDebtId))) {
        return FUTURE_DEBT_PAYMENT_MESSAGE;
    }
    if (row.type === 'income') {
        return FUTURE_INCOME_MESSAGE;
    }
    return FUTURE_EXPENSE_MESSAGE;
}

/**
 * Returns a user-facing refusal sentence if saving `row` on `today` (YYYY-MM-DD)
 * would create or change a future-dated balance effect, or `null` if allowed.
 *
 * When `before` is provided (editing an already-stored row), edits to a stored
 * future row stay allowed when they move the date to today or earlier, clear
 * the balance link, or change only non-balance fields (text, category,
 * isRecurring).
 */
export function futureBalanceProblem(
    row: FutureBalanceRow | null | undefined,
    today: string,
    before?: FutureBalanceRow | null
): string | null {
    if (!row || !row.date || !ISO_DATE_RE.test(row.date) || !ISO_DATE_RE.test(today)) return null;
    if (row.date <= today) return null;
    if (!movesBalance(row)) return null;
    if (before && sameStoredFutureBalance(row, before, today)) return null;
    return messageFor(row);
}
