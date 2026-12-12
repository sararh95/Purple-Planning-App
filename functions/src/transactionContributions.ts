/**
 * What a transaction does to a debt's balance — the two directions.
 *
 * Pure, and in a module with ZERO imports, for the reason documented at length
 * in `bnplAggregation.ts`: `triggers.ts` opens with
 * `import { onDocumentWritten } from "firebase-functions/v2/firestore"`, and the
 * root CI jobs (`npm run typecheck`, `npm run test:unit`) only run `npm ci` at
 * the repository root. Anything a unit test imports from there dies on
 * ERR_MODULE_NOT_FOUND in CI while passing on a dev box.
 *
 * These two rules decide whether a loan gets written down and whether a card
 * gets charged. `debtContribution` already cost a student loan its balance once
 * (`BL-O107`) and was reachable only through the emulator suite. Now both are
 * directly testable.
 */

/**
 * The only two fields either rule reads. Declared structurally rather than
 * imported so this module keeps its zero imports — importing `Transaction` from
 * `triggers.ts` would pull `firebase-functions` back in behind it, which is the
 * whole thing this file exists to avoid.
 */
export interface ContributionInput {
    type?: string | null;
    amount?: number | null;
    principalAmount?: number | null;
}

/**
 * What a transaction contributes to the debt it is linked to.
 *
 * BL-O107: this used to be `transaction.amount`, with no check on `type`. A debt
 * balance only moves when you *pay* it, and only an expense is a payment —
 * but `addLoanAllocation` generates one INCOME row per month carrying
 * `linkedDebtId`, because the Deferred Funds widget matches on exactly that
 * pair to find allocated loan money. Every one of those rows was therefore
 * treated as a repayment and written off the student loan, so spreading a
 * disbursement across twelve months quietly paid the loan down by its own
 * value. The link is right; reading it as a payment was not.
 *
 * Income linked to a debt (a disbursement, or a record-keeping link) is stored
 * and displayed, and leaves the balance alone. A refund credited back to a card
 * is deliberately NOT handled here — it belongs with the explicit charge/refund
 * model in DEBT_SPEC.md (B8, C4), not with a guess about what an income row
 * means.
 */
export const debtContribution = (t: ContributionInput | null | undefined): number => {
    if (t?.type !== 'expense') return 0;
    const total = t.amount || 0;
    const principal = t.principalAmount ?? total;
    if (!Number.isFinite(principal) || principal < 0 || principal > total) throw new Error('Principal must be between zero and the payment total');
    return principal;
};

/**
 * What a transaction CHARGED TO a liability does to its balance — spec `B8`,
 * `DEBT_SPEC` Part 6.
 *
 * The mirror image of `debtContribution`. That one answers "how much did this
 * pay OFF the debt"; this answers "how much did this put ON it". A purchase
 * charged to a card raises the balance; a refund credited back to the same card
 * lowers it. `debtContribution`'s own note said a card refund belonged with the
 * explicit charge/refund model rather than with a guess about what an income row
 * means — this is that model, and this is where the refund lands.
 *
 * Gated on `type` from the first line, deliberately. Its sibling
 * `handleSourceAccountUpdate` reads `amount` raw with no type check, which is
 * safe today only because `sourceAccountId` is set exclusively by `addExpense`.
 * That is a property of one caller, not of the code — the exact shape BL-O107
 * had before it cost a loan its balance. This path does not inherit it.
 */
export const chargeContribution = (t: ContributionInput | null | undefined): number =>
    t?.type === 'expense' ? (t.amount || 0)
        : t?.type === 'income' ? -(t.amount || 0)
            : 0;
