export type TransactionType = 'income' | 'expense' | 'transfer';

export interface Transaction {
    id: string;
    date: string; // ISO string
    description: string;
    amount: number;
    category: string;
    type: TransactionType;
    isRecurring?: boolean;
    linkedDebtId?: string;
    linkedPlanId?: string;        // BNPL: which plan was this payment for
    linkedInstallmentId?: string; // BNPL: which installment was paid
    isPlanRefund?: boolean;
    linkedSubscriptionId?: string;
    linkedSubscriptionDate?: string; // Explicit link: "Paid the Jan 16th bill"
    _isRestore?: boolean;         // Internal flag for Snapshot restoration to bypass cascade triggers
    sourceId?: string;            // Link to IncomeSource (for Reimbursements categorized elsewhere)
    linkedInvoiceId?: string;
    principalAmount?: number;
    sourceAccountId?: string;
    /**
     * Charged TO a liability rather than paid FROM an asset (spec B8, Part 6).
     * Raises that debt's balance for an expense and lowers it for an income —
     * an income here is a refund credited back to the card.
     *
     * The mirror image of `linkedDebtId`, which is a payment *toward* a debt and
     * lowers it. A transaction carries one or the other, never both.
     */
    sourceDebtId?: string;
    // BL-O80: already permitted by transactionSchema, so they can already be
    // stored — the interface simply did not say so. Set during statement import.
    confidence?: number;
    isDuplicate?: boolean;
    isSelected?: boolean;     // Account used to pay (e.g. Credit Card, Checking)
}

export interface SubscriptionInactivePeriod {
    startDate: string;
    endDate?: string;
    reason: 'paused' | 'cancelled';
}

export interface Subscription {
    /** Previous billing settings, each ending exclusively on effectiveUntil. */
    scheduleHistory?: (Pick<Subscription, 'renewalDate' | 'frequency' | 'cost' | 'startDate' | 'endDate'> & { effectiveUntil: string })[];
    skippedAutoPayDates?: string[];
    startDate?: string;
    inactivePeriods?: SubscriptionInactivePeriod[];
    id: string;
    name: string;
    category: string;
    cost: number;
    logoColor: string;
    logoText: string;
    logoBg: string;
    usage: 'High' | 'Medium' | 'Low';
    renewalDate: string;
    renewalType: 'Automatic' | 'Manual';
    frequency?: 'Weekly' | 'Monthly' | 'Yearly';
    autoPayEnabled?: boolean;
    lastAutoPaidDate?: string; // Informational last confirmation; never an unpaid-bill cutoff.
    /**
     * Stop recurring auto-log after this date.
     *
     * This already existed in `subscriptionSchema` (finance.schemas.ts) and was read and
     * written throughout Subscriptions.tsx and FinanceContext's checkRecurring —
     * it was missing only here. Nothing was lost at runtime because Zod accepted
     * it, but the omission was invisible while React was untyped. See BL-O80 for
     * the wider problem: this interface and `z.infer<typeof subscriptionSchema>`
     * are two independent definitions of one shape.
     */
    endDate?: string;
}

// Projected Installment for standard debt payoff plans
export interface ProjectedInstallment {
    id: string;
    dueDate: string;           // ISO Date
    amount: number;            // Payment amount
    principal: number;         // Principal portion
    interest: number;          // Interest portion
    remainingBalance: number;  // Balance after this payment
    status?: 'pending' | 'paid'; // Status of the installment
}

export interface BNPLInstallment {
    id: string;
    dueDate: string; // ISO Date
    amount: number; // EXPLICIT amount to handle variable payments
    // 'cancelled' is what a refund leaves behind: no longer owed, but kept on
    // the schedule so the history still reads truthfully (spec C4).
    status: 'pending' | 'paid' | 'cancelled';
    // Set the first time an installment's date is moved (spec C5). Its presence
    // IS the "rescheduled" state — storing that as a `status` would have taken
    // the installment out of `pending`, and `aggregateBnplPlans` counts only
    // pending rows, so a moved installment would have stopped being owed.
    originalDueDate?: string; // ISO Date
    paidDate?: string; // ISO Date - when the installment was actually paid
    transactionIds?: string[];
}

export interface BNPLPlan {
    id: string;
    merchant: string; // e.g. "Amazon", "Nike"
    totalAmount: number;
    remainingBalance: number;
    installments: BNPLInstallment[];
    frequency: 'bi-weekly' | 'weekly' | 'monthly';
    startDate: string; // ISO Date of first installment
    status: 'active' | 'completed' | 'cancelled' | 'refunded';
    // Set alongside status 'refunded' (spec C4). Kept so the card can say WHEN
    // the return happened rather than just that it did.
    refundedDate?: string; // ISO Date
    refundTransactionId?: string;
    // B6 (BL-O145): one money row per account or card the refund goes back to.
    // Undo deletes all of them. An older refund has only refundTransactionId.
    refundTransactionIds?: string[];
    refundPendingInstallmentIds?: string[];
    refundRemainingBalance?: number;
    apr?: number; // Annual Percentage Rate (optional, default 0)
    // The purchase price, when it differs from `totalAmount` (spec C6). On an
    // interest-bearing plan `totalAmount` is the total of the PAYMENTS, so this
    // is the only record of what the item actually cost. Absent on 0% plans,
    // where the two are the same number.
    principalAmount?: number;
    userId?: string; // For Collection Group Queries
    debtId?: string; // For linking back to parent debt (provider)
}

export interface Debt {
    id: string;
    name: string;
    balance: number;
    rate: number;
    minPayment: number;
    color?: string;
    linkedAccountId?: string;
    type?: 'credit_card' | 'loan' | 'bnpl' | 'mortgage' | 'student_loan' | 'other';
    provider?: string; // e.g. "Klarna", "Chase"
    dueDate?: number; // Day of month (1-31)

    // Legacy BNPL Fields (Keep for backward compatibility)
    frequency?: 'monthly' | 'bi-weekly' | 'weekly';
    startDate?: string;
    installmentsTotal?: number;
    installmentsPaid?: number;

    // Credit & Payoff Plan
    creditLimit?: number;                          // Credit limit (for credit cards & BNPL)
    targetPayment?: number;                        // User-set monthly payment goal
    projectedInstallments?: ProjectedInstallment[]; // Generated payoff plan
    sourceId?: string;                             // BL-O80: permitted by debtSchema

    // BNPL Hierarchy
    bnplPlans?: BNPLPlan[]; // Child plans (for BNPL providers only)

    // Student Loan Specifics
    studentLoanDetails?: {
        disbursementDate: string; // ISO Date
        status: 'in_school' | 'grace' | 'repayment';
        graduationDate?: string; // ISO Date
        originationFee?: number;
        originalPrincipal?: number; // The amount received
        lastInterestDate?: string; // ISO Date of last interest accrual check
    };
}

export interface LoanAllocation {
    id: string;
    debtId: string; // Link to the Student Loan
    startMonth: string; // YYYY-MM
    endMonth: string; // YYYY-MM
    totalAmount: number;
    monthlyAmount: number;
    lastMonthAmount?: number; // New schedules: rounded final row, with any remaining cents.
    description: string;
}

export interface Budget {
    // BL-O80: permitted by budgetSchema; unused by the app today, but declaring
    // it keeps the two definitions in step so real drift stands out.
    period?: 'monthly' | 'weekly' | 'yearly';
    id?: string; // Optional for backward compatibility, but recommended
    category: string;
    limit: number;
    spent: number;
    color?: string;
    type?: 'need' | 'want' | 'savings' | 'debt';
    month?: string; // YYYY-MM format. If undefined, applies to all months (legacy/global)
    dueDate?: number; // Day of month (1-31) for calendar reminder (optional)
}

export interface Goal {
    id: string;
    name: string;
    targetAmount: number;
    savedAmount: number;
    deadline?: string | null;
    type: 'short-term' | 'long-term';
    monthlyContribution?: number;
    linkedFund?: string;
    color?: string;
    icon?: string;
    frequency?: 'weekly' | 'bi-weekly' | 'monthly';
    // BL-O80: permitted by goalSchema; unused today, declared for parity.
    category?: string;
    priority?: 'low' | 'medium' | 'high';
}


export interface Account {
    id: string;
    name: string;
    type: 'checking' | 'savings' | 'credit_card' | 'investment' | 'loan' | 'bnpl';
    balance: number;
    subtext?: string;
    color?: string;
    icon?: string;
    apr?: number;
    limit?: number;
    minPayment?: number; // For liability accounts
    dueDate?: number; // Day of month (1-31) for liability accounts
    // BNPL Specifics
    frequency?: 'monthly' | 'bi-weekly' | 'weekly';
    startDate?: string;
    installmentsTotal?: number;
    installmentsPaid?: number;
}

export interface Invoice {
    transactionId?: string;
    paidDate?: string;
    paidAmount?: number;
    id: string;
    description: string;
    amount: number;
    dueDate: string;
    status: 'pending' | 'paid';
}

export interface IncomeSource {
    id: string;
    name: string;                    // e.g., "Salary", "Interpretation Gigs"
    type: 'salary' | 'gig' | 'windfall' | 'reimbursement';          // New field to distinguish source type
    expectedMonthly: number;         // Expected amount this month
    receivedThisMonth: number;       // Actual received so far
    pendingInvoices?: Invoice[];     // Array to store expected payments (Gig only)
    frequency: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'variable' | 'one-time';
    icon?: string;                   // Material icon name
    color?: string;                  // Tailwind color class
    lastReceived?: string;           // ISO date string
}

export interface SinkingFund {
    id: string;
    name: string;
    targetAmount: number;
    savedAmount: number;
    targetDate: string;              // ISO date string
    monthlyContribution: number;
    icon?: string;                   // Material icon name
    color?: string;                  // Tailwind color class
}

export interface FinanceState {
    transactions: Transaction[];
    budgets: Budget[];
    goals: Goal[];
    accounts: Account[];
    subscriptions: Subscription[];
    debts: Debt[];
    incomeSources: IncomeSource[];
    sinkingFunds: SinkingFund[];
    loanAllocations: LoanAllocation[];
    budgetStrategy?: string; // e.g. '50-30-20', 'zero-based' -> Now stored in Settings, but keeping here for legacy/export
    budgetActive?: boolean;
    debtStrategy?: 'snowball' | 'avalanche' | 'hybrid';
    monthlyClosures: MonthlyClosure[];
}

export interface MonthlyClosure {
    id: string; // "YYYY-MM"
    isClosed: boolean; // Computed/Legacy: true if status === 'finalized'
    status?: 'open' | 'draft' | 'finalized'; // New Status
    dateClosed: string; // ISO Date of actual closing
    totalIncome?: number;
    /** Money the month before had passed on when this result was worked out. */
    carryIn?: number;
    totalSpend: number;
    totalLimit: number; // The "Stipend" / Total Budget Limit
    surplus: number; // Positive = Surplus, Negative = Deficit
    surplusBasis?: 'cashflow';
    adjustedSurplus?: number; // User override for actual cash on hand
    /** A draft may have none yet. Closing always needs one. */
    selectedAction?: 'rollover' | 'debt' | 'deduct' | 'savings' | 'sinking_fund';
    targetGoalId?: string;
    /** Last applied earmark survives reopening; a subsequent close applies only its delta. */
    appliedGoal?: { id: string; amount: number } | null;
    carryAmount?: number;
    effectsVersion?: number;
    legacyEffectsUntracked?: boolean;
    notes?: string;
}

export interface Snapshot {
    id: string;
    name: string;
    createdAt: string; // ISO Date
    description?: string;
    data: FinanceState;
}
