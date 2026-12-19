
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useFinance } from '../../context/FinanceContext';
import {
    calculatePayoffSummary,
    sortDebtsByStrategy,
    Strategy,
    type SimulationResult,
    formatPayoffTime
} from '../../utils/debtCalculations';
import PayoffComparisonChart, { ComparisonDataPoint } from './PayoffComparisonChart';
import { TrendingDown, ArrowUp, Calendar, DollarSign, Target } from 'lucide-react';
import { formatCurrency } from '../../utils';
import { parseLocalDate } from '../../utils/dateUtils';

/** The three inputs that define a payoff plan. See `UserSettings.payoffPlan`. */
export interface PayoffPlanInputs {
    strategy: Strategy;
    extraPayment: number;
    oneTimePayment: number;
}

interface DebtSimulatorProps {
    // Props passed from parent if needed, though we primarily use Context
    sharedStrategy?: Strategy;
    onStrategyChange?: (strategy: Strategy) => void;
    /**
     * BL-O116. A previously saved plan to start from. Optional on purpose — with
     * no plan saved the simulator keeps its own defaults, so it still works
     * standalone and an unsaved visit behaves exactly as it did before.
     */
    initialPlan?: PayoffPlanInputs;
    /** Reports the current inputs upward so the header's Save Plan can store them. */
    onPlanChange?: (plan: PayoffPlanInputs) => void;
}

const payoffDate = (date: Date) => date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

const unpaidReasons = {
    'above-plans': 'its balance is above its plans',
    'no-payment': 'no payment reaches it',
    'below-interest': 'its minimum is below its interest',
};

const describeUnfinished = ({ name, reason }: SimulationResult['unfinished'][number]) => {
    if (reason === 'unchanged-balance') return `${name}'s balance is unchanged after 600 months.`;
    if (reason === 'remaining-balance') return `${name} still has a balance after 600 months.`;
    return `${name} remains unpaid because ${unpaidReasons[reason]}.`;
};

const ForecastStatus = ({ label, result }: { label: string; result: SimulationResult }) => (
    <section aria-label={label} className="space-y-1">
        <p className="text-sm font-bold text-purple-950 dark:text-white">{label}</p>
        {result.debtFreeDate ? (
            <p className="text-xl font-black text-purple-950 dark:text-white">{payoffDate(result.debtFreeDate)}</p>
        ) : (
            <ul className="space-y-1 text-sm text-[var(--color-text-muted)]">
                {result.unfinished.map(debt => <li key={debt.id}>{describeUnfinished(debt)}</li>)}
            </ul>
        )}
    </section>
);

const DebtSimulator: React.FC<DebtSimulatorProps> = ({ sharedStrategy, onStrategyChange, initialPlan, onPlanChange }) => {
    const { debts, projectedSafeToSpend, allBNPLPlans } = useFinance();

    // State
    const [extraPayment, setExtraPayment] = useState<number>(initialPlan?.extraPayment ?? 0); // Default aligned with previous monthlyBoost
    const [oneTimePayment, setOneTimePayment] = useState<number>(initialPlan?.oneTimePayment ?? 0);
    const [localStrategy, setLocalStrategy] = useState<Strategy>(initialPlan?.strategy ?? 'avalanche');
    const strategy = sharedStrategy ?? localStrategy;
    const setStrategy = onStrategyChange ?? setLocalStrategy;

    // Settings load after the first render, so a saved plan arrives late. Adopt it
    // when it does — but only once, or every later keystroke would be undone by
    // the still-unchanged saved copy.
    const savedApplied = useRef(false);
    useEffect(() => {
        if (!initialPlan || savedApplied.current) return;
        savedApplied.current = true;
        setExtraPayment(initialPlan.extraPayment);
        setOneTimePayment(initialPlan.oneTimePayment);
        if (!sharedStrategy) setLocalStrategy(initialPlan.strategy);
    }, [initialPlan]);

    useEffect(() => {
        onPlanChange?.({ strategy, extraPayment, oneTimePayment });
    }, [strategy, extraPayment, oneTimePayment, onPlanChange]);

    // Calculations
    const { baseline, accelerated, comparisonData, payOrder, baselineTruncated, sameScope } = useMemo(() => {
        const baselineResult = calculatePayoffSummary(debts, 0, strategy, 0, allBNPLPlans);
        const acceleratedResult = calculatePayoffSummary(debts, extraPayment, strategy, oneTimePayment, allBNPLPlans, true);

        const baselineChartEnd = acceleratedResult.debtFreeDate ? acceleratedResult.payoffMonths : 120;
        const baselineSeries = baselineResult.timeSeries.slice(0, baselineChartEnd + 1);
        const acceleratedSeries = acceleratedResult.timeSeries;
        const chartDates = baselineSeries.length > acceleratedSeries.length ? baselineSeries : acceleratedSeries;
        const data: ComparisonDataPoint[] = chartDates.map(({ month, date }, index) => ({
            month,
            date,
            label: parseLocalDate(date).toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
            baselineBalance: baselineSeries[index]?.totalBalance,
            acceleratedBalance: acceleratedSeries[index]?.totalBalance,
        }));

        const included = new Set(acceleratedSeries[0]?.debtBreakdown.map(debt => debt.id));
        const baselineDebts = baselineResult.timeSeries[0]?.debtBreakdown ?? [];

        return {
            baseline: baselineResult,
            accelerated: acceleratedResult,
            comparisonData: data,
            payOrder: sortDebtsByStrategy(debts.filter(debt => included.has(debt.id)), strategy),
            baselineTruncated: baselineSeries.length < baselineResult.timeSeries.length,
            sameScope: included.size > 0 && included.size === baselineDebts.length
                && baselineDebts.every(debt => included.has(debt.id)),
        };
    }, [debts, extraPayment, oneTimePayment, strategy, allBNPLPlans]);

    // BL-O130. Compare interest and dates only for completed forecasts on the same debts.
    const canCompare = sameScope && baseline.debtFreeDate !== null && accelerated.debtFreeDate !== null;
    const monthsSaved = canCompare ? Math.max(0, baseline.payoffMonths - accelerated.payoffMonths) : 0;
    const interestSaved = canCompare ? Math.max(0, baseline.totalInterest - accelerated.totalInterest) : 0;
    const hasExclusions = accelerated.excluded.length > 0;
    const heading = hasExclusions ? 'Payoff Date for Debts in This Forecast' : 'Debt Free Date';
    const exclusionNotes = hasExclusions && (
        <ul className="space-y-1 text-sm text-[var(--color-text-muted)]">
            {accelerated.excluded.map(({ id, name }) => (
                <li key={id}>{name} is left out of this forecast because it is in school or in grace.</li>
            ))}
        </ul>
    );

    if (payOrder.length === 0) {
        if (hasExclusions) {
            return (
                <div className="flex flex-col gap-2 rounded-2xl bg-[var(--color-background-surface)] p-6 border border-purple-100 dark:border-white/10">
                    <h2 className="text-primary/60 dark:text-white/60 text-xs font-bold uppercase tracking-wider">{heading}</h2>
                    <p className="text-xl font-black text-purple-950 dark:text-white">No payoff date for these debts.</p>
                    {exclusionNotes}
                </div>
            );
        }
        const noDebts = debts.length === 0;
        return (
            <div className="flex flex-col items-center justify-center p-12 text-center h-full bg-white dark:bg-surface-dark rounded-3xl border border-gray-200 dark:border-white/10">
                <div className="bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400 p-6 rounded-full mb-6">
                    <Target size={48} />
                </div>
                <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                    {noDebts ? 'You are Debt Free!' : 'You have no balances to pay off.'}
                </h2>
                {noDebts && (
                    <p className="text-gray-500 dark:text-gray-400 max-w-md">
                        You have no debts to simulate. Enjoy your financial freedom or focus on your Savings Goals in the Dashboard.
                    </p>
                )}
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-6 h-full">

            <p className="text-xs text-[var(--color-text-muted)]">Simplified monthly-interest estimate. Card statement cycles, daily interest and fees are not modeled.</p>
            {/* Top Stats Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Card 1: Debt Free Date */}
                <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 border border-purple-100 dark:border-white/10 flex flex-col gap-2 relative overflow-hidden group shadow-sm transition-colors">
                    <div className="absolute right-0 top-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                        <Calendar size={60} className="text-primary" />
                    </div>
                    <p className="text-primary/60 dark:text-white/60 text-xs font-bold uppercase tracking-wider">
                        {heading}
                    </p>
                    {canCompare && accelerated.debtFreeDate && baseline.debtFreeDate ? (
                        <div className="flex flex-wrap items-baseline gap-3 relative z-10">
                            <p className="text-purple-950 dark:text-white text-3xl font-black">
                                {payoffDate(accelerated.debtFreeDate)}
                            </p>
                            <p className="text-purple-300 dark:text-white/30 line-through text-xs font-bold">
                                {payoffDate(baseline.debtFreeDate)}
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-3 relative z-10">
                            <ForecastStatus label="This plan" result={accelerated} />
                            <ForecastStatus label="Minimum payments only" result={baseline} />
                        </div>
                    )}
                    {exclusionNotes}
                    {monthsSaved > 0 && (
                        <div className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 text-xs font-bold bg-emerald-100 dark:bg-emerald-500/10 w-fit px-2 py-1 rounded-lg mt-1 border border-emerald-200 dark:border-emerald-500/20">
                            <TrendingDown size={14} />
                            {formatPayoffTime(monthsSaved)} sooner
                        </div>
                    )}
                </div>

                {/* Card 2: Interest Saved */}
                <div className="bg-[var(--color-background-surface)] rounded-2xl p-6 border border-purple-100 dark:border-white/10 flex flex-col gap-2 relative overflow-hidden group shadow-sm transition-colors">
                    <div className="absolute right-0 top-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                        <DollarSign size={60} className="text-emerald-500" />
                    </div>
                    <p className={`text-xs font-bold uppercase tracking-wider ${canCompare ? 'text-emerald-600/60 dark:text-emerald-400/60' : 'text-amber-600/80 dark:text-amber-400/80'}`}>
                        {canCompare ? 'Interest Saved' : 'Savings unavailable'}
                    </p>
                    {canCompare && (
                        <>
                            <div className="flex items-baseline gap-3 relative z-10">
                                <p className="text-purple-950 dark:text-white text-3xl font-black">
                                    {formatCurrency(interestSaved)}
                                </p>
                            </div>
                            <div className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 text-xs font-bold bg-emerald-100 dark:bg-emerald-500/10 w-fit px-2 py-1 rounded-lg mt-1 border border-emerald-200 dark:border-emerald-500/20">
                                <ArrowUp size={14} />
                                Keeps money in your pocket
                            </div>
                        </>
                    )}
                </div>
            </div>

            {/* Controls Section */}
            <div className="bg-[var(--color-background-surface)] rounded-3xl p-6 border border-purple-100 dark:border-white/10 shadow-sm transition-colors">
                <div className="flex flex-col gap-6">
                    <div className="flex justify-between items-center">
                        <h3 className="text-purple-950 dark:text-white font-bold flex items-center gap-2">
                            <span className="material-symbols-outlined text-purple-500">tune</span> Simulation Variables
                        </h3>
                        <span className="text-xs text-[var(--color-text-muted)]">Preview changes; use Save Plan to keep them.</span>
                    </div>

                    {/* 1. Monthly Boost */}
                    <div className="flex flex-col gap-4">
                        <div className="flex justify-between items-end">
                            <div className="flex flex-col">
                                <label className="text-purple-900/60 dark:text-white/60 text-xs font-bold uppercase tracking-wider mb-1">Monthly Boost</label>
                                <p className="text-[10px] text-purple-300 dark:text-white/30">Extra regular payment</p>
                            </div>
                            <span className="text-primary text-xl font-black bg-primary/5 dark:bg-primary/20 px-3 py-1 rounded-lg border border-primary/10 dark:border-primary/30">
                                {formatCurrency(extraPayment)}<span className="text-sm font-medium text-purple-400 dark:text-white/60">/mo</span>
                            </span>
                        </div>
                        <input
                            className="w-full h-2 bg-purple-100 dark:bg-white/10 rounded-lg appearance-none cursor-pointer accent-primary"
                            type="range"
                            min="0"
                            max="3000"
                            step="50"
                            value={extraPayment}
                            onChange={(e) => setExtraPayment(Number(e.target.value))}
                        />
                        <div className="flex justify-between text-[10px] font-bold text-[var(--color-text-muted)] uppercase">
                            <span>$0</span>
                            <span>$3,000</span>
                        </div>
                    </div>

                    {/* 2. One-Time Windfall (Snowflake) */}
                    <div className="flex flex-col gap-2 pt-4 border-t border-purple-50 dark:border-white/5">
                        <label className="text-purple-900/60 dark:text-white/60 text-xs font-bold uppercase tracking-wider flex items-center gap-2">
                            One-Time Windfall <span className="bg-blue-100 text-blue-600 text-[9px] px-1.5 py-0.5 rounded-full">Snowflake</span>
                        </label>
                        <div className="relative">
                            <input
                                className="w-full bg-purple-50 dark:bg-black/20 border border-purple-100 dark:border-white/10 text-purple-900 dark:text-white rounded-xl py-3 pl-4 pr-3 focus:outline-none focus:ring-2 focus:ring-primary font-bold text-sm transition-all placeholder:font-normal"
                                type="number"
                                value={oneTimePayment || ''}
                                onChange={(e) => setOneTimePayment(Number(e.target.value))}
                                placeholder="e.g. Tax Return, Bonus ($0)"
                            />
                        </div>
                    </div>

                    {/* 3. Strategy Toggle */}
                    <div className="flex flex-col gap-3 pt-4 border-t border-purple-50 dark:border-white/5">
                        <label className="text-purple-900/60 dark:text-white/60 text-xs font-bold uppercase tracking-wider">Payoff Strategy</label>
                        <div className="flex bg-purple-50 dark:bg-black/20 p-1 rounded-xl">
                            {(['avalanche', 'snowball', 'hybrid'] as Strategy[]).map((s) => (
                                <button
                                    key={s}
                                    onClick={() => setStrategy(s)}
                                    aria-pressed={strategy === s}
                                    className={`flex-1 py-2 rounded-lg text-[10px] sm:text-xs font-bold capitalize transition-all ${strategy === s
                                        ? 'bg-white dark:bg-primary text-primary dark:text-white shadow-sm'
                                        : 'text-purple-400 dark:text-gray-400 hover:text-purple-800 dark:hover:text-white'
                                        }`}
                                >
                                    {s}
                                </button>
                            ))}
                        </div>
                        <p className="text-[10px] text-purple-400 dark:text-white/40 italic text-center">
                            {strategy === 'avalanche' && "Highest Interest First (Math Optimal)"}
                            {strategy === 'snowball' && "Smallest Balance First (Psychological Wins)"}
                            {strategy === 'hybrid' && "Quick Wins then High Interest"}
                        </p>
                    </div>
                </div>
            </div>

            {/* Chart Section */}
            <div className="flex-1 bg-[var(--color-background-surface)] rounded-3xl p-6 border border-purple-100 dark:border-white/10 shadow-sm transition-colors min-h-[400px]">
                <h3 className="font-bold text-purple-950 dark:text-white text-lg mb-6">Burndown Projection</h3>
                {baselineTruncated && (
                    <p className="text-sm text-[var(--color-text-muted)]">
                        {accelerated.debtFreeDate
                            ? `The minimum-only line stops when this plan pays off (month ${accelerated.payoffMonths}).`
                            : 'The minimum-only line shows the first 120 months.'}
                    </p>
                )}
                <div className="h-full w-full">
                    <PayoffComparisonChart data={comparisonData} />
                </div>
            </div>

            {/* Attack Plan List */}
            <div className="bg-[var(--color-background-surface)] rounded-3xl p-6 border border-purple-100 dark:border-white/10 shadow-sm transition-colors">
                <h3 className="font-bold text-purple-950 dark:text-white text-lg mb-4 flex items-center gap-2">
                    <span className="material-symbols-outlined text-emerald-500">list_alt</span>
                    Attack Plan
                    <span className="text-xs font-medium text-purple-400 dark:text-white/40 ml-auto uppercase tracking-wider">
                        {strategy === 'avalanche' ? 'Highest Interest First' : strategy === 'snowball' ? 'Smallest Balance First' : 'Hybrid Strategy'}
                    </span>
                </h3>
                <div className="space-y-3">
                    {payOrder.map((debt, index) => (
                        <div key={debt.id} className="flex items-center justify-between p-3 rounded-xl bg-purple-50 dark:bg-white/5 border border-purple-100 dark:border-white/5 max-md:gap-2">
                            <div className="flex items-center gap-3 max-md:min-w-0">
                                <div className="size-6 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-bold max-md:shrink-0">
                                    {index + 1}
                                </div>
                                <div className="max-md:min-w-0">
                                    <div className="font-bold text-purple-950 dark:text-white text-sm max-md:[overflow-wrap:anywhere]">{debt.name}</div>
                                    <div className="text-[10px] text-purple-900/60 dark:text-[var(--color-text-muted)]">
                                        {debt.type === 'student_loan' ? formatCurrency(debt.balance) : `$${debt.balance.toLocaleString()}`} • {debt.rate}% APR
                                    </div>
                                </div>
                            </div>
                            {index === 0 && (
                                <span className="text-[10px] font-bold bg-emerald-100 text-emerald-600 px-2 py-1 rounded-lg uppercase tracking-wide max-md:shrink-0">
                                    Focus
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            </div>

        </div>
    );
};

export default DebtSimulator;

