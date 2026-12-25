import React, { useState, useMemo } from 'react';
import { Sparkles, TrendingUp, CheckCircle, Zap } from 'lucide-react';
import { AI_DISABLED_MESSAGE } from '../config/features';
import { useFinance } from '../context/FinanceContext';
import { getEnvelopeStatus } from '../utils/budgetLogic';
import { getCurrentMonthId } from '../utils/dateUtils';
import { formatCurrency } from '../utils';
import { spendingTotals } from '../utils/spendingTotals';
import AIChatFAB from '../components/ai/AIChatFAB';
import AIChatDrawer from '../components/ai/AIChatDrawer';

/**
 * BL-O94: this file used to export MOCK_INSIGHTS and TOOL_ANALYSIS — hardcoded
 * figures ("4 of 5 categories on track", "$2,340 remaining", "You haven't used
 * Spotify in 45 days", "67% toward your $5,000 emergency fund") rendered as
 * though they were the signed-in user's own finances. Proven against an account
 * with 0 budgets, 0 goals, $0 income and one $120 transaction: every one of
 * those numbers still displayed, with nothing marking them as samples.
 *
 * The three Tool Analysis figures need no AI at all — they are plain sums over
 * FinanceContext — so they are computed for real below. The narrative insights
 * DO need a model, and AI is switched off, so they are not faked: the section
 * says so instead. An amber "example data" banner stood here as a stopgap and
 * is deleted with the data it was warning about.
 */

const AIHub: React.FC = () => {
    const [isChatOpen, setIsChatOpen] = useState(false);
    const { budgets, debts, spendingDebts, transactions } = useFinance();

    const toolAnalysis = useMemo(() => {
        // Budget health — a category is "on track" unless it is overspent.
        const scoped = budgets.filter(b => !b.month || b.month === getCurrentMonthId());
        const onTrack = scoped.filter(b => getEnvelopeStatus(b.limit, b.spent ?? 0).status !== 'overspent').length;

        // Debt — the balances as they stand. No payoff projection is invented
        // here; DebtCard owns that, and guessing a second one is how screens
        // start disagreeing (BL-O54).
        const totalDebt = debts.reduce((sum, d) => sum + (d.balance || 0), 0);

        // Savings rate for the current month.
        const monthId = getCurrentMonthId();
        const thisMonth = transactions.filter(t => (t.date || '').slice(0, 7) === monthId);
        const income = thisMonth.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
        const spent = spendingTotals(thisMonth, spendingDebts).spending;
        const savedPct = income > 0 ? Math.round(((income - spent) / income) * 100) : null;

        return [
            {
                name: 'Budget Health',
                icon: TrendingUp,
                status: scoped.length === 0 || onTrack === scoped.length ? 'good' : 'warning',
                description: scoped.length === 0
                    ? 'No budgets set for this month yet'
                    : `${onTrack} of ${scoped.length} ${scoped.length === 1 ? 'category' : 'categories'} on track`
            },
            {
                name: 'Debt Progress',
                icon: Zap,
                status: totalDebt > 0 ? 'warning' : 'good',
                description: debts.length === 0
                    ? 'No debts tracked — nothing owed'
                    : `${formatCurrency(totalDebt)} remaining across ${debts.length} ${debts.length === 1 ? 'debt' : 'debts'}`
            },
            {
                name: 'Savings Rate',
                icon: CheckCircle,
                status: (savedPct ?? 0) >= 0 ? 'good' : 'warning',
                description: savedPct === null
                    ? 'No income logged this month yet'
                    : `${savedPct}% of income saved this month`
            }
        ];
    }, [budgets, debts, spendingDebts, transactions]);

    return (
        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between border-b border-[var(--color-surface-border)] px-6 py-5 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)] z-10 shrink-0">
                <div className="flex items-center gap-3">
                    <div className="size-10 rounded-xl bg-gradient-to-br from-purple-500 to-pink-500 flex items-center justify-center">
                        <Sparkles className="text-white" size={20} />
                    </div>
                    <div>
                        <h2 className="text-2xl font-bold text-[var(--color-text-main)]">AI Hub</h2>
                        <p className="text-sm text-[var(--color-text-muted)]">Your personal financial strategist</p>
                    </div>
                </div>
                <button
                    onClick={() => setIsChatOpen(true)}
                    className="mt-4 md:mt-0 px-4 py-2 bg-gradient-to-r from-purple-500 to-pink-500 text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity flex items-center gap-2"
                >
                    <Sparkles size={16} />
                    Ask AI
                </button>
            </header>

            <main className="flex-1 overflow-y-auto p-4 md:p-6 bg-[var(--color-background-light)] dark:bg-[var(--color-background-dark)]">
                <div className="max-w-4xl mx-auto space-y-6">

                    {/* Tool Analysis Section */}
                    <section>
                        <h3 className="text-sm font-bold text-[var(--color-text-muted)] uppercase tracking-wider mb-4">
                            Tool Analysis
                        </h3>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            {toolAnalysis.map((tool, idx) => (
                                <div
                                    key={idx}
                                    className="p-4 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] hover:border-primary/50 transition-colors"
                                >
                                    <div className="flex items-center gap-3 mb-2">
                                        <div className={`size-8 rounded-lg flex items-center justify-center ${tool.status === 'good'
                                                ? 'bg-emerald-500/10 text-emerald-500'
                                                : 'bg-amber-500/10 text-amber-500'
                                            }`}>
                                            <tool.icon size={16} />
                                        </div>
                                        <span className="text-sm font-bold text-[var(--color-text-main)]">{tool.name}</span>
                                    </div>
                                    <p className="text-xs text-[var(--color-text-muted)]">{tool.description}</p>
                                </div>
                            ))}
                        </div>
                    </section>

                    {/* Insights Feed Section */}
                    <section>
                        <h3 className="text-sm font-bold text-[var(--color-text-muted)] uppercase tracking-wider mb-4">
                            Recent Insights
                        </h3>
                        {/* BL-O94: three invented insights used to sit here, written as if
                            they were the user's own spending. Real ones need a model, and AI
                            is off, so this says so rather than inventing them again. */}
                        <div className="p-6 rounded-xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] text-center">
                            <Sparkles className="mx-auto text-[var(--color-text-muted)] mb-3" size={28} />
                            <h4 className="text-sm font-bold text-[var(--color-text-main)] mb-1">
                                No insights right now
                            </h4>
                            <p className="text-xs text-[var(--color-text-muted)] max-w-md mx-auto">
                                {AI_DISABLED_MESSAGE} The figures above are yours and stay accurate
                                either way — they are worked out from your own budgets, debts and
                                transactions, not from AI.
                            </p>
                        </div>
                    </section>

                    {/* Coming Soon Placeholder */}
                    <section className="p-6 rounded-xl bg-gradient-to-br from-purple-500/10 to-pink-500/10 border border-purple-500/20 text-center">
                        <Sparkles className="mx-auto text-purple-500 mb-3" size={32} />
                        <h3 className="text-base font-bold text-[var(--color-text-main)] mb-2">
                            More AI Features Coming Soon
                        </h3>
                        <p className="text-sm text-[var(--color-text-muted)] max-w-md mx-auto">
                            Weekly recaps, personalized recommendations, and one-click actions are on the way.
                        </p>
                    </section>
                </div>
            </main>

            {/* FAB Button */}
            <AIChatFAB
                onClick={() => setIsChatOpen(!isChatOpen)}
                isOpen={isChatOpen}
            />

            {/* Chat Drawer */}
            <AIChatDrawer
                isOpen={isChatOpen}
                onClose={() => setIsChatOpen(false)}
            />
        </>
    );
};

export default AIHub;
