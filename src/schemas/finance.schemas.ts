import { z } from 'zod';

export const loanAllocationSchema = z.object({
    id: z.string(),
    debtId: z.string(),
    startMonth: z.string().regex(/^\d{4}-\d{2}$/),
    endMonth: z.string().regex(/^\d{4}-\d{2}$/),
    totalAmount: z.number().positive(),
    monthlyAmount: z.number().nonnegative(),
    lastMonthAmount: z.number().nonnegative().optional(),
    description: z.string()
});

// Transaction Schema
export const transactionSchema = z.object({
    id: z.string(),
    date: z.string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
        // BL-O60: the regex alone accepts dates that do not exist — 2026-02-31,
        // 2026-13-01, 2025-02-29. Deliberately a REFINE and not a coercion:
        // parseLocalDate cannot rescue 2026-02-31, it silently rolls forward to
        // March 3rd, which would move a money record into a different month and
        // a different budget without telling anyone. Reject it instead.
        .refine((v) => {
            const [y, m, d] = v.split('-').map(Number);
            if (m < 1 || m > 12 || d < 1) return false;
            return d <= new Date(y, m, 0).getDate(); // day 0 of next month = last day of this one
        }, 'That date does not exist'),
    amount: z.number().min(0, 'Amount must be positive'),
    principalAmount: z.number().min(0, 'Principal cannot be negative').optional(),
    description: z.string().min(1, 'Description is required').max(200, 'Description too long'),
    category: z.string().min(1, 'Category is required'),
    type: z.enum(['income', 'expense', 'transfer']),
    isRecurring: z.boolean().optional(),
    confidence: z.number().min(0).max(1).optional(),
    isSelected: z.boolean().optional(),
    isDuplicate: z.boolean().optional(),
    linkedDebtId: z.string().optional(),
    linkedPlanId: z.string().optional(),        // BNPL: which plan was this payment for
    linkedInstallmentId: z.string().optional(),  // BNPL: which installment was paid
    isPlanRefund: z.boolean().optional(),
    linkedSubscriptionId: z.string().optional(),
    linkedSubscriptionDate: z.string().optional(), // Explicit link: "Paid the Jan 16th bill"
    sourceAccountId: z.string().optional(),      // Account used to pay
    sourceDebtId: z.string().optional(),         // Liability the purchase was charged TO (spec B8)
    // BL-O80: `logIncome` passes `sourceId: source?.id` into addTransaction, and
    // this schema had no such field, so it was stripped on every save. Income.tsx
    // reads `t.sourceId` to tie a payment back to its source and, finding it
    // always undefined, fell through to matching on `category === source.name` —
    // so renaming a source orphaned its history and two sources sharing a name
    // collided. Persisted now.
    sourceId: z.string().optional(),
    linkedInvoiceId: z.string().optional()
});

// Budget Schema
export const budgetSchema = z.object({
    id: z.string().optional(),
    category: z.string().min(1, 'Category is required'),
    limit: z.number().min(0, 'Budget limit must be non-negative'),
    // TEMPORARY (BL-O59): the .min(0) constraint is relaxed until Step 4 settles
    // who owns budget.spent and whether a refund may drive it negative.
    //
    // It has to go now rather than then. A refund larger than the category's
    // spending produces a negative `spent`, which this rejected — and with
    // saveData silently swallowing that rejection (BL-O21) the budget merely
    // failed to save. Now that failures are reported and callers act on them,
    // keeping it would turn a confusing toast into a hard dead end: a budget
    // that cannot be edited, with no route out from the UI.
    spent: z.number(),
    period: z.enum(['monthly', 'weekly', 'yearly']).optional(),
    month: z.string().regex(/^\d{4}-\d{2}$/, 'Month must be YYYY-MM').optional(),
    type: z.enum(['need', 'want', 'savings', 'debt']).optional(),
    color: z.string().optional(),
    dueDate: z.number().min(1).max(31).optional() // Day of month for calendar reminder
});

// Goal Schema
// BL-030: this schema previously required `targetDate` — a field NOTHING in
// the app ever writes (the Goal type uses optional `deadline`) — and omitted
// the fields the app actually uses. Result: every Goals-page creation and
// every contribution (full-object save) failed validation silently. Keep this
// in lockstep with the Goal interface in src/types/index.ts.
export const goalSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Goal name is required').max(100, 'Name too long'),
    targetAmount: z.number().positive('Target amount must be positive'),
    savedAmount: z.number().min(0, 'Saved amount cannot be negative'),
    deadline: transactionSchema.shape.date.nullable().optional(),
    type: z.enum(['short-term', 'long-term']).optional(),
    monthlyContribution: z.number().min(0).nullable().optional(),
    linkedFund: z.string().nullable().optional(),
    color: z.string().optional(),
    icon: z.string().optional(),
    frequency: z.enum(['weekly', 'bi-weekly', 'monthly']).optional(),
    category: z.string().optional(),
    priority: z.enum(['low', 'medium', 'high']).optional()
});

// Account Schema
export const accountSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Account name is required').max(50, 'Name too long'),
    type: z.enum(['checking', 'savings', 'credit_card', 'investment', 'loan', 'bnpl']),
    balance: z.number(),
    subtext: z.string().optional(),
    color: z.string().optional(),
    icon: z.string().optional(),
    apr: z.number().optional(),
    limit: z.number().optional(),
    minPayment: z.number().optional(),
    dueDate: z.number().min(1).max(31).optional(),
    frequency: z.enum(['monthly', 'bi-weekly', 'weekly']).optional(),
    startDate: z.string().optional(),
    installmentsTotal: z.number().optional(),
    installmentsPaid: z.number().optional()
});

// Subscription Schema
export const subscriptionSchema = z.object({
    scheduleHistory: z.array(z.object({
        effectiveUntil: transactionSchema.shape.date,
        renewalDate: transactionSchema.shape.date,
        frequency: z.enum(['Weekly', 'Monthly', 'Yearly']).optional(),
        cost: z.number().min(0),
        startDate: z.union([transactionSchema.shape.date, z.literal('')]).optional(),
        endDate: z.string().optional()
    })).optional(),
    skippedAutoPayDates: z.array(transactionSchema.shape.date).optional(),
    startDate: z.union([transactionSchema.shape.date, z.literal('')]).optional(),
    inactivePeriods: z.array(z.object({
        startDate: transactionSchema.shape.date,
        endDate: transactionSchema.shape.date.optional(),
        reason: z.enum(['paused', 'cancelled'])
    })).optional(),
    id: z.string(),
    name: z.string().min(1, 'Subscription name is required'),
    category: z.string(),
    cost: z.number().min(0, 'Cost must be positive'),
    logoColor: z.string().optional(),
    logoText: z.string().optional(),
    logoBg: z.string().optional(),
    usage: z.enum(['High', 'Medium', 'Low']),
    renewalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    renewalType: z.enum(['Automatic', 'Manual']).optional(),
    frequency: z.enum(['Weekly', 'Monthly', 'Yearly']).optional(),
    autoPayEnabled: z.boolean().optional(),
    lastAutoPaidDate: z.string().optional(),
    endDate: z.string().optional() // Stop recurring logic after this date
});

// BNPL Installment Schema
export const bnplInstallmentSchema = z.object({
    id: z.string(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
    amount: z.number().positive('Amount must be positive'),
    status: z.enum(['pending', 'paid', 'cancelled']),
    paidDate: z.string().optional(), // ISO Date - when the installment was actually paid
    transactionIds: z.array(z.string()).optional(),
    originalDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD').optional()
});

// BNPL Plan Schema
/** The installments array on its own — `payBNPLInstallment` rewrites just this. */
export const bnplInstallmentsSchema = z.array(bnplInstallmentSchema);

export const bnplPlanSchema = z.object({
    id: z.string(),
    merchant: z.string().min(1, 'Merchant name required'),
    totalAmount: z.number().positive('Total amount must be positive'),
    remainingBalance: z.number().min(0, 'Remaining balance cannot be negative'),
    installments: z.array(bnplInstallmentSchema),
    frequency: z.enum(['bi-weekly', 'weekly', 'monthly']),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
    status: z.enum(['active', 'completed', 'cancelled', 'refunded']).optional(),
    refundedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD').optional(),
    refundTransactionId: z.string().optional(),
    refundTransactionIds: z.array(z.string()).optional(),
    refundPendingInstallmentIds: z.array(z.string()).optional(),
    refundRemainingBalance: z.number().min(0).optional(),
    apr: z.number().min(0).max(100).optional(), // Annual Percentage Rate
    principalAmount: z.number().min(0).optional(), // Purchase price when apr > 0 (spec C6)
    userId: z.string().optional() // New field for Collection Group Queries
});

// BL-O80: the payoff plan DebtCalculator writes onto a debt. Without this in
// debtSchema, `patchData`'s `partialSchema.parse()` stripped it — Zod objects drop
// unknown keys rather than reject them — so `updateDoc` was called with `{}` and
// the write silently did nothing.
const projectedInstallmentSchema = z.object({
    id: z.string(),
    dueDate: z.string(),
    amount: z.number(),
    principal: z.number(),
    interest: z.number(),
    remainingBalance: z.number(),
    status: z.enum(['pending', 'paid']).optional()
});

// Debt Schema
export const debtFieldsSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Debt name is required'),
    balance: z.number(),
    rate: z.number().min(0).max(100, 'Interest rate must be between 0-100'),
    minPayment: z.number().min(0, 'Minimum payment cannot be negative'),
    dueDate: z.number().min(1).max(31).nullable().optional(),
    color: z.string().nullable().optional(),
    linkedAccountId: z.string().nullable().optional(),
    type: z.enum(['credit_card', 'loan', 'bnpl', 'mortgage', 'student_loan', 'other']).nullable().optional(),
    provider: z.string().nullable().optional(),
    frequency: z.enum(['monthly', 'bi-weekly', 'weekly']).nullable().optional(),
    startDate: transactionSchema.shape.date.nullable().optional(),
    installmentsTotal: z.number().nullable().optional(),
    installmentsPaid: z.number().nullable().optional(),
    // BNPL Hierarchy Fields
    creditLimit: z.number().nullable().optional(),
    bnplPlans: z.array(bnplPlanSchema).nullable().optional(),
    // Student Loan
    studentLoanDetails: z.object({
        disbursementDate: z.string(),
        status: z.enum(['in_school', 'grace', 'repayment']),
        graduationDate: z.string().optional(),
        originationFee: z.number().optional(),
        originalPrincipal: z.number().optional(),
        lastInterestDate: z.string().optional()
    }).optional(),
    sourceId: z.string().optional(),
    // BL-O80: `targetPayment` is a real user setting — "Adjust Target" on a debt
    // card writes it — and `projectedInstallments` is the plan the calculator
    // generates and `useCalendarEvents` reads back. Both were on the `Debt`
    // interface but absent here, so every save of them was silently discarded.
    // Proven in the browser: setting a target of 250 stored nothing at all.
    targetPayment: z.number().optional(),
    projectedInstallments: z.array(projectedInstallmentSchema).optional()
});

export const debtSchema = debtFieldsSchema.refine(debt => debt.balance >= 0 || debt.type === 'credit_card', {
    message: 'Only a credit card can have a credit balance', path: ['balance']
});

const invoiceSchema = z.object({
    id: z.string(),
    description: z.string().min(1, 'Description required'),
    amount: z.number().positive('Amount must be positive'),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
    status: z.enum(['pending', 'paid']),
    transactionId: z.string().optional(),
    paidDate: z.string().optional(),
    paidAmount: z.number().optional()
});

// The old payment trigger could replace a saved bill with a zero-dollar deposit.
export const legacyZeroInvoiceSchema = invoiceSchema.extend({ amount: z.literal(0) });

// Income Source Schema
export const incomeSourceSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Income source name is required'),
    type: z.enum(['salary', 'gig', 'windfall', 'reimbursement']).optional().default('salary'),
    expectedMonthly: z.number().positive('Expected amount must be positive'),
    receivedThisMonth: z.number().optional(),
    pendingInvoices: z.array(invoiceSchema).optional(),
    frequency: z.enum(['monthly', 'biweekly', 'weekly', 'variable', 'daily', 'one-time']), // Added daily to match types
    icon: z.string().optional(),
    color: z.string().optional(),
    lastReceived: z.string().optional()
});

// Sinking Fund Schema
export const sinkingFundSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Fund name is required'),
    targetAmount: z.number().positive('Target amount must be positive'),
    savedAmount: z.number().min(0, 'Saved amount cannot be negative'),
    targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    monthlyContribution: z.number().optional(),
    // BL-O80: both are on the SinkingFund interface and were stripped here.
    color: z.string().optional(),
    icon: z.string().optional()
});

// Type exports for TypeScript
export type Transaction = z.infer<typeof transactionSchema>;
export type Budget = z.infer<typeof budgetSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Subscription = z.infer<typeof subscriptionSchema>;
export type Debt = z.infer<typeof debtSchema>;
export type IncomeSource = z.infer<typeof incomeSourceSchema>;
export type SinkingFund = z.infer<typeof sinkingFundSchema>;
export type LoanAllocation = z.infer<typeof loanAllocationSchema>;

export const snapshotSchema = z.object({
    id: z.string(),
    name: z.string().min(1, 'Snapshot name is required'),
    createdAt: z.string(),
    description: z.string().optional(),
    data: z.object({
        transactions: z.array(transactionSchema),
        budgets: z.array(budgetSchema),
        goals: z.array(goalSchema),
        accounts: z.array(accountSchema),
        subscriptions: z.array(subscriptionSchema),
        debts: z.array(debtSchema),
        incomeSources: z.array(incomeSourceSchema),
        sinkingFunds: z.array(sinkingFundSchema),
        loanAllocations: z.array(loanAllocationSchema),
        budgetStrategy: z.string().optional(),
        budgetActive: z.boolean().optional(),
        debtStrategy: z.enum(['snowball', 'avalanche', 'hybrid']).optional()
    })
});

export type Snapshot = z.infer<typeof snapshotSchema>;
