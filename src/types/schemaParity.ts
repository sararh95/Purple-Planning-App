import type { z } from 'zod';
import type {
    transactionSchema,
    budgetSchema,
    goalSchema,
    accountSchema,
    subscriptionSchema,
    debtSchema,
    incomeSourceSchema,
    sinkingFundSchema,
    loanAllocationSchema
} from '../schemas/finance.schemas';
import type {
    Transaction,
    Budget,
    Goal,
    Account,
    Subscription,
    Debt,
    IncomeSource,
    SinkingFund,
    LoanAllocation
} from './index';

/**
 * Compile-time parity between the hand-written interfaces and the Zod schemas.
 *
 * BL-O80. The row described "two independent definitions that have drifted", and
 * that is half the story: `finance.schemas.ts` does export
 * `z.infer<typeof …>` aliases under the same names, but **nothing imports them**
 * — every component uses the interfaces in `types/index.ts`, and only the schema
 * OBJECTS are imported, by `FinanceContext` for validation.
 *
 * So the hazard is not two competing types. It is that the interface says what
 * the app believes a record contains, while the schema decides what actually
 * reaches Firestore: `saveData` validates before writing, and `z.object()` STRIPS
 * unknown keys. A field present on the interface but missing from the schema is
 * therefore dropped on save, silently, with no type error anywhere. That is
 * exactly BL-O82, and it is how `Subscription.endDate` came to be read and
 * written by two files while absent from the interface.
 *
 * These assertions make either direction of drift a `tsc` failure, which CI
 * already runs. They cost nothing at runtime — this module emits no JavaScript.
 *
 * If one fails, do NOT delete the assertion. Decide which side is right:
 *   - the app needs to store the field  → add it to the schema
 *   - the field is not meant to persist → take it off the interface
 */

/** Fails to compile unless `T` is exactly `true`. */
type Assert<T extends true> = T;

/** Keys on `A` that `B` does not have. `never` when A adds nothing. */
type ExtraKeys<A, B> = Exclude<keyof A, keyof B>;

/** True only when `T` is `never` — i.e. the key sets line up. */
type NoExtras<T> = [T] extends [never] ? true : false;

type SchemaOf<S extends z.ZodType> = z.infer<S>;

/* ── Interface → schema: a key here that the schema lacks is STRIPPED on save ── */

/**
 * `_isRestore` is the ONE deliberate exception, in one direction only. It is a
 * transient marker the server stamps during a snapshot restore so
 * onTransactionWrite knows to skip the money cascade, and that trigger deletes it
 * again immediately (BL-O49). It must never persist from a client write, so the
 * schema stripping it is the correct behaviour rather than drift.
 *
 * Exempted by name, not by weakening the check: any OTHER new key on the
 * interface still fails the build.
 */
type _TransactionWritesFully = Assert<
    NoExtras<Exclude<ExtraKeys<Transaction, SchemaOf<typeof transactionSchema>>, '_isRestore'>>
>;
type _BudgetWritesFully = Assert<NoExtras<ExtraKeys<Budget, SchemaOf<typeof budgetSchema>>>>;
type _GoalWritesFully = Assert<NoExtras<ExtraKeys<Goal, SchemaOf<typeof goalSchema>>>>;
type _AccountWritesFully = Assert<NoExtras<ExtraKeys<Account, SchemaOf<typeof accountSchema>>>>;
type _SubscriptionWritesFully = Assert<NoExtras<ExtraKeys<Subscription, SchemaOf<typeof subscriptionSchema>>>>;
type _DebtWritesFully = Assert<NoExtras<ExtraKeys<Debt, SchemaOf<typeof debtSchema>>>>;
type _IncomeSourceWritesFully = Assert<NoExtras<ExtraKeys<IncomeSource, SchemaOf<typeof incomeSourceSchema>>>>;
type _SinkingFundWritesFully = Assert<NoExtras<ExtraKeys<SinkingFund, SchemaOf<typeof sinkingFundSchema>>>>;
type _LoanAllocationWritesFully = Assert<NoExtras<ExtraKeys<LoanAllocation, SchemaOf<typeof loanAllocationSchema>>>>;

/* ── Schema → interface: a key here the interface lacks is stored but INVISIBLE ── */

type _TransactionSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof transactionSchema>, Transaction>>>;
type _BudgetSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof budgetSchema>, Budget>>>;
type _GoalSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof goalSchema>, Goal>>>;
type _AccountSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof accountSchema>, Account>>>;
type _SubscriptionSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof subscriptionSchema>, Subscription>>>;
type _DebtSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof debtSchema>, Debt>>>;
type _IncomeSourceSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof incomeSourceSchema>, IncomeSource>>>;
type _SinkingFundSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof sinkingFundSchema>, SinkingFund>>>;
type _LoanAllocationSeesAll = Assert<NoExtras<ExtraKeys<SchemaOf<typeof loanAllocationSchema>, LoanAllocation>>>;
