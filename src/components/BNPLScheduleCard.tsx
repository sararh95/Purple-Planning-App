import React, { useMemo, useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import { buildBnplSchedule } from '../utils/bnplSchedule';
import { formatDateForDisplay, getTodayLocalDateString } from '../utils/dateUtils';
import { CalendarClock, AlertTriangle } from 'lucide-react';

/**
 * One BNPL schedule across every provider — spec `C8`.
 *
 * The app already held every plan the user owns (`allBNPLPlans`, the
 * collection-group subscription) and only ever drew it grouped by provider —
 * which is the arrangement the providers' own apps already give you, and the one
 * that answers no question a budget needs answered. This is the same data in the
 * order money actually leaves the account.
 *
 * Read-only on purpose. Paying happens on `/#/expenses`, where the plan and its
 * whole schedule are in view; a Pay button on a decontextualised row is how you
 * pay the wrong installment.
 */

const HORIZONS = [30, 60, 90] as const;

const BNPLScheduleCard: React.FC = () => {
    const { allBNPLPlans, debts } = useFinance();
    const [horizon, setHorizon] = useState<number>(30);

    // One "today" per render, so every row agrees on what is late.
    const todayStr = getTodayLocalDateString();

    const schedule = useMemo(
        () => buildBnplSchedule(allBNPLPlans, debts, todayStr, horizon),
        [allBNPLPlans, debts, todayStr, horizon]
    );

    // Nothing owed anywhere: say so once, rather than rendering an empty table.
    // A user with no BNPL at all should not see this card reserve space forever.
    if (schedule.items.length === 0 && allBNPLPlans.length === 0) return null;

    return (
        <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-pink-100 dark:border-pink-500/20 shadow-sm relative overflow-hidden">
            <div className="absolute right-0 top-0 p-24 bg-purple-500/5 blur-[60px] rounded-full pointer-events-none"></div>

            <div className="relative z-10">
                {/* ── Header: the total is the point of the view ─────────────── */}
                <div className="flex flex-wrap justify-between items-start gap-3 mb-4">
                    <div className="flex items-center gap-4">
                        <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-500/10 text-purple-500">
                            <CalendarClock size={24} />
                        </div>
                        <div>
                            <h3 className="font-bold text-lg text-purple-950 dark:text-white">
                                Coming Up — All Providers
                            </h3>
                            <div className="text-xs text-purple-900/60 dark:text-[var(--color-text-muted)] font-medium">
                                {schedule.items.length} installment{schedule.items.length === 1 ? '' : 's'}
                                {schedule.providerCount > 0 && (
                                    <> across {schedule.providerCount} provider{schedule.providerCount === 1 ? '' : 's'}</>
                                )}
                            </div>
                        </div>
                        <div className="ml-2 pl-4 border-l border-purple-100 dark:border-white/10">
                            <div className="text-2xl font-black text-purple-950 dark:text-white leading-none">
                                ${schedule.total.toFixed(2)}
                            </div>
                            <div className="text-[9px] font-bold text-purple-900/40 dark:text-[var(--color-text-muted)] uppercase tracking-wider mt-0.5">
                                Due in {horizon} days
                            </div>
                        </div>
                    </div>

                    {/* Horizon picker — 30 days is the spec's default; the longer
                        windows are for "can I afford next month" questions. */}
                    <div className="flex items-center gap-1 p-1 rounded-xl bg-purple-50 dark:bg-white/5">
                        {HORIZONS.map(days => (
                            <button
                                key={days}
                                onClick={() => setHorizon(days)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                                    horizon === days
                                        ? 'bg-purple-500 text-white shadow-sm'
                                        : 'text-purple-900/60 dark:text-[var(--color-text-muted)] hover:bg-white/60 dark:hover:bg-white/5'
                                }`}
                            >
                                {days}d
                            </button>
                        ))}
                    </div>
                </div>

                {/* ── Arrears, stated before the list ────────────────────────── */}
                {schedule.overdueCount > 0 && (
                    <div className="mb-3 p-3 rounded-xl bg-red-500/5 border border-red-500/20 flex items-center gap-2">
                        <AlertTriangle size={16} className="text-red-500 shrink-0" />
                        <div className="text-xs font-bold text-red-500">
                            {schedule.overdueCount} overdue · ${schedule.overdueTotal.toFixed(2)}
                            <span className="font-medium text-red-500/80"> — late fees accrue at the provider, not here.</span>
                        </div>
                    </div>
                )}

                {/* ── The list ───────────────────────────────────────────────── */}
                {schedule.items.length === 0 ? (
                    <div className="p-4 rounded-xl bg-purple-50 dark:bg-white/5 border border-dashed border-purple-200 dark:border-white/10 text-center text-xs font-bold text-purple-400 dark:text-purple-300/60">
                        Nothing due in the next {horizon} days.
                    </div>
                ) : (
                    <div className="space-y-1.5 max-h-80 overflow-y-auto">
                        {schedule.items.map(item => (
                            <div
                                key={item.key}
                                className={`flex items-center justify-between p-2.5 rounded-lg ${
                                    item.state === 'overdue'
                                        ? 'bg-red-500/5 border border-red-500/10'
                                        : 'hover:bg-purple-50 dark:hover:bg-white/5'
                                }`}
                            >
                                <div className="flex items-center gap-3 min-w-0">
                                    <div className={`size-2 rounded-full shrink-0 ${item.state === 'overdue' ? 'bg-red-500' : 'bg-pink-500'}`}></div>
                                    <div className="min-w-0">
                                        <div className="text-xs font-bold text-purple-950 dark:text-white truncate">
                                            {item.merchant}
                                            <span className="font-medium text-purple-900/50 dark:text-[var(--color-text-muted)]"> · {item.provider}</span>
                                        </div>
                                        <div className={`text-[10px] ${item.state === 'overdue' ? 'text-red-500 font-bold' : 'text-purple-900/60 dark:text-[var(--color-text-muted)]'}`}>
                                            {item.state === 'overdue' ? 'was due ' : ''}
                                            {formatDateForDisplay(item.dueDate, { weekday: 'short', month: 'short', day: 'numeric' })}
                                        </div>
                                    </div>
                                </div>
                                <span className={`text-xs font-bold shrink-0 ml-2 ${item.state === 'overdue' ? 'text-red-500' : 'text-purple-950 dark:text-white'}`}>
                                    ${item.amount.toFixed(2)}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};

export default BNPLScheduleCard;
