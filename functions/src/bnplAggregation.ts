/**
 * The BNPL provider aggregate — pure money math, and deliberately in a module of
 * its own with ZERO imports.
 *
 * It lived in `triggers/bnplTriggers.ts` until a unit test tried to import it.
 * That file's first line is `import { onDocumentWritten } from
 * "firebase-functions/v2/firestore"`, and the root CI jobs (`npm run typecheck`,
 * `npm run test:unit`) only ever run `npm ci` at the repository root — so
 * `functions/node_modules` does not exist there and both jobs died on
 * ERR_MODULE_NOT_FOUND. It resolved fine on a dev box, where those modules are
 * installed, which is exactly why it reached CI.
 *
 * `budgetMatching.ts` is the precedent and the rule this follows: money rules
 * that the client and the server must agree on live in a module the client can
 * import without dragging the Cloud Functions runtime in behind them.
 *
 * `bnplTriggers.ts` re-exports `aggregateBnplPlans`, so the compiled
 * `lib/triggers/bnplTriggers.js` that `test-cascade.cjs` requires is unchanged.
 */

/** BL-O188: the home calendar, regardless of the server/browser's own zone. */
export const pacificDateString = (d: Date): string => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(d).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
};

/** Last day of the Pacific month. UTC is only used for calendar arithmetic. */
export const pacificMonthEnd = (d: Date): string => {
    const monthKey = pacificDateString(d).slice(0, 7);
    const [year, month] = monthKey.split("-").map(Number);
    return `${monthKey}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
};

/**
 * The BNPL provider aggregate: what a provider owes in total, what is payable
 * right now, and how much of that is already late.
 *
 * Extracted so the write-triggered path and the nightly refresh below cannot
 * drift apart — the same class of bug as BL-O54 and BL-O68.
 *
 * BL-O112: `amountDueNow` used to be `currentMonthDue` and counted only
 * installments falling in the CURRENT CALENDAR MONTH, which meant a payment you
 * missed on 28 July silently stopped being owed on 1 August. It vanished from
 * the provider's `minPayment`, and with it from `calculateTotalMinPayment`,
 * Safe-to-Spend and the payoff projection — while the provider was still
 * charging a late fee for it. Arrears do not expire, so the window is now
 * "anything not yet paid, due on or before the end of this month", which
 * naturally carries missed installments forward.
 *
 * Comparisons are STRING comparisons on YYYY-MM-DD. That format sorts
 * lexicographically, so `a <= b` is a correct date comparison with no parsing
 * at all — which is the one way this codebase has never got a date wrong.
 *
 * `overdueAmount` is day-accurate rather than month-accurate (due on the 5th,
 * today is the 20th → overdue) and is returned for reporting only. It is
 * deliberately NOT written to the debt: the client already holds every plan
 * live via the collection-group subscription and derives it there, and a stored
 * field would be stripped the next time the client saved the whole debt
 * document (the same trap documented in `loanRepair.ts`).
 */
export function aggregateBnplPlans(
    plans: readonly any[],
    now: Date
): { totalBalance: number; amountDueNow: number; overdueAmount: number } {
    const todayStr = pacificDateString(now);
    const monthEndStr = pacificMonthEnd(now);

    let totalBalance = 0;
    let amountDueNow = 0;
    let overdueAmount = 0;

    for (const plan of plans) {
        totalBalance += (plan?.remainingBalance || 0);
        if (!Array.isArray(plan?.installments)) continue;
        for (const inst of plan.installments) {
            if (inst?.status !== "pending") continue;

            const due = String(inst.dueDate ?? "");
            if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) continue; // unparseable → not counted

            const amount = inst.amount || 0;
            if (due <= monthEndStr) amountDueNow += amount;
            if (due < todayStr) overdueAmount += amount;
        }
    }

    return { totalBalance, amountDueNow, overdueAmount };
}

/**
 * BL-O141: the three kinds of BNPL provider, and the one rule that says which
 * of them its `bnpl_plans` documents may write.
 *
 * Plans used to live in a `bnplPlans` array on the debt itself. Both writers
 * of a provider's figures (`onBNPLPlanWrite` and the nightly
 * `refreshBnplMinimumsForUser`) summed ACTIVE documents only, so a provider
 * still on the old array read as owing nothing: the nightly job wrote its
 * balance to 0, and adding one plan document replaced the old balance with the
 * new plan's alone.
 *
 * - `no_plan_documents`: no document of any status. Its figures are not the
 *   documents' to write, so it is left alone.
 * - `mixed`: it has documents AND still an active embedded plan, so neither
 *   half alone is the whole debt. Left alone (the callers log it) rather than
 *   erase the embedded part.
 * - `plan_documents_only`: documents, and no active embedded plan. The
 *   documents are the whole truth, so today's aggregate applies, including 0
 *   once every plan is finished.
 *
 * `hadPlanDocument` is for the trigger: it runs because a plan document was
 * written, so the provider has one or had one a moment ago. Without it,
 * deleting or moving a provider's LAST document would read as "no plan
 * documents" and leave the old figure behind, counting a moved plan twice.
 */
export type BnplProviderKind = "no_plan_documents" | "mixed" | "plan_documents_only";

export function decideBnplProviderRefresh(
    debt: any,
    planDocuments: readonly any[],
    now: Date,
    hadPlanDocument = false
): { kind: BnplProviderKind; write: { balance: number; minPayment: number } | null } {
    if (planDocuments.length === 0 && !hadPlanDocument) return { kind: "no_plan_documents", write: null };

    const embedded: readonly any[] = Array.isArray(debt?.bnplPlans) ? debt.bnplPlans : [];
    if (embedded.some(plan => plan?.status === "active")) return { kind: "mixed", write: null };

    const { totalBalance, amountDueNow } = aggregateBnplPlans(
        planDocuments.filter(plan => plan?.status === "active"),
        now
    );
    return { kind: "plan_documents_only", write: { balance: totalBalance, minPayment: amountDueNow } };
}
