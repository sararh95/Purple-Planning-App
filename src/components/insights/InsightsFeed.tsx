import React, { useState, useEffect } from 'react';
import { InsightCard } from './InsightCard';
import { fetchFinancialInsights, Insight } from '../../services/ai/cloudAIService';
import { useFinance } from '../../context/FinanceContext';
import { Sparkles, RefreshCw } from 'lucide-react';
import { AI_ENABLED, AI_DISABLED_MESSAGE } from '../../config/features';

export const InsightsFeed: React.FC = () => {
    const { transactions, subscriptions, goals } = useFinance();
    const [insights, setInsights] = useState<Insight[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hasFetched, setHasFetched] = useState(false);

    const handleAnalyze = async () => {
        setLoading(true);
        setError(null);
        try {
            const results = await fetchFinancialInsights(transactions, subscriptions, goals);
            setInsights(results);
            setHasFetched(true);
        } catch (err) {
            // Show the real reason. The old text was always "AI is taking a
            // break. Try again later!", which is a guess — and when the cause
            // is the kill switch it is a lie, because later will not help.
            setError(err instanceof Error && err.message
                ? err.message
                : 'AI is taking a break. Try again later!');
            if (import.meta.env.DEV) console.error(err);
        } finally {
            setLoading(false);
        }
    };

    // Optional: Auto-fetch on first load if we want
    // useEffect(() => { handleAnalyze(); }, []);

    if (!AI_ENABLED) {
        return (
            <div className="p-6 rounded-3xl bg-[var(--color-surface-main)] border border-[var(--color-surface-border)] flex items-center gap-4">
                <div className="p-3 bg-[var(--color-background-main)] rounded-full">
                    <Sparkles className="text-[var(--color-text-muted)]" />
                </div>
                <div>
                    <h3 className="font-bold text-lg text-[var(--color-text-main)]">AI Financial Analyst is paused</h3>
                    <p className="text-[var(--color-text-muted)] text-sm">{AI_DISABLED_MESSAGE}</p>
                </div>
            </div>
        );
    }

    if (!hasFetched && !loading) {
        return (
            <div className="p-6 rounded-3xl bg-gradient-to-r from-purple-900/40 to-blue-900/40 border border-white/10">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-purple-500/20 rounded-full">
                            <Sparkles className="text-purple-400" />
                        </div>
                        <div>
                            <h3 className="font-bold text-lg text-white">AI Financial Analyst</h3>
                            <p className="text-white/60 text-sm">Unlock hidden opportunities in your finances with Gemini AI.</p>
                        </div>
                    </div>
                    <button
                        onClick={handleAnalyze}
                        className="px-6 py-3 bg-white text-black font-bold rounded-xl hover:scale-105 transition-transform shadow-lg shadow-purple-500/20 flex items-center gap-2"
                    >
                        <Sparkles size={16} />
                        Analyze Now
                    </button>
                </div>
                {/* Failures used to be invisible here: on error `hasFetched`
                    stays false, so this branch re-renders and the error state,
                    which is only rendered further down, was never reachable. */}
                {error && (
                    <p className="mt-3 text-sm text-red-400">{error}</p>
                )}
            </div>
        );
    }

    return (
        <section className="space-y-4">
            <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-2">
                    <Sparkles className="text-purple-400" size={18} />
                    <h3 className="font-bold text-[var(--color-text-main)]">AI Insights</h3>
                </div>
                <button
                    onClick={handleAnalyze}
                    disabled={loading}
                    className="p-2 hover:bg-white/5 rounded-full transition-colors disabled:opacity-50"
                >
                    <RefreshCw size={16} className={`text-white/40 ${loading ? 'animate-spin' : ''}`} />
                </button>
            </div>

            {error && (
                <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-sm font-medium text-center">
                    {error}
                </div>
            )}

            {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {[1, 2, 3].map(i => (
                        <div key={i} className="h-48 rounded-2xl bg-white/5 animate-pulse" />
                    ))}
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {insights.map((insight, idx) => (
                        <InsightCard key={idx} insight={insight} />
                    ))}
                    {insights.length === 0 && hasFetched && (
                        <div className="col-span-3 p-8 text-center text-white/40 border border-white/5 rounded-2xl bg-white/5">
                            <p>Everything looks perfect! No warnings found.</p>
                        </div>
                    )}
                </div>
            )}
        </section>
    );
};
