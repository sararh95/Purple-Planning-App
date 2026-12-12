# 💳 Debts, Credit Cards & BNPL — audit, benchmark, and behaviour spec

**Written 2026-08-24. No code changes in this PR — this is the reading step.**

Two questions, answered in order:

1. **How does ours work today?** (Part 1 — what the code actually does, with
   receipts, and the 19 defects that reading it turned up.)
2. **How does everyone else do it?** (Part 2 — the real products first, then the
   apps that track them.)

Then the thing both were for: **Part 3, how ours should behave** — a numbered
feature list, each item written so it can be checked rather than admired.
Part 4 orders the work. Part 5 is the handful of decisions that are Sara's,
not mine.

Defects found while reading are logged as `BL-O106`–`BL-O124` in
[BUG_LEDGER.md](BUG_LEDGER.md); this document does not restate them in full.
Behaviour we simply never built is **not** a ledger row — it is Part 3.

---

# Part 1 — How it works today

## 1.1 The data model: one collection, five different shapes

Everything lives in `users/{uid}/debts/{debtId}`, typed by a single `Debt`
interface (`src/types/index.ts:85-118`) with an optional `type` discriminator:
`credit_card | loan | bnpl | mortgage | student_loan | other`.

One shape carries all five products, so most fields are optional and only
meaningful for some types:

| Field | Means | Real for |
|---|---|---|
| `balance`, `rate`, `minPayment` | The core triple | all (but see 1.4) |
| `dueDate` | Day-of-month 1-31 | all except BNPL |
| `creditLimit` | Limit | credit cards, BNPL providers |
| `targetPayment` | User's chosen monthly payment ≥ min | all |
| `projectedInstallments` | Generated payoff plan, first 24 months | non-BNPL |
| `frequency` / `startDate` / `installmentsTotal` / `installmentsPaid` | Legacy BNPL | nothing current |
| `bnplPlans[]` | **Legacy** embedded plan array | pre-V2 accounts |
| `studentLoanDetails` | Disbursement, in_school/grace/repayment, grad date | student loans |

BNPL adds a hierarchy: a **provider** debt (Klarna, Afterpay) owns N **plans**
in a `bnpl_plans` subcollection, each with an explicit `installments[]` array
(`src/types/index.ts:63-83`, `src/schemas/finance.schemas.ts:141-152`). A plan
carries `apr` — captured by the form and **read by nothing** (`BL-O118`).

There are therefore **two live representations of a BNPL plan**: the legacy
array on the debt and the V2 subcollection. `BNPLProviderCard.tsx:50-58` reads
whichever is non-empty, and a user-facing "Optimize" button migrates one to the
other (`:67`). Every consumer has to know about both, and several only know
about one (`BL-O113`).

## 1.2 Who owns the numbers

This is the part worth internalising, because most of the defects are two
writers disagreeing about who owns a field.

```
                    client writes                     server owns
                    ─────────────                     ───────────
credit card /   ┌─ transaction { linkedDebtId } ──►  onTransactionWrite
loan / mortgage │                                     └─ debt.balance -= amount
                │                                     └─ linked account += amount
                └─ transaction { sourceAccountId } ─► └─ account.balance -= amount
                                                      └─ debts linked to it += amount

BNPL            ┌─ plan doc write (add/edit/delete) ► onBNPLPlanWrite
                │                                     └─ debt.balance   = Σ plan.remainingBalance
                │                                     └─ debt.minPayment= Σ installments due THIS month
                │                                    refreshBnplMinimumsDaily (03:00 PT)
                │                                     └─ same sums, so a new month is right by morning
                └─ installments[i].status = 'paid' ─► onTransactionWrite (via linkedPlanId)
                   + expense { linkedPlanId }         └─ plan.remainingBalance -= amount
                                                      └─ plan.status = completed at 0
                                                      └─ plan.installmentsPaid += 1

student loan    ┌─ client-side daily ticker ────────► (no server involvement)
(in_school)     └─ FinanceContext:1495 accrues interest into debt.balance
```

Three rules hold this together, and they are correct:

- **The client never does money maths for a cascade.** It states an intent
  (which installment, which debt) and the server decides the numbers
  (`BL-O71`, documented at `FinanceContext.tsx:1345`).
- **BNPL balances are derived, never assigned.** `onTransactionWrite`
  deliberately skips `debt.balance` when `type === 'bnpl'`
  (`functions/src/triggers.ts:122`) so only the aggregation writes it.
- **The aggregation is shared** between the write-triggered and nightly paths
  (`aggregateBnplPlans`, `bnplTriggers.ts:12`) so the two cannot drift.

## 1.3 The screens

| Screen | What it does with debt |
|---|---|
| `/#/debt` (`DebtCalculator.tsx`) | Strategy picker, toxic/neutral/leverage grouping by APR vs an investment-return slider, BNPL provider cards, the simulator. Two buttons here do nothing (`BL-O116`). |
| `/#/expenses` (`Expenses.tsx`) | Debt list grouped by type, "Pay Now" per card, total-debt and daily-interest tiles. |
| `DebtSimulator` | Baseline (minimums only) vs accelerated (extra + one-off), month-by-month burn-down chart, pay order. |
| `AddExpenseModal` | Debt payment with an optional **principal/interest split** — interest is written as a separate `Interest & Fees` expense with no debt link. |
| `AddDebtModal` (879 lines) | Type picker → standard form / BNPL provider / BNPL plan with a generated installment table. |
| Dashboard, calendar, obligations | Due-date projection, BNPL installments, Safe-to-Spend. |
| `sendBillReminders` (daily 08:00 PT) | Email for debt due dates within N days — **provider-level only**; it reads `debt.dueDate` and `debt.minPayment` (`functions/src/reminders.ts:74`), so no BNPL installment ever produces a reminder. |

## 1.4 What the app does not model at all

This is the honest list. None of it is broken code — it is behaviour that was
never written, and it is why the numbers on screen drift from the numbers on
the user's real statement.

1. **Interest never accrues on a credit card, loan or mortgage.** The only
   accrual in the codebase is the student-loan in-school ticker
   (`FinanceContext.tsx:1495`). `DebtCard` prints `$X/mo interest`
   (`DebtCard.tsx:41`) as a display-only estimate that never reaches a balance.
   A card left alone for six months shows the same balance it started with.
2. **No statement cycle.** No statement date, no statement balance, no grace
   period, no "pay this by the 14th and owe no interest". The app knows one
   number (`balance`) where a real card has three.
3. **Minimum payments are static.** `minPayment` is whatever the user typed,
   forever. Real minimums are recomputed every cycle from the balance.
   `calculateTotalMinPayment` (`debtCalculations.ts:56`) and the payoff
   simulation both trust it.
4. **No utilization history and no reporting date** — utilization is drawn from
   the live balance (`DebtCard.tsx:210`), which is not the number that reaches
   a credit bureau (see 2.1).
5. **No promo APR, no 0% intro period, no balance transfer, no cash-advance
   rate, no annual fee.** One `rate` per debt.
6. **No late fee, no missed payment, no delinquency state.** An overdue
   installment is indistinguishable from a future one. *(Half-closed: `T0.5`
   gave installments a real state machine and made arrears loud. Late FEES are
   still unmodelled — `C7`.)*
7. **No paid-off state.** `balance` floors at 0 (`triggers.ts:125`) and the debt
   stays in every list, every sort and every simulation forever.
8. ~~**No BNPL refund/return path**, no reschedule, no plan-level APR maths~~ —
   the three things BNPL users actually do (2.1). *(All three shipped: refunds
   `C4` in `T3.1`, reschedule `C5` in `T3.3`, plan APR `C6` in `T2.2`.)*
9. ~~**The payoff simulator amortises BNPL like a revolving balance**~~: it fed
   the provider's `minPayment` — a figure that means *"due in the current
   calendar month"* — into a loop that treated it as a permanent monthly payment
   at the provider's `rate` (0). A fixed 4-installment schedule is not that
   shape, so BNPL made every debt-free date wrong. *(Closed by `T2.1`: the
   simulator now reads the real dated schedule. The severe half was that a plan
   starting NEXT month reported `minPayment: 0`, which fell into the simulator's
   missing-data guard and became `max(50, balance × 1%)` a month — a $400 plan
   became eight simulated months instead of two.)*
10. **No payoff order that the user chose.** Three strategies, all computed;
    no manual ordering, no "this one next regardless".

## 1.5 What is broken

Eighteen defects, logged in full in the ledger. Ranked by what they cost;
`BL-O106` and `BL-O122` are fixed (PR #34); `BL-O108`, `BL-O113`, `BL-O123`
and `BL-O124` (PR #35); the rest are open:

| ID | One line | Cost |
|---|---|---|
| ~~`BL-O123`~~ ✅ | **Nothing in the app could mark a BNPL installment paid** — the only screen with a Pay button hid the section for every V2 plan | The core BNPL action was unreachable |
| ~~`BL-O124`~~ ✅ | Two screens told every provider it had "0 active plans", reading the same dead legacy array | The app misstating its own data |
| ~~`BL-O106`~~ ✅ | Editing a BNPL plan resets every paid installment to `pending` and re-mints installment ids | Data loss + double payment |
| ~~`BL-O122`~~ ✅ | Saving that edit wrote `userId: 'temp'`, dropping the plan out of every collection-group view | The plan disappears |
| `BL-O107` | The debt cascade never checks transaction type, so loan-allocation **income** pays the loan down | Wrong balances, silently |
| `BL-O110` | An installment is marked paid before the expense is known to have landed | Paid installment, no money |
| ~~`BL-O108`~~ ✅ | "Delete plan" on a V2 provider zeroes the provider balance and deletes nothing | Wrong balance + phantom plan |
| `BL-O109` | Deleting a provider orphans its plans; they persist as "Unknown Provider" | Undeletable ghosts |
| `BL-O112` | Overdue BNPL installments vanish from the provider minimum | Understated obligations |
| `BL-O111` | Any linked transaction marks the month "Paid", whatever the amount | Hides a shortfall |
| ~~`BL-O113`~~ ✅ | A payment-date edit only reaches the *legacy* array, never a V2 installment | Silent no-op |
| `BL-O114` | BNPL plan writes bypass the Zod layer entirely | Unvalidated money data |
| `BL-O115` | The calendar counts a BNPL provider's minimum *and* its installments | Double-counted month |
| `BL-O116` | "Save Plan" saves nothing; "Import Debts" is a toast | Screens that lie |
| `BL-O117` | A payment below the interest charge produces an empty plan and no warning | Silence where a warning belongs |
| `BL-O118` | `plan.apr` is captured and read by nothing | Dead field |
| `BL-O119` | Dead code in the debt screens | Noise |
| `BL-O120` | Deleting a debt deletes its linked account without saying so | Surprise data loss |
| `BL-O121` | Payment detection is fuzzy name+amount matching, written 4 times, 4 ways | Disagreeing screens |

Two known items are already logged and unchanged: snapshots never capture
`bnpl_plans`, which is what keeps restore switched off (`BL-O48`,
`functions/src/snapshots.ts:18-36`), and money-plus-companion writes are still
unbatched (`BL-O77`).

---

# Part 2 — How everyone else does it

## 2.1 The products themselves

Before comparing apps: what is the user's card *actually* doing? Every app that
feels accurate is accurate because it models this, and every app that feels
wrong is wrong because it models `balance` alone — which is where we are today.

### Credit cards

- **Three balances, not one.** *Statement balance* is the snapshot at the
  cycle's close; *current balance* is live and includes purchases made since;
  *minimum due* is a third number. Paying the statement balance in full by the
  due date means **no interest at all**, even though the current balance is
  higher.
- **The grace period is a legal floor.** The CARD Act requires ≥21 days between
  statement close and due date. Its power is conditional: carry a balance and
  the grace period is lost, and new purchases start accruing from day one.
- **Interest is average-daily-balance**, compounded daily at `APR/365` — not the
  `balance × APR/12` single-shot our simulator uses.
- **The minimum is a formula, not a setting**: typically the greater of a flat
  floor (~$35-40) or 1-3% of the statement balance, **plus** accrued interest
  and fees. It moves every cycle.
- **Utilization is reported on the statement date, not the due date** — often
  ~3 weeks apart. The number that reaches the bureaus is the statement balance,
  so paying *before* the statement closes is what moves a score. Per-card
  utilization matters alongside the aggregate: one maxed card hurts even at 10%
  overall. The "under 30%" line is a ceiling, not a target — high scorers sit
  under 10%.

### BNPL

- **Pay-in-4 is the default shape**: 25% at checkout, then three payments every
  two weeks, 0% interest — Klarna, Afterpay, PayPal. Our installment generator
  matches this (`AddDebtModal.tsx:168`).
- **Longer plans are ordinary loans.** Affirm runs 6 weeks to 60 months, and the
  monthly ones carry real APR. A tracker that assumes 0% is wrong for a whole
  product line — and we capture `apr` and then ignore it (`BL-O118`).
- **Late fees are per-provider and small but real**: Afterpay caps at $8 or 25%
  of the order, whichever is less; Klarna charges after a 10-day grace. Affirm
  advertises none. A tracker that cannot represent "late" cannot warn about it.
- **Refunds cancel forward installments** and refund what was paid — the single
  most common BNPL event after payment, and one we have no path for at all.
- **Rescheduling is a first-class feature** in the providers' own apps (Afterpay
  allows one free reschedule per payment; Sezzle is known for it). Our
  installment dates are only editable by re-saving the whole plan — which is
  exactly what `BL-O106` destroys.
- **Credit reporting is in flux and worth tracking, not modelling.** Affirm has
  furnished to Experian since April 2025; Klarna and Afterpay have publicly
  declined; FICO has BNPL-aware score versions while the data to feed them is
  partial. The CFPB's 2024 interpretive rule treating BNPL like credit cards was
  **retracted in June 2025**. Design so BNPL *can* be shown as credit-reported
  later; don't assert it now.

## 2.2 The apps

| App | What it does with debt | Worth stealing |
|---|---|---|
| **YNAB** | The strongest model: a credit card *is* an account, and spending on it moves budgeted money into a **Credit Card Payment** category. That category is "money you actually have set aside to pay this card". Overspending on a card is a distinct, named, explained state. | The idea that a card payment must be **funded**, not just scheduled. Our Safe-to-Spend subtracts minimums; YNAB reserves the money per card and shows the shortfall. |
| **Undebt.it** | The deepest payoff planner: 8 methods including **custom user ordering** and highest-monthly-payment; **snowflakes** (ad-hoc extra payments assigned to a specific future month); log payments and the debt-free date moves. | Snowflakes and custom order — both cheap for us, both absent. Our simulator has one global "extra" and no way to say "£800 tax refund in November". |
| **Monarch** | Manual debt accounts with payoff planning and score tracking; strong retrospective reporting. | Nothing structural — it tracks after the fact, which is the gap the next column names. |
| **Copilot** | Excellent categorisation and forecasting, **no debt payoff planner at all** — no avalanche/snowball, no loan projection. | Confirms payoff planning is a differentiator, not table stakes. |
| **Rocket Money / PocketGuard** | Bill-centric: due-date surfacing, negotiation, "what's left". | Due-date-first framing for obligations. |
| **Provider apps** (Klarna, Afterpay, Affirm) | Perfect fidelity for **their own** plans: schedule, autopay, reschedule, refunds. | The schedule UI. Also: they are the reason a user has 4 apps and no total. |

## 2.3 What that says about where we should stand

Three things fall out of the comparison:

1. **The cross-provider BNPL view is a genuine gap in the market.** Searching
   2026 round-ups for a BNPL tracker returns provider comparisons, not
   trackers — users are told to check each provider's own app. We already have
   the hierarchy (provider → plan → installment), the collection-group query and
   the calendar integration. This is the closest thing to a moat this app has,
   and it is currently the least reliable part of it (six of the sixteen
   defects are BNPL).
2. **The payoff planner is a real differentiator against the polished
   competition** — Copilot has none, and ours already simulates. It needs
   custom ordering, snowflakes, and BNPL modelled as a fixed schedule.
3. **We should adopt YNAB's funded-payment idea, not its ledger.** Users don't
   need double-entry; they need "you owe $340 in card minimums this month and
   $210 of it isn't covered".

What we should **not** chase: bank linking, credit-score display, negotiation.
Those are Plaid-and-partnerships problems, not modelling problems.

---

# Part 3 — How ours should behave

The feature list. Grouped, numbered, each written as a behaviour with a check
that would prove it. **P0** = correctness (the app currently states something
untrue), **P1** = the behaviour users expect from a debt tracker, **P2** = the
differentiators.

## A. Shared debt engine

| # | Behaviour | P | Check |
|---|---|---|---|
| A1 | A debt payment **reduces** the balance; a charge or income linked to a debt **increases** it or is refused. Direction is decided by transaction type on the server, never by the caller. | **P0** | Log a `$500` income against a student loan → balance unchanged. Today it falls by $500 (`BL-O107`). |
| A2 | Interest accrues on every interest-bearing debt on a fixed schedule, writing a visible `Interest` line — never a silent balance bump. | **P0** | A card at 22% with a $1,000 carried balance shows a dated interest charge each cycle, and `balance` matches the sum of its own transactions. |
| A3 | A debt has an explicit lifecycle: `active → paid_off → archived`, plus `closed`. Paid-off debts leave the payoff sort, the minimums total and Safe-to-Spend, and stay readable in history. | **P1** | Pay the last $40 → the card moves to a "Paid off 🎉" section, `calculateTotalMinPayment` drops by its minimum. |
| A4 | Partial payments are represented as partial. A month is `unpaid / partial / paid / overpaid` against the target, never a boolean. | **P0** | Target $200, pay $50 → "Paid $50 of $200 · $150 left", Pay button still live (`BL-O111`). |
| A5 | One shared helper decides whether a transaction is a payment for a given debt, and every screen uses it — id link first, heuristics only as a documented fallback. | **P0** | Calendar, obligations, debt card and Expenses agree on the same month (`BL-O121`). |
| A6 | Every money-changing debt action reports whether it landed. Nothing says "paid" on the strength of a fire-and-forget write. | **P0** | Pay an installment in a locked month → error, installment still pending (`BL-O110`). |
| A7 | Deleting anything states its blast radius before it happens, and cleans up after itself: a debt's linked account, a provider's plans. | **P1** | Delete a Klarna provider with 3 plans → confirm names both, and no orphans remain (`BL-O109`, `BL-O120`). |
| A8 | All debt writes pass the same validation layer as every other collection. | **P0** | A plan with a negative `remainingBalance` is refused client-side (`BL-O114`). |

## B. Credit cards

| # | Behaviour | P | Check |
|---|---|---|---|
| B1 | A card holds **statement balance**, **current balance** and **minimum due** as separate figures, with a statement day and a payment due day. | **P1** | Card shows "Statement $1,240 · Current $1,510 · Min $45 · Due 14 Sep". |
| B2 | Paying the **statement balance** in full by the due date accrues **no interest**; anything less starts interest on the carried balance and forfeits the grace period on new purchases until cleared. | **P1** | Pay $1,240 of a $1,240 statement → next cycle's interest is $0. Pay $1,200 → interest appears. |
| B3 | The minimum is **derived** each cycle — `max(floor, pct × statement balance) + interest + fees` — with the floor and percentage editable per card and seeded to sane defaults ($35, 2%). | **P1** | Balance falls from $3,000 to $900 → the minimum falls with it, and so does the minimums total. |
| B4 | Interest uses **average daily balance** at `APR/365`, so a mid-cycle payment reduces that cycle's interest. | **P2** | Paying on day 2 vs day 27 of the cycle produces different interest. |
| B5 | Utilization is shown per-card **and** overall, computed from the **statement** balance, with the reporting date labelled. Bands: <10% good, <30% ok, ≥30% flagged — described as a ceiling, never a target. | **P1** | A card at 90% is flagged even when the portfolio sits at 12%. |
| B6 | The app can say *"pay $X before the 3rd to report lower utilization"* — statement-date advice distinct from due-date advice. | **P2** | Insight names an amount, a date, and the resulting reported utilization. |
| B7 | Promotional rates are first-class: a `0% until <date>` period with the go-to APR after it, surfaced as it approaches. | **P2** | A promo ending in 60 days appears in insights with the balance that will start accruing. |
| B8 | A card's purchases can be charged **to** it — the balance rises — without needing an Account mirror. | **P1** | Charging a $60 dinner to the Amex raises the Amex balance by $60. |

## C. BNPL

| # | Behaviour | P | Check |
|---|---|---|---|
| C1 | Editing a plan **never** changes what has already been paid. Installment identity survives an edit; `status` and `paidDate` survive an edit. | **P0** | Edit a 4-installment plan with 2 paid → still 2 paid, same ids, remaining balance unchanged (`BL-O106`). |
| C2 | Deleting a plan deletes the plan, and the provider's balance re-derives from what is left. | **P0** | Delete 1 of 3 plans → balance = sum of the other 2 (`BL-O108`). |
| C3 | An installment is `pending / paid / overdue / refunded / rescheduled`. Overdue is loud, counts toward what is owed **now**, and never silently disappears at month end. | **P0** | An installment due 28 Jul, unpaid on 3 Aug, still appears in August's amount due (`BL-O112`). |
| | ⚠ **Shipped differently, on purpose.** Only three of those five are STORED — `pending / paid / cancelled`. `overdue` is derived from the due date and today (`T0.5`), and `rescheduled` from `originalDueDate` (`T3.3`). Both had to be: every aggregation counts rows whose status is `pending`, so promoting either to a status would take a still-owed installment out of the count — `BL-O112` in a new costume. A state that is a pure function of stored data should not also be stored. | | |
| C4 | A **refund/return** cancels remaining installments and reverses what was paid, as an auditable event. | **P1** | Return a $200 Nike order after 2 of 4 payments → 2 cancelled, $100 credited, plan `refunded`. |
| C5 | A single installment can be **rescheduled** — its date moves, nothing else does. | **P1** | Move installment 3 out by a week → the calendar moves, the amount doesn't, the plan stays active. |
| C6 | Interest-bearing plans are supported: `apr > 0` amortises properly with an interest split per installment. | **P1** | A 12-month Affirm plan at 15% shows total cost > total price, and the sum of installments matches. |
| C7 | Late fees are recordable per provider with the provider's own rule (flat, capped, or grace-period-based) and appear as their own line. | **P2** | Marking an Afterpay installment late adds a fee bounded by min($8, 25%). |
| C8 | One BNPL view across providers: everything due in the next 30 days, sorted by date, with the total. | **P1** | Four providers, ten installments, one list, one number. |
| C9 | The provider's `creditLimit` drives an available-to-spend figure, and a plan that would exceed it warns at creation. | **P2** | Klarna limit $1,000, $850 outstanding → adding a $300 plan warns. |
| C10 | Plans belong to exactly one representation. The legacy array is migrated once, server-side, and then gone. | **P1** | No screen needs `hasV2Plans ? … : …` (`BL-O113`). |
| C11 | BNPL installments generate reminders like any other bill. | **P1** | An installment due in 3 days appears in the daily reminder email. |

## D. Loans, mortgages & student loans

| # | Behaviour | P | Check |
|---|---|---|---|
| D1 | An amortising loan is defined by principal, rate, term and start — and its payment is **derived**, not typed. | **P1** | Entering $18,000 / 6.5% / 60 months yields $352.28/mo without the user computing it. |
| D2 | Every payment splits into principal and interest automatically, using the loan's own schedule. | **P1** | The split is right without the user filling in the interest box in `AddExpenseModal`. |
| D3 | Extra principal payments re-amortise: the payoff date moves, the payment doesn't. | **P2** | +$100/mo on a mortgage shortens the term and states the interest saved. |
| D4 | Student-loan deferment stays as-is (it works): in-school/grace accrues daily and is excluded from Safe-to-Spend, waking at graduation. But the accrual moves server-side. | **P1** | A user who doesn't open the app for a month still has correct interest (today the ticker only runs in an open tab). |
| D5 | Loan **disbursement** income is never mistaken for repayment. | **P0** | `addLoanAllocation`'s scheduled income leaves the loan balance alone (`BL-O107`). |

## E. Payoff planning

| # | Behaviour | P | Check |
|---|---|---|---|
| E1 | The simulator models each debt as its own product: revolving cards amortise, BNPL runs its fixed schedule to its own end date, loans follow their term. | **P1** | A user whose only debt is a 4-payment Klarna plan gets a debt-free date 6 weeks out, not a revolving projection. |
| E2 | Strategies: snowball, avalanche, hybrid, **plus a custom order the user drags**, plus highest-payment-first. | **P2** | Dragging a card to the top makes it the target regardless of rate or balance. |
| E3 | **Snowflakes**: a one-off extra payment assigned to a specific future month, as many as wanted. | **P2** | "$800 in November" shortens the plan and shows where it landed. |
| E4 | When a payment cannot cover the interest, the app **says so** — never returns silence. | **P0** | Min payment below monthly interest → "This never pays off — you need at least $X/mo" (`BL-O117`). |
| E5 | The plan is comparative and explicit: months saved, interest saved, debt-free date, against a stated baseline. | **P1** | Already true of `DebtSimulator`; keep it. |
| E6 | "Save Plan" persists a plan the user can return to, or the button goes. Same for "Import Debts". | **P0** | Reload after saving → the plan is there (`BL-O116`). |
| E7 | Payoff order accounts for BNPL's zero rate honestly: pay-in-4 is free money and should not be prioritised by avalanche, but its **schedule** is fixed and must be funded. | **P1** | A 0% BNPL plan sorts last by APR but never shows as "skippable" in a month it is due. |

## F. Money in, money out — alerts, calendar, Safe-to-Spend

| # | Behaviour | P | Check |
|---|---|---|---|
| F1 | Each obligation is counted exactly once, whatever the screen. | **P0** | A BNPL provider with a due day is not billed twice in the calendar (`BL-O115`). |
| F2 | Safe-to-Spend reserves what is genuinely due **in the remaining month**, including overdue items, minus what is already paid. | **P1** | Mid-month, with the card minimum paid, Safe-to-Spend rises by that minimum. |
| F3 | The app names the shortfall, YNAB-style: obligations due, money set aside, difference. | **P2** | "$340 due · $210 available · $130 short" with the three debts listed. |
| F4 | Reminders cover every payable thing — provider minimums, card statement dates, BNPL installments — at a lead time the user picks. | **P1** | An Afterpay installment 3 days out is emailed (`reminders.ts` reads plans, not just debts). |
| F5 | Overdue is a visible state everywhere, not an absence. | **P0** | A missed 28 Jul installment is red in August, not gone. |

## G. Data safety

| # | Behaviour | P | Check |
|---|---|---|---|
| G1 | A snapshot captures `bnpl_plans`; restore is re-enabled only once it does. | **P1** | Snapshot → add a plan → restore → the added plan is gone and balances agree (`BL-O48`). |
| G2 | Money and its companion record are written together or not at all. | **P1** | `BL-O77`, decided by Sara. |
| G3 | Balance-changing writes are attributable: every change to a debt balance traces to a transaction, an accrual, or a named user correction. | **P2** | A debt's balance can be reconstructed from its own history. |

---

# Part 4 — Sequencing

Four tiers. Each is a shippable PR series; the order is load-bearing where
noted.

### Tier 0 — Stop being wrong (P0 only, no schema change)

~~`BL-O106`~~ `BL-O107` ~~`BL-O108`~~ `BL-O110` `BL-O111` `BL-O112`
~~`BL-O113`~~ `BL-O115` `BL-O116` `BL-O117` `BL-O119` `BL-O121` ~~`BL-O123`~~ —
plus A1, A4, A5, A6, C1, C2, C3, D5, E4, F1.

**`BL-O123` led, and is done (PR #35).** Until the Pay button was reachable,
half of what the BNPL rules below describe could not be exercised at all —
which is why so much of this list went unnoticed. With it fixed, the lifecycle
is covered end to end by `tests/bnpl-plan-lifecycle.spec.ts`.

Mostly small, mostly local. Two shared helpers (`isPaymentFor(debt, tx)` and a
payment-status function returning `unpaid | partial | paid`) absorb most of the
UI half. `BL-O106` (done, PR #34) and `BL-O107` were the two actively
destroying data; `BL-O107` is now the one left.

**This tier needs no migration and no new fields.** It is worth doing on its own
before anything below.

### Tier 1 — One representation, validated (unblocks everything else)

C10 (kill the legacy array, server-side migration), A8 (`BL-O114`), A7
(`BL-O109`, `BL-O120`), G1. Then `Debt.status` (A3) and the BNPL installment
state machine (C3) as real fields.

Do this before Tier 2: adding statement-cycle fields to a type that still has
two BNPL representations doubles the work.

### Tier 2 — Model the products (the accuracy tier)

B1-B3, B5, B8, A2, D1, D2, D4, ~~E1~~ (`T2.1`), E7, F2, F4, ~~C6~~ (`T2.2`), C11.

The big one is **A2 + B1-B3 together** — statement cycle, derived minimums and
accrual are one feature wearing three hats, and shipping any one alone makes the
numbers *more* confusing, not less. Server-side, scheduled, next to
`refreshBnplMinimumsDaily`, which is already the right pattern.

### Tier 3 — The differentiators

~~C4~~, ~~C5~~ and ~~C8~~ (shipped early as `T3.1`–`T3.3` — see below), C7, C9
(the cross-provider BNPL view — Part 2.3's opening), E2, E3 (custom order +
snowflakes), B4, B6, B7, D3, F3, G3.

**C5 shipped with C4 and C8** because the three of them are the list in 2.1 of
"what BNPL users actually do", and doing two of the three leaves the same hole in
a different place. It is also the smallest of the three: one field on one
installment, and the provider's minimum re-derives from it with no new server
code. The design note is on C3 above — moving a date must not move an
installment out of `pending`.

**Why C4 jumped the queue.** Refunds sit in the "differentiators" tier, which
undersells them. A return is the most common BNPL event after a payment, and
without one the only moves were to keep paying for goods you no longer own or to
delete the plan — which erases the payments you really made. That is not a
missing feature, it is the app being *wrong* after an ordinary event, and wrong
beats missing. It also cost almost nothing: because every aggregate query
already filters `status == 'active'`, taking a plan out of that set removes it
from the provider balance, the minimums, the calendar, Monthly Obligations and
Safe-to-Spend in one client write, with no new server code at all.

**C8 was the highest value-per-line item in this document**, and it turned out
to depend on nothing at all — not even Tier 1. The plans were already in the
client: `allBNPLPlans` is a collection-group subscription over every plan the
user owns, filtered `status == 'active'`, and it was only ever drawn grouped by
provider — which is precisely the arrangement the providers' own apps already
give you. Shipped as `T3.2`: one pure function, one card, no schema change, no
server code.

The one rule in it worth remembering: **arrears bypass the horizon.** A window
measured forward from today would drop exactly the installments most worth
looking at — `BL-O112` one layer up.

---

# Part 5 — Decisions that are Sara's

1. ~~**Does a credit card become an Account, or stay a Debt?**~~ **DECIDED
   2026-08-25 (Sara): the Debt is the record; the mirror Account is retired.**
   The full model, what it costs and how existing data moves is Part 6.
2. **Manual entry only, or bank/BNPL import later?** It changes whether
   statement fields are user-entered (B1) or reconciled. Recommend: manual, with
   fields named the way an import would fill them.
3. **How much fidelity for interest?** Average daily balance (B4) is correct;
   monthly-on-statement-balance is one line of code and within a few cents for
   most users. Recommend monthly first, ADB in Tier 3.
4. **`BL-O77` (unbatched writes) — still deferred?** Tier 0's A6 makes the
   failure *visible* on the BNPL path; batching would make it impossible.
5. **Should BNPL show as credit-reported?** Affirm furnishes, Klarna and
   Afterpay do not, and the CFPB rule was retracted (2.1). Recommend: a
   per-provider flag, off by default, and no claims in the UI until it is set.

---

# Part 6 — Account-vs-Debt, resolved

**Decision (Sara, 2026-08-25): one object per obligation, and it is the `Debt`.
Liability `Account`s stop being created and existing ones are retired.**

## 6.1 What is actually there today

Worth stating precisely, because two of the four facts below are not what the
original write-up in Part 5 assumed.

1. **A liability account auto-creates a mirrored debt.** `addAccount` and
   `updateAccount` both do it (`FinanceContext.tsx`, "AUTO-SYNC: If account is a
   liability, create a corresponding Debt"), for
   `credit_card | loan | bnpl | mortgage`.
2. **The accounts UI already treats the Debt as the record.**
   `ManageAccountsModal` filters liability *accounts* out entirely
   (`!isLiabilityAccount(a)`) and maps *debts* in as the liability half of the
   list. So the mirror account is already invisible where a user manages
   accounts. Half of this decision has effectively been made already.
3. **Net worth is computed from the ACCOUNT side, not the debt side.**
   `computeNetWorth` sums `Math.abs(balance)` over liability accounts and then
   skips every debt carrying `linkedAccountId`. The mirror is what net worth
   counts; the debt is what every debt screen counts.
4. **The mirror is load-bearing for charging a purchase to a card.**
   `AddExpenseModal` offers `credit_card` accounts in its "paid from" picker,
   and `handleSourceAccountUpdate` moves that account's balance and cascades the
   opposite delta onto every debt with a matching `linkedAccountId`. So B8 —
   charge a purchase *to* a card and watch the balance rise — is not unbuilt at
   all. It is built, and it is built on the mirror.

(4) is the one that decides the shape of the work. "Delete the mirror" would
silently remove the only way to charge a card.

## 6.2 The model

- **`Debt` is the sole record of anything owed.** No liability `Account` is
  created, for any type.
- **`Account` means money you hold.** `checking`, `savings`, `cash`,
  `investment`. That is the whole of it.
- **A transaction's money source can be either.** `sourceAccountId` keeps its
  meaning — money left an asset account. A new `sourceDebtId` means the purchase
  was charged to a liability and **raises** that debt's balance. One field each,
  mutually exclusive, both optional.
- **Net worth becomes `assets − debts`, with no un-double-counting.** The
  `linkedAccountId` guard in `computeNetWorth` stops having anything to guard
  against. That the guard becomes *deletable* is the strongest single argument
  that this decision is the right one — but see the correction under 6.4 for when
  it may actually be deleted, which is later than this first sketch assumed.

## 6.3 What this buys

`BL-O54` was two screens disagreeing about net worth, and its root cause was one
obligation existing as two records. The guard closed the symptom; this closes the
cause. `BL-O120` — deleting a debt silently deletes an account that transactions
still point at — stops being possible, because there is no paired account to
delete. Every Tier 2 item (statement cycle, derived minimums, accrual) then has
exactly one object to hang off, which is why Part 4 said Tier 2 is cheaper after
this.

## 6.4 How it lands — four stages, in this order

The order matters: **the replacement for charge-to-card ships before the mirror
stops being created, and the mirror is not deleted until a dry run has been read
by a human.**

| Stage | What | Destructive? |
| :--- | :--- | :--- |
| 1 | This document. | No |
| 2 | `sourceDebtId` on transactions; the cascade raises the debt; the expense picker offers debts instead of mirror accounts. | No — additive |
| 3 | `addAccount` / `updateAccount` stop creating mirrors; liability types leave the account-type picker. | No — new data only |
| 4 | `reconcileAccountDebtMirrors`: rewrite `sourceAccountId` → `sourceDebtId` on affected transactions, then delete the mirror account. | **Yes** |

**Correction, made while implementing stage 3.** This table originally had
stage 3 also delete `computeNetWorth`'s `linkedAccountId` guard. That is the
wrong order and it would have been a live double-count: until a user has run the
stage-4 repair their mirrors still exist, and without the guard their liability
account and its debt would both be subtracted. The guard therefore **stays**,
re-documented as tolerance for legacy pairs. It becomes a no-op once no mirrors
remain, and deleting it then is cosmetic — which is the right time for cosmetic
work, and not before.

Stage 4 follows `reconcileLoanAllocations` exactly: **dry run by default**,
reports what it would change, writes only on `{ apply: true }`, records what it
touched in `users/{uid}/maintenance/` so a second run cannot double-apply, and is
surfaced by a Settings card that renders nothing once there is no drift.

## 6.5 The one thing that genuinely gets harder

A liability account can hold a balance the debt does not, if they ever drifted —
they are kept in step by best-effort companion writes (`BL-O77`), not by a
transaction. The repair therefore has to pick a winner. **It picks the Debt**,
because every debt screen, the payoff simulator and the BNPL aggregation already
read the debt, and the account is read only by net worth. The dry run reports any
pair that disagrees by more than a cent so the difference is seen before it is
resolved, rather than discovered afterwards.

---

## Sources

- [Statement vs. current balance — Experian](https://www.experian.com/blogs/ask-experian/current-balance-vs-statement-balance/) · [Citi](https://www.citi.com/credit-cards/understanding-credit-cards/statement-balance-vs-current-balance) · [Bankrate](https://www.bankrate.com/credit-cards/advice/statement-balance-vs-current-balance)
- [How minimum payments are calculated — Experian](https://www.experian.com/blogs/ask-experian/how-is-your-credit-card-minimum-payment-calculated/) · [Chase](https://www.chase.com/personal/credit-cards/education/basics/how-to-calculate-your-minimum-credit-card-payment)
- [Credit utilization, statement date and the 30% ceiling](https://www.switchwize.com/learn/credit-utilization-guide)
- [BNPL provider comparison — Klarna / Afterpay / Affirm](https://www.primewayfcu.com/blog/buy-now-pay-later-comparison) · [CNBC Select](https://www.cnbc.com/select/best-buy-now-pay-later-apps/) · [NerdWallet on Afterpay](https://www.nerdwallet.com/personal-loans/reviews/afterpay-buy-now-pay-later)
- [BNPL credit reporting and the retracted CFPB rule — CRS, Feb 2026](https://www.congress.gov/crs_external_products/R/PDF/R48858/R48858.2.pdf) · [Richmond Fed, 2026](https://www.richmondfed.org/publications/research/economic_brief/2026/eb_26-05)
- [Handling credit cards in YNAB](https://support.ynab.com/en_us/handling-credit-cards-overview-ry7cNub1s) · [Credit card overspending](https://support.ynab.com/en_us/credit-card-overspending-an-overview-HkMGpSbJs)
- [Undebt.it — payoff methods and snowflakes](https://undebt.it/how-undebt.it-works.php)
- [Copilot vs Monarch, 2026 — debt planner comparison](https://www.budgetlabs.io/blog/copilot-vs-monarch)
