/**
 * What retiring one user's mirror accounts would change — pure, and in a module
 * with ZERO imports.
 *
 * `DEBT_SPEC` Part 6 stage 4. A liability account used to auto-create a matching
 * debt, so every credit card the user owns exists as two documents. Stage 3
 * stopped new pairs being made; this decides what to do about the ones already
 * there.
 *
 * Separated from the callable that executes it for the reason documented in
 * `bnplAggregation.ts`: anything importing `firebase-functions` cannot be unit
 * tested by the root CI jobs, which only `npm ci` at the repository root. A
 * repair that deletes documents and rewrites transactions is the last thing that
 * should be reachable only through an emulator.
 */

export interface MirrorAccountLike {
    id: string;
    name?: string | null;
    type?: string | null;
    balance?: number | null;
}

export interface MirrorDebtLike {
    id: string;
    name?: string | null;
    balance?: number | null;
    linkedAccountId?: string | null;
}

export interface MirrorTransactionLike {
    id: string;
    sourceAccountId?: string | null;
    sourceDebtId?: string | null;
}

export interface MirrorPair {
    accountId: string;
    debtId: string;
    name: string;
    /** What the debt says is owed — the number that survives. */
    debtBalance: number;
    /** What the account said, as a positive magnitude. Liability balances are stored negative. */
    accountBalance: number;
    /** debtBalance − accountBalance. Non-zero means the pair had drifted. */
    drift: number;
    /** Transactions charged to the account, which must be re-pointed at the debt. */
    transactionIds: string[];
}

export interface MirrorRepairPlan {
    pairs: MirrorPair[];
    /** Debts whose `linkedAccountId` names an account that is already gone. */
    orphanedDebtIds: string[];
    totalTransactions: number;
    /** True when any pair disagreed by more than a cent. */
    hasDrift: boolean;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * @param alreadyRepairedAccountIds Accounts a previous run already retired.
 *   Skipping them is what makes a second run a no-op rather than a second
 *   attempt at documents that no longer exist.
 */
export const planAccountMirrorRepair = (
    debts: readonly MirrorDebtLike[] | null | undefined,
    accounts: readonly MirrorAccountLike[] | null | undefined,
    transactions: readonly MirrorTransactionLike[] | null | undefined,
    alreadyRepairedAccountIds: readonly string[] = []
): MirrorRepairPlan => {
    const plan: MirrorRepairPlan = {
        pairs: [], orphanedDebtIds: [], totalTransactions: 0, hasDrift: false
    };
    if (!Array.isArray(debts)) return plan;

    const done = new Set(alreadyRepairedAccountIds);
    const accountById = new Map<string, MirrorAccountLike>();
    for (const a of accounts || []) if (a?.id) accountById.set(a.id, a);

    // Group the charges once, rather than scanning every transaction per pair.
    const chargesByAccount = new Map<string, string[]>();
    for (const t of transactions || []) {
        const src = t?.sourceAccountId;
        if (!src || !t.id) continue;
        // Already re-pointed by an earlier run — leave it alone.
        if (t.sourceDebtId) continue;
        const list = chargesByAccount.get(src);
        if (list) list.push(t.id);
        else chargesByAccount.set(src, [t.id]);
    }

    for (const debt of debts) {
        const accountId = debt?.linkedAccountId;
        if (!accountId || !debt.id) continue;
        if (done.has(accountId)) continue;

        const account = accountById.get(accountId);
        if (!account) {
            // The account is gone but the debt still claims it. Nothing to
            // delete or re-point; the stale link just needs clearing, or
            // `deleteDebt` will keep trying to delete a document that is not
            // there (BL-O120's other half).
            plan.orphanedDebtIds.push(debt.id);
            continue;
        }

        const debtBalance = round2(debt.balance || 0);
        // Liability accounts are stored NEGATIVE; compare magnitudes.
        const accountBalance = round2(Math.abs(account.balance || 0));
        const drift = round2(debtBalance - accountBalance);
        const transactionIds = chargesByAccount.get(accountId) || [];

        if (Math.abs(drift) > 0.005) plan.hasDrift = true;
        plan.totalTransactions += transactionIds.length;
        plan.pairs.push({
            accountId,
            debtId: debt.id,
            name: debt.name || account.name || 'Unnamed',
            debtBalance,
            accountBalance,
            drift,
            transactionIds
        });
    }

    return plan;
};
