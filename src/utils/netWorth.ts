/**
 * Net worth — one rule, used by every screen that shows it.
 *
 * BL-O54. Three screens computed this three different ways and disagreed with
 * each other on the same data: Dashboard (`:118`), Planning (`:45`) and
 * NetWorthChart (`:13`) — the last of which renders *on* the Dashboard, so one
 * screen showed two different net worths at once.
 *
 * They differed in two independent ways, and only the first was logged:
 *
 * 1. BNPL. Dashboard excluded only `credit_card`/`loan` from assets but counted
 *    `bnpl` as a liability, so a BNPL account landed in BOTH sides and was
 *    subtracted twice. Planning and the chart left it in assets alone.
 *
 * 2. Linked debts — the worse one. Creating a liability *account* auto-created
 *    a matching *debt* carrying `linkedAccountId` (FinanceContext, "AUTO-SYNC:
 *    If account is a liability, create a corresponding Debt"). So the same
 *    obligation existed as both records, by design. Dashboard knew this and
 *    filtered `!d.linkedAccountId`. Planning and the chart summed every debt,
 *    and so counted every liability account the user owns TWICE.
 *
 * **That second cause is now closed at the source** (`DEBT_SPEC` Part 6): a
 * liability account is never created, so no new pair can exist. The guard below
 * stays anyway, and deliberately — it is now tolerance for LEGACY pairs. A user
 * who has not yet run `reconcileAccountDebtMirrors` still has both records, and
 * removing the guard before their repair has run would double-count them for
 * real. It becomes a no-op once no mirrors remain anywhere; deleting it then is
 * cosmetic, and cosmetic work is not worth a wrong number in the meantime.
 *
 * Card overpayments are assets: a negative debt balance or a positive legacy
 * card-account balance means credit. Other liabilities retain their magnitude
 * convention. For a linked credit-card pair, the debt's balance is the truth
 * and the mirror credit-card account is skipped; other linked pairs still
 * contribute once through the account. Credit is included in net worth, but is
 * not spendable bank cash.
 */

/**
 * The canonical liability set. It used to have to match `liabilityTypes` in
 * FinanceContext's auto-sync, because that list decided whether an account got a
 * paired debt at all; the auto-sync is gone, so there is no longer a second list
 * to keep in step.
 *
 * It is still needed: existing liability accounts remain until their owner runs
 * the stage-4 repair, and until then they must be recognised so they land on the
 * liability side rather than being counted as assets.
 *
 * `mortgage` is not in `Account['type']` (nor in `accountSchema`), so it cannot
 * reach here from a real account today. It stays because `Debt['type']` has it
 * and the auto-sync list has it; dropping it would make the two lists disagree
 * for no gain.
 */
export const LIABILITY_ACCOUNT_TYPES = ['credit_card', 'loan', 'bnpl', 'mortgage'] as const;

export interface AccountLike {
    id?: string | null;
    type?: string | null;
    balance?: number | null;
}

export interface DebtLike {
    balance?: number | null;
    linkedAccountId?: string | null;
}

/**
 * True when an account TYPE represents money owed. Separate from
 * `isLiabilityAccount` because several call sites (ManageAccountsModal's save
 * handler and its form) hold only the type string, not an account object.
 */
export const isLiabilityType = (type: string | null | undefined): boolean =>
    (LIABILITY_ACCOUNT_TYPES as readonly string[]).includes(type ?? '');

/** True when the account represents money owed rather than money held. */
export const isLiabilityAccount = (account: AccountLike | null | undefined): boolean =>
    !!account && isLiabilityType(account.type);

export interface NetWorthBreakdown {
    /** Asset balances plus card credit. */
    assets: number;
    /** Nonnegative amounts owed, from non-mirror accounts, unlinked debts, and card-pair debts. */
    liabilities: number;
    /** assets - liabilities. */
    netWorth: number;
}

/**
 * The single net-worth calculation. Pass the raw accounts and debts arrays;
 * the double-count guards live here so no caller has to remember them.
 */
export const computeNetWorth = (
    accounts: readonly AccountLike[] = [],
    debts: readonly DebtLike[] = []
): NetWorthBreakdown => {
    const safeAccounts = accounts ?? [];
    const safeDebts = debts ?? [];

    const creditCardAccountIds = new Set<string>();
    for (const account of safeAccounts) {
        if (account?.type === 'credit_card' && account.id) {
            creditCardAccountIds.add(account.id);
        }
    }

    const mirrorAccountIds = new Set<string>();
    for (const debt of safeDebts) {
        if (debt?.linkedAccountId && creditCardAccountIds.has(debt.linkedAccountId)) {
            mirrorAccountIds.add(debt.linkedAccountId);
        }
    }

    let assets = 0;
    let liabilities = 0;

    for (const account of safeAccounts) {
        // For a card pair, the debt's balance is the truth; skip the mirror credit_card account.
        if (account?.type === 'credit_card' && account.id && mirrorAccountIds.has(account.id)) {
            continue;
        }
        const balance = account?.balance || 0;
        if (account?.type === 'credit_card' && balance > 0) {
            assets += balance;
        } else if (isLiabilityAccount(account)) {
            liabilities += Math.abs(balance);
        } else {
            assets += balance;
        }
    }

    for (const debt of safeDebts) {
        // For a credit-card pair, the debt's balance is the truth and its mirror
        // account is skipped above. Any other linked debt is still skipped so
        // the obligation is counted once through its non-card account.
        if (debt?.linkedAccountId && !creditCardAccountIds.has(debt.linkedAccountId)) continue;
        const balance = debt?.balance || 0;
        if (balance < 0) assets -= balance;
        else liabilities += balance;
    }

    return { assets, liabilities, netWorth: assets - liabilities };
};
