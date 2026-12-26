import { httpsCallable } from 'firebase/functions';
import { functions } from '../../config/firebase';
import { AI_ENABLED, AI_DISABLED_MESSAGE } from '../../config/features';
import { Transaction, Subscription, Goal, Debt, Account, SinkingFund, Budget, IncomeSource } from '../../types';
import { spendingTotals, type SpendingDebt } from '../../utils/spendingTotals';
import { isLegacyMonthCarry } from '../../utils/budgetLogic';
import { normaliseCategory } from '../../../functions/src/budgetMatching';

export interface Insight {
    type: 'warning' | 'opportunity' | 'kudos';
    title: string;
    message: string;
    score: number;
}

interface AIResponse {
    insights: Insight[];
}

export const fetchFinancialInsights = async (
    transactions: Transaction[],
    subscriptions: Subscription[],
    goals: Goal[]
): Promise<Insight[]> => {
    if (!AI_ENABLED) throw new Error(AI_DISABLED_MESSAGE);
    try {
        const generate = httpsCallable(functions, 'generateFinancialInsightsCall');
        const result = await generate({
            transactions: transactions.slice(0, 50), // Send recent 50 to save tokens/bandwidth
            subscriptions,
            goals
        });

        const data = result.data as AIResponse;
        return data.insights;
    } catch (error) {
        if (import.meta.env.DEV) console.error("Failed to fetch insights:", error);
        throw error;
    }
};

// =====================================================
// AI Hub Chat Service
// =====================================================
export type ContextType = 'general' | 'transactions' | 'goals' | 'budget' | 'full_audit';

interface ChatResponse {
    reply: string;
}

/** The slice of finance state the chat is allowed to draw on. */
export interface ChatFinanceData {
    transactions: Transaction[];
    budgets: Budget[];
    goals: Goal[];
    subscriptions: Subscription[];
    debts: Debt[];
    /** Live debts plus deleted cards, for the spending sums only. */
    spendingDebts: readonly SpendingDebt[];
    accounts: Account[];
    sinkingFunds: SinkingFund[];
}

/** Matches fetchFinancialInsights — keeps the prompt inside sane token limits. */
const RECENT_TRANSACTION_LIMIT = 50;

/** Most recent first, capped. Transactions arrive unsorted from the listener. */
const recentTransactions = (transactions: Transaction[], debts: readonly SpendingDebt[]) =>
    [...transactions]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, RECENT_TRANSACTION_LIMIT)
        .map(row => {
            const totals = spendingTotals([row], debts);
            return { ...row, spendingAmount: totals.spending, debtPaymentPrincipal: totals.debtPayments };
        });

const totals = (data: ChatFinanceData) => ({
    transactionCount: data.transactions.length,
    totalDebt: data.debts.reduce((sum, d) => sum + Math.abs(d.balance), 0),
    monthlySubscriptionCost: data.subscriptions.reduce((sum, sub) => sum + sub.cost, 0),
    goalCount: data.goals.length,
    accountCount: data.accounts.length
});

/**
 * Builds what the assistant actually gets to see.
 *
 * BL-O46: the client used to send `contextType` — a LABEL like 'full_audit' —
 * in the field the server reads as `contextData`. So `contextData` was always
 * undefined and the prompt's financial-data section rendered the literal string
 * `{}`. The assistant answered every question with no knowledge of the user's
 * finances at all.
 *
 * The server is fine as written and follows the same shape as
 * generateFinancialInsightsCall: the client sends the data, the server slices
 * it into the prompt. This is the missing client half.
 *
 * Pure on purpose — it takes the finance state rather than reading a hook, so
 * the payload for each context can be unit-tested.
 */
export const buildChatContext = (
    contextType: ContextType,
    data: ChatFinanceData
): Record<string, unknown> => {
    const spendingContext = {
        spendingSummary: spendingTotals(data.transactions, data.spendingDebts),
        spendingSummaryScope: 'All recorded transactions, not only the recent rows. Spending includes purchases and card interest; debtPayments is credit card principal only. Use spendingAmount on each recent row for spending, not its recorded amount.',
    };
    switch (contextType) {
        case 'transactions':
            return {
                ...spendingContext,
                recentTransactions: recentTransactions(data.transactions, data.spendingDebts),
                budgets: data.budgets
            };
        case 'goals':
            return { goals: data.goals, sinkingFunds: data.sinkingFunds };
        case 'budget':
            return {
                ...spendingContext,
                budgets: data.budgets,
                recentTransactions: recentTransactions(data.transactions, data.spendingDebts)
            };
        case 'full_audit':
            return {
                ...spendingContext,
                summary: totals(data),
                recentTransactions: recentTransactions(data.transactions, data.spendingDebts),
                budgets: data.budgets,
                goals: data.goals,
                sinkingFunds: data.sinkingFunds,
                subscriptions: data.subscriptions,
                debts: data.debts
            };
        case 'general':
        default:
            // Deliberately just the headline numbers — "general" is for questions
            // that need orientation, not a full dump of every row.
            return { summary: totals(data), ...spendingContext };
    }
};

export const sendChatMessage = async (
    message: string,
    contextType: ContextType = 'full_audit',
    contextData: Record<string, unknown> = {}
): Promise<string> => {
    if (!AI_ENABLED) throw new Error(AI_DISABLED_MESSAGE);
    try {
        const chat = httpsCallable(functions, 'chatWithFinancialAI');
        // `contextData` is the field the server reads. `contextType` is sent too
        // so the server can narrow further later; today it only selects here.
        const result = await chat({ message, contextType, contextData });
        const data = result.data as ChatResponse;
        return data.reply;
    } catch (error: any) {
        if (import.meta.env.DEV) console.error("AI Chat Error:", error);
        // Re-throw with user-friendly message
        if (error.code === 'functions/resource-exhausted') {
            throw new Error('Rate limit reached. Please wait a bit before asking again.');
        }
        throw new Error('Failed to get a response. Please try again.');
    }
};

// =====================================================
// AI Budget Analyst
// =====================================================
export interface BudgetInsight {
    categoryId: string; // matches Budget.category
    status: 'on_track' | 'over_budget' | 'under_budget';
    suggestedLimit: number;
    variance: number; // diff from current limit
    reason: string;
}

/** Recommends limits using the caller's closing-month transactions. */
export const analyzeBudgetHealth = async (
    budgets: Budget[],
    transactions: Transaction[],
    _monthsLookback: number = 3,
    incomeSources: IncomeSource[] = [],
): Promise<BudgetInsight[]> => {
    const reimbursementIds = new Set(incomeSources.filter(source => source.type === 'reimbursement').map(source => source.id));
    const spendingByCategory = new Map<string, number>();
    for (const row of transactions) {
        if (isLegacyMonthCarry(row)) continue;
        const isRefund = row.type === 'income' && (
            Boolean(row.sourceDebtId) || row.isPlanRefund === true ||
            (row.sourceId != null && reimbursementIds.has(row.sourceId))
        );
        if (row.type !== 'expense' && !isRefund) continue;
        const category = normaliseCategory(row.category);
        const amountCents = Math.round(row.amount * 100);
        spendingByCategory.set(category, (spendingByCategory.get(category) ?? 0) + (isRefund ? -amountCents : amountCents));
    }

    return budgets.map((budget): BudgetInsight => {
        const netCents = spendingByCategory.get(normaliseCategory(budget.category)) ?? 0;
        const limitCents = Math.round(budget.limit * 100);
        const variance = (netCents - limitCents) / 100;
        const roundedLimit = Math.max(0, Math.ceil(netCents / 1000) * 1000) / 100;
        const categoryId = budget.category;

        if (100 * netCents > 110 * limitCents) {
            const limitNote = limitCents === 0 ? 'limit is $0.00' : `${Math.round(100 * netCents / limitCents)}% of limit`;
            return {
                categoryId, variance, status: 'over_budget', suggestedLimit: roundedLimit,
                reason: `You spent ${netCents / 100} this month (${limitNote}).`,
            };
        }
        if (budget.type === 'want' && 100 * netCents < 80 * limitCents) {
            return {
                categoryId, variance, status: 'under_budget', suggestedLimit: roundedLimit,
                reason: 'You consistently spend less than budgeted. Free up cash?',
            };
        }
        return { categoryId, variance, status: 'on_track', suggestedLimit: limitCents / 100, reason: 'On track.' };
    });
};

// --- AI CATEGORIZATION (Phase 3) ---

// Helper to get category visuals (could be shared, but keeping here for AI service autonomy)
const getCategoryVisuals = (category: string) => {
    const map: Record<string, { color: string, icon: string }> = {
        'Dining Out': { color: 'text-orange-500 bg-orange-500/10', icon: 'restaurant' },
        'Groceries': { color: 'text-emerald-500 bg-emerald-500/10', icon: 'shopping_cart' },
        'Transportation': { color: 'text-blue-500 bg-blue-500/10', icon: 'directions_car' },
        'Shopping': { color: 'text-pink-500 bg-pink-500/10', icon: 'shopping_bag' },
        'Entertainment': { color: 'text-purple-500 bg-purple-500/10', icon: 'movie' },
        'Health': { color: 'text-red-500 bg-red-500/10', icon: 'fitness_center' },
        'Insurance': { color: 'text-indigo-500 bg-indigo-500/10', icon: 'shield' },
        'Utilities': { color: 'text-yellow-500 bg-yellow-500/10', icon: 'bolt' },
        'Housing': { color: 'text-teal-500 bg-teal-500/10', icon: 'home' },
    };
    return map[category] || { color: 'text-slate-500 bg-slate-500/10', icon: 'category' };
};

// Helper to get budget type (Need/Want/Savings)
const getBudgetType = (category: string): 'need' | 'want' | 'savings' => {
    const needs = ['Groceries', 'Housing', 'Utilities', 'Insurance', 'Health', 'Transportation'];
    const savings = ['Savings', 'Investments', 'Emergency Fund'];

    if (needs.includes(category)) return 'need';
    if (savings.includes(category)) return 'savings';
    return 'want'; // Default to want for Dining, Shopping, Entertainment
};

export interface CategorySuggestion {
    transactionId: string;
    currentCategory: string; // 'Uncategorized' or 'Other' usually
    suggestedCategory: string;
    suggestedType: 'need' | 'want' | 'savings'; // NEW: Suggestions now include budget type
    confidence: number; // 0 to 1
    reason: string;
    visuals?: { color: string, icon: string }; // New field for "Visualizing"
}

/**
 * localHeuristicCategorization
 * Analyzes transactions and guesses category based on description keywords.
 * This effectively acts as a "Micro-AI" running locally.
 */
const localHeuristicCategorization = (transactions: Transaction[]): CategorySuggestion[] => {
    const suggestions: CategorySuggestion[] = [];

    // Simple keyword map (Expand this over time or replace with Cloud AI)
    const keywordMap: Record<string, string> = {
        'netflix': 'Entertainment',
        'spotify': 'Entertainment',
        'cinema': 'Entertainment',
        'theatre': 'Entertainment',
        'hulu': 'Entertainment',
        'disney': 'Entertainment',
        'uber': 'Transportation',
        'lyft': 'Transportation',
        'shell': 'Transportation',
        'chevron': 'Transportation',
        'exxon': 'Transportation',
        'texaco': 'Transportation',
        'bp ': 'Transportation', // space to avoid random matches
        'kroger': 'Groceries',
        'whole foods': 'Groceries',
        'trader joe': 'Groceries',
        'walmart': 'Groceries',
        'safeway': 'Groceries',
        'publix': 'Groceries',
        'aldi': 'Groceries',
        'heb': 'Groceries',
        'wegmans': 'Groceries',
        'target': 'Shopping',
        'amazon': 'Shopping',
        'ikea': 'Shopping',
        'best buy': 'Shopping',
        'home depot': 'Shopping',
        'lowes': 'Shopping',
        'starbucks': 'Dining Out',
        'raising cane': 'Dining Out',
        'cane\'s': 'Dining Out',
        'mcdonald': 'Dining Out',
        'chipotle': 'Dining Out',
        'burger': 'Dining Out',
        'pizza': 'Dining Out',
        'taco': 'Dining Out',
        'restaurant': 'Dining Out',
        'cafe': 'Dining Out',
        'coffee': 'Dining Out',
        'diner': 'Dining Out',
        'grill': 'Dining Out',
        'sushi': 'Dining Out',
        'steak': 'Dining Out',
        'gym': 'Health',
        'fitness': 'Health',
        'hospital': 'Health',
        'clinic': 'Health',
        'acupuncture': 'Health',
        'dental': 'Health',
        'vision': 'Health',
        'doctor': 'Health',
        'pharmacy': 'Health',
        'cvs': 'Health',
        'walgreens': 'Health',
        'state farm': 'Insurance',
        'geico': 'Insurance',
        'allstate': 'Insurance',
        'progressive': 'Insurance',
        'verizon': 'Utilities',
        'att': 'Utilities',
        't-mobile': 'Utilities',
        'comcast': 'Utilities',
        'xfinity': 'Utilities',
        'duke energy': 'Utilities',
        'water': 'Utilities',
        'electric': 'Utilities',
        'rent': 'Housing',
        'mortgage': 'Housing',
        'apartment': 'Housing',
        // User specifics
        'klarna': 'Debt', // Or Shopping
        'afterpay': 'Debt',
        'affirm': 'Debt',
        'sezzle': 'Debt',
        'paypal': 'Shopping',
        'venmo': 'Uncategorized', // Hard to guess
        'cash app': 'Uncategorized',
        'pdf': 'Subscriptions', // Generic for software
        'adobe': 'Subscriptions',
        'sub': 'Subscriptions', // Generic "Sub"
        'subscription': 'Subscriptions',
        'genshin': 'Entertainment',
        'steam': 'Entertainment',
        'playstation': 'Entertainment',
        'nintendo': 'Entertainment',
        'xbox': 'Entertainment',
        'facetune': 'Subscriptions',
        'apple.com': 'Shopping', // or Subscriptions
        'sample sale': 'Shopping'
    };

    // Smart Patterns (Regex-like logic) for "Every name" coverage
    const patterns = [
        { check: (d: string) => d.endsWith(' mart'), category: 'Groceries' },
        { check: (d: string) => d.includes(' market'), category: 'Groceries' },
        { check: (d: string) => d.includes(' burger'), category: 'Dining Out' },
        { check: (d: string) => d.includes(' pizza'), category: 'Dining Out' },
        { check: (d: string) => d.includes(' coffee'), category: 'Dining Out' },
        { check: (d: string) => d.includes(' cafe'), category: 'Dining Out' },
        { check: (d: string) => d.includes(' grill'), category: 'Dining Out' },
        { check: (d: string) => d.includes(' fitness'), category: 'Health' },
        { check: (d: string) => d.includes(' health'), category: 'Health' },
        { check: (d: string) => d.includes(' insurance'), category: 'Insurance' },
        { check: (d: string) => d.includes(' energy'), category: 'Utilities' },
    ];

    transactions.forEach(t => {
        const desc = t.description.toLowerCase();
        let bestMatch: string | null = null;
        let matchReason = '';

        // 1. Direct Keyword Match
        for (const [keyword, category] of Object.entries(keywordMap)) {
            if (desc.includes(keyword)) {
                bestMatch = category;
                matchReason = `Matched keyword "${keyword}"`;
                break;
            }
        }

        // 2. Fallback to Smart Patterns if no direct match
        if (!bestMatch) {
            for (const pattern of patterns) {
                if (pattern.check(desc)) {
                    bestMatch = pattern.category;
                    matchReason = `Matched pattern in "${t.description}"`;
                    break;
                }
            }
        }

        if (bestMatch) {
            suggestions.push({
                transactionId: t.id,
                currentCategory: t.category,
                suggestedCategory: bestMatch,
                suggestedType: getBudgetType(bestMatch), // Add Type
                confidence: 0.9,
                reason: matchReason,
                visuals: getCategoryVisuals(bestMatch)
            });
        }
    });

    return suggestions;
};

/**
 * suggestCategories
 * Main entry point. Uses Cloud AI (Gemini) with local fallback.
 */
export const suggestCategories = async (transactions: Transaction[]): Promise<CategorySuggestion[]> => {
    // 1. Try Cloud AI first (Smartest)
    // Deliberately NOT a throw: this function already degrades to local
    // heuristics, so with AI off we skip straight to them and categorization
    // keeps working. Throwing here would break statement import for no reason.
    if (!AI_ENABLED) return localHeuristicCategorization(transactions);
    try {
        const categorize = httpsCallable(functions, 'categorizeTransactions');
        const simplifiedTx = transactions.map(t => ({
            id: t.id,
            description: t.description,
            amount: t.amount,
            date: t.date
        }));

        const result = await categorize({ transactions: simplifiedTx });
        const analysis = result.data as Record<string, { category: string, type: 'need' | 'want' | 'savings', confidence: number, reason: string }>;

        const suggestions: CategorySuggestion[] = [];

        Object.entries(analysis).forEach(([txId, data]) => {
            const originalTx = transactions.find(t => t.id === txId);
            if (originalTx) {
                suggestions.push({
                    transactionId: txId,
                    currentCategory: originalTx.category,
                    suggestedCategory: data.category,
                    suggestedType: data.type,
                    confidence: data.confidence,
                    reason: data.reason,
                    visuals: getCategoryVisuals(data.category)
                });
            }
        });

        if (suggestions.length > 0) return suggestions;

    } catch (error) {
        if (import.meta.env.DEV) console.warn("Cloud AI Categorization failed, falling back to local:", error);
    }

    // 2. Fallback to Local Heuristics (Offline or Error)
    return localHeuristicCategorization(transactions);
};
