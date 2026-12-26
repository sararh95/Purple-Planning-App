import React, { useState, useMemo } from 'react';
import { parseLocalDate } from '../utils/dateUtils';
import { ResponsiveContainer, BarChart, Bar, XAxis, Tooltip, Cell } from 'recharts';
import { Zap, Info, Smartphone } from 'lucide-react';
import { useFinance } from '../context/FinanceContext';
import { useSettings } from '../hooks/useSettings';
import toast from 'react-hot-toast';

const MicroSavingsScreen: React.FC = () => {
    const { goals, transactions } = useFinance(); // Get real goals and transactions
    const { settings, updateSettings, loading } = useSettings();

    // State
    // State (Initialized from settings, adjusted locally until saved)
    const [isActive, setIsActive] = useState(false);
    const [maxDaily, setMaxDaily] = useState(5);
    const [bufferInput, setBufferInput] = useState<number | string>(100);
    const [selectedGoal, setSelectedGoal] = useState('');
    /** A goal that was deleted counts as not chosen. */
    const targetGoalId = goals.some(goal => goal.id === selectedGoal) ? selectedGoal : '';

    // Follow saved settings until the user edits the form (BL-O250).
    // Skipping while loading avoids copying defaults before saved settings arrive,
    // and stopping after an edit keeps user changes intact if a save rolls back.
    const hasUserEdited = React.useRef(false);
    React.useEffect(() => {
        if (loading || hasUserEdited.current) return;
        if (settings?.microSavings) {
            setIsActive(settings.microSavings.isActive);
            setMaxDaily(settings.microSavings.maxDaily);
            setBufferInput(settings.microSavings.buffer);
            setSelectedGoal(settings.microSavings.targetGoalId || '');
        }
    }, [settings, loading]);

    const handleSaveSettings = async () => {
        const buffer = typeof bufferInput === 'number' ? bufferInput : parseInt(bufferInput);
        if (!Number.isFinite(buffer)) {
            toast.error('Enter a valid minimum checking balance buffer.');
            return;
        }

        const saved = await updateSettings({
            microSavings: {
                isActive,
                maxDaily,
                buffer,
                targetGoalId
            }
        });
        if (!saved) return; // updateSettings toasted and rolled the state back
        toast.success('Micro-savings settings updated!');
    };

    // Derived Stats (Real Data)
    const microTransactions = useMemo(() =>
        transactions.filter(t => t.category === 'Micro-Savings' || t.description.includes('Smart Transfer'))
        , [transactions]);

    const savedThisMonth = useMemo(() => {
        const now = new Date();
        return microTransactions
            .filter(t => {
                const d = parseLocalDate(t.date);
                return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
            })
            .reduce((sum, t) => sum + t.amount, 0);
    }, [microTransactions]);

    const yearlyProjection = savedThisMonth * 12; // Simple projection based on current month

    const recentTransfers = useMemo(() =>
        microTransactions.slice(0, 5).map(t => ({
            id: t.id,
            label: t.description,
            date: parseLocalDate(t.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            amount: t.amount
        }))
        , [microTransactions]);

    // Cumulative contributions based on this month's recorded savings.
    const projectionData = useMemo(() => {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const currentMonthIdx = new Date().getMonth();

        return Array.from({ length: 12 }, (_, i) => {
            const idx = (currentMonthIdx + i) % 12;
            return {
                month: months[idx],
                amount: savedThisMonth * (i + 1)
            };
        });
    }, [savedThisMonth]);


    return (
        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between px-8 py-6 z-10 bg-purple-50 dark:bg-[var(--color-background-dark)] border-b border-[var(--color-surface-border)] shrink-0 transition-colors">
                <div>
                    <h1 className="text-3xl font-black text-purple-950 dark:text-white tracking-tight mb-1">Micro Savings</h1>
                    <p className="text-purple-900/60 dark:text-white/40 font-medium">Automatic micro-savings transfers are unavailable.</p>
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-8 lg:p-10">
                <fieldset disabled={loading} className="min-w-0 max-w-[1400px] mx-auto space-y-8">

                    {/* TOP ROW */}
                    <div className="flex flex-col gap-6">
                        {/* Status Card */}
                        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex items-center justify-between relative overflow-hidden transition-colors shadow-sm dark:shadow-none">
                            {/* Glow Effect */}
                            <div className={`absolute top-0 right-0 p-24 bg-purple-600/10 blur-[60px] rounded-full transition-opacity duration-500 ${isActive ? 'opacity-100' : 'opacity-0'}`}></div>

                            <div className="flex items-center gap-4 relative z-10">
                                <div className={`size-12 rounded-2xl flex items-center justify-center transition-colors ${isActive ? 'bg-purple-600 text-white' : 'bg-purple-100 dark:bg-white/5 text-purple-400 dark:text-white/40'}`}>
                                    <Zap size={24} className={isActive ? 'fill-current' : ''} />
                                </div>
                                <div>
                                    <h3 id="micro-savings-preference" className="font-bold text-lg text-purple-950 dark:text-white">Micro-savings preference</h3>
                                    <p className="text-xs font-bold text-purple-900/60 dark:text-white/40">
                                        {isActive ? 'Preference on.' : 'Preference off.'}
                                    </p>
                                </div>
                            </div>

                            {/* Toggle Switch */}
                            <button
                                type="button"
                                role="switch"
                                aria-labelledby="micro-savings-preference"
                                aria-checked={isActive}
                                onClick={() => {
                                    hasUserEdited.current = true;
                                    setIsActive(!isActive);
                                }}
                                className={`relative w-16 h-8 rounded-full transition-colors duration-300 z-10 ${isActive ? 'bg-purple-600' : 'bg-purple-200 dark:bg-white/10'}`}
                            >
                                <div className={`absolute top-1 left-1 size-6 bg-white rounded-full shadow-md transition-transform duration-300 ${isActive ? 'translate-x-8' : 'translate-x-0'}`}></div>
                            </button>
                        </div>

                        {/* Stats Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                                <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/40 dark:text-white/40 mb-2">Saved This Month</p>
                                <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight">${savedThisMonth.toFixed(2)}</div>
                            </div>
                            <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                                <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/40 dark:text-white/40 mb-2">Yearly Projection</p>
                                <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight">${yearlyProjection.toLocaleString()}</div>
                                <p className="text-[10px] font-bold text-purple-900/30 dark:text-white/30 mt-2">If you maintain this pace</p>
                            </div>
                        </div>
                    </div>

                    {/* MIDDLE ROW */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">

                        {/* Configuration */}
                        <div className="p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                            <div className="flex justify-between items-center mb-8">
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white">Configuration</h3>
                                <button className="text-xs font-bold text-purple-600 hover:text-purple-500 dark:text-purple-400 dark:hover:text-purple-300" onClick={() => {
                                    hasUserEdited.current = true;
                                    setMaxDaily(5);
                                    setBufferInput(100);
                                    setIsActive(false);
                                    toast('Settings reset to default', { icon: '↺' });
                                }}>Reset to Default</button>
                            </div>

                            {/* Slider */}
                            <div className="mb-8">
                                <div className="flex justify-between mb-4">
                                    <label className="text-xs font-bold text-purple-900/60 dark:text-white/60">Maximum Daily Transfer</label>
                                    <span className="text-sm font-bold text-purple-600 dark:text-purple-400">${maxDaily.toFixed(2)}</span>
                                </div>
                                <input
                                    type="range"
                                    min="1"
                                    max="50"
                                    step="1"
                                    value={maxDaily}
                                    onChange={(e) => {
                                        hasUserEdited.current = true;
                                        setMaxDaily(parseInt(e.target.value));
                                    }}
                                    className="w-full h-2 bg-purple-100 dark:bg-white/10 rounded-lg appearance-none cursor-pointer accent-purple-600"
                                />
                                <div className="flex justify-between mt-2 text-[10px] font-bold text-purple-900/20 dark:text-white/20">
                                    <span>$1.00</span>
                                    <span>$50.00</span>
                                </div>
                            </div>

                            {/* Buffer Input */}
                            <div className="mb-8">
                                <label htmlFor="minimum-checking-balance-buffer" className="flex items-center gap-2 text-xs font-bold text-purple-900/60 dark:text-white/60 mb-3">
                                    Minimum Checking Balance Buffer <Info size={12} />
                                </label>
                                <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-900/40 dark:text-white/40 font-bold">$</span>
                                    <input
                                        id="minimum-checking-balance-buffer"
                                        type="number"
                                        value={bufferInput}
                                        onChange={(e) => {
                                            hasUserEdited.current = true;
                                            setBufferInput(e.target.value);
                                        }}
                                        className="w-full h-12 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-8 pr-4 text-purple-900 dark:text-white font-bold text-sm focus:border-purple-600 outline-none transition-colors placeholder:text-purple-900/20"
                                    />
                                </div>
                            </div>

                            {/* Goal Selection */}
                            <div className="mb-8">
                                <label className="text-xs font-bold text-purple-900/60 dark:text-white/60 mb-3 block">Target Goal Fund</label>
                                <select
                                    value={targetGoalId}
                                    onChange={(e) => {
                                        hasUserEdited.current = true;
                                        setSelectedGoal(e.target.value);
                                    }}
                                    className="w-full h-12 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 text-purple-900 dark:text-white font-bold text-sm focus:border-purple-600 outline-none transition-colors appearance-none"
                                >
                                    <option value="">{goals.length > 0 ? 'Choose a goal' : 'No goals yet'}</option>
                                    {goals.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                                </select>
                            </div>

                            <button
                                onClick={handleSaveSettings}
                                className="w-full py-4 bg-purple-600 hover:bg-purple-500 text-white rounded-xl font-bold text-sm shadow-[0_0_20px_-5px_rgba(147,51,234,0.5)] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                Save Settings
                            </button>
                        </div>

                        {/* Recent Transfers */}
                        <div className="p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] h-full flex flex-col transition-colors shadow-sm dark:shadow-none">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white">Recent Micro-Transfers</h3>
                            </div>

                            <div className="space-y-4 flex-1">
                                {recentTransfers.length === 0 && (
                                    <div className="text-center text-purple-900/30 dark:text-white/30 text-xs py-8">No transfers yet.</div>
                                )}
                                {recentTransfers.map((t) => (
                                    <div key={t.id} className="flex items-center justify-between p-4 rounded-2xl bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] hover:border-purple-300 dark:hover:border-purple-500/20 transition-colors group">
                                        <div className="flex items-center gap-4">
                                            <div className="size-10 rounded-xl bg-purple-200 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                                                <Smartphone size={18} />
                                            </div>
                                            <div>
                                                <h4 className="font-bold text-purple-900 dark:text-white text-sm">{t.label}</h4>
                                                <p className="text-[10px] font-bold text-purple-900/40 dark:text-white/30">{t.date}</p>
                                            </div>
                                        </div>
                                        <div className="text-emerald-500 dark:text-emerald-400 font-bold text-sm">
                                            +${t.amount.toFixed(2)}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* BOTTOM ROW: CHART */}
                    {savedThisMonth !== 0 && (
                        <div className="p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                            <div className="flex justify-between items-end mb-8">
                                <div>
                                    <h3 className="font-bold text-lg text-purple-950 dark:text-white mb-1">Savings Growth Projection</h3>
                                    <p className="text-xs text-purple-900/60 dark:text-white/40 font-medium">This month's savings divided by 30 is ${(savedThisMonth / 30).toFixed(2)} per day.</p>
                                </div>
                                <div className="text-right">
                                    <div className="text-3xl font-black text-purple-600 dark:text-purple-400 tracking-tight">~${(yearlyProjection).toFixed(0)}</div>
                                    <p className="text-[10px] text-purple-900/40 dark:text-white/40 font-bold uppercase">Projected savings contributions over 12 months</p>
                                </div>
                            </div>

                            <div className="h-64 w-full">
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={projectionData}>
                                        <XAxis
                                            dataKey="month"
                                            axisLine={false}
                                            tickLine={false}
                                            tick={{ fill: '#a855f7', fontSize: 10, fontWeight: 'bold' }}
                                            dy={10}
                                        />
                                        <Tooltip
                                            cursor={{ fill: 'rgba(124, 58, 237, 0.05)' }}
                                            contentStyle={{ backgroundColor: 'var(--color-bg-card)', border: '1px solid var(--color-border)', borderRadius: '12px', padding: '12px' }}
                                            itemStyle={{ color: 'var(--color-text-primary)', fontWeight: 'bold' }}
                                            labelStyle={{ color: 'var(--color-text-muted)', fontSize: '12px', marginBottom: '4px' }}
                                        />
                                        <Bar dataKey="amount" radius={[6, 6, 0, 0]}>
                                            {projectionData.map((entry, index) => (
                                                <Cell key={`cell-${index}`} fill={`rgba(147, 51, 234, ${0.3 + (index / projectionData.length) * 0.7})`} />
                                            ))}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>
                        </div>
                    )}

                </fieldset>
            </main>
        </>
    );
};

export default MicroSavingsScreen;
