import React, { useState, useMemo } from 'react';
import { parseLocalDate } from '../utils/dateUtils';
import {
    ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell
} from 'recharts';
import {
    Zap, Info, TrendingUp, Settings, ArrowRight, ShieldCheck,
    Smartphone, Calculator, ArrowLeftRight, Check
} from 'lucide-react';
import Sidebar from '../components/Sidebar';
import { useFinance } from '../context/FinanceContext';
import { useSettings } from '../hooks/useSettings';
import toast from 'react-hot-toast';

const MicroSavingsScreen: React.FC = () => {
    const { goals, transactions } = useFinance(); // Get real goals and transactions
    const { settings, updateSettings } = useSettings();

    // State
    // State (Initialized from settings, adjusted locally until saved)
    const [isActive, setIsActive] = useState(false);
    const [maxDaily, setMaxDaily] = useState(5);
    const [buffer, setBuffer] = useState(100);
    const [selectedGoal, setSelectedGoal] = useState(goals[0]?.id || '');

    // Sync state with settings when they load — once, on the first load only.
    //
    // It used to run on every change to `settings`. updateSettings now rolls its
    // optimistic state back when a write fails, which changes `settings` and
    // would re-run this, resetting the form to the stored values and destroying
    // the edits the user needs in order to retry.
    const hydratedFromSettings = React.useRef(false);
    React.useEffect(() => {
        if (hydratedFromSettings.current) return;
        if (settings?.microSavings) {
            hydratedFromSettings.current = true;
            setIsActive(settings.microSavings.isActive);
            setMaxDaily(settings.microSavings.maxDaily);
            setBuffer(settings.microSavings.buffer);
            if (settings.microSavings.targetGoalId) {
                setSelectedGoal(settings.microSavings.targetGoalId);
            }
        }
    }, [settings]);

    const handleSaveSettings = async () => {
        const saved = await updateSettings({
            microSavings: {
                isActive,
                maxDaily,
                buffer,
                targetGoalId: selectedGoal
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

    const nextTransferEst = isActive ? Number((maxDaily * 0.75).toFixed(2)) : 0; // Est. 75% of max daily limit if active
    const yearlyProjection = savedThisMonth * 12; // Simple projection based on current month

    const recentTransfers = useMemo(() =>
        microTransactions.slice(0, 5).map(t => ({
            id: t.id,
            label: t.description,
            date: parseLocalDate(t.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            amount: t.amount
        }))
        , [microTransactions]);

    // Projection Data based on monthly average (simplified)
    const projectionData = useMemo(() => {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const currentMonthIdx = new Date().getMonth();
        const monthlyAvg = savedThisMonth || 50; // Fallback for visualization if 0

        return Array.from({ length: 12 }, (_, i) => {
            const idx = (currentMonthIdx + i) % 12;
            return {
                month: months[idx],
                amount: monthlyAvg * (i + 1)
            };
        });
    }, [savedThisMonth]);


    return (
        <>
            {/* Header */}
            <header className="flex flex-col md:flex-row md:items-center justify-between px-8 py-6 z-10 bg-purple-50 dark:bg-[var(--color-background-dark)] border-b border-[var(--color-surface-border)] shrink-0 transition-colors">
                <div>
                    <h1 className="text-3xl font-black text-purple-950 dark:text-white tracking-tight mb-1">Automated Micro-Savings</h1>
                    <p className="text-purple-900/60 dark:text-white/40 font-medium">Let our AI save the spare change you won't miss.</p>
                </div>
                <div className="flex items-center gap-3 px-4 py-2 rounded-lg bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] text-xs font-bold text-emerald-500 dark:text-emerald-400 shadow-sm dark:shadow-none">
                    <ShieldCheck size={14} />
                    Bank-level 256-bit encryption
                </div>
            </header>

            <main className="flex-1 overflow-y-auto p-8 lg:p-10">
                <div className="max-w-[1400px] mx-auto space-y-8">

                    {/* TOP ROW */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">

                        {/* Feature Status & Stats (7 Cols) */}
                        <div className="lg:col-span-7 flex flex-col gap-6">
                            {/* Status Card */}
                            <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex items-center justify-between relative overflow-hidden transition-colors shadow-sm dark:shadow-none">
                                {/* Glow Effect */}
                                <div className={`absolute top-0 right-0 p-24 bg-purple-600/10 blur-[60px] rounded-full transition-opacity duration-500 ${isActive ? 'opacity-100' : 'opacity-0'}`}></div>

                                <div className="flex items-center gap-4 relative z-10">
                                    <div className={`size-12 rounded-2xl flex items-center justify-center transition-colors ${isActive ? 'bg-purple-600 text-white' : 'bg-purple-100 dark:bg-white/5 text-purple-400 dark:text-white/40'}`}>
                                        <Zap size={24} className={isActive ? 'fill-current' : ''} />
                                    </div>
                                    <div>
                                        <h3 className="font-bold text-lg text-purple-950 dark:text-white">Feature Status</h3>
                                        <p className="text-xs font-bold text-purple-900/60 dark:text-white/40">
                                            {isActive ? 'AI is analyzing your spending patterns' : 'Micro-savings are currently paused'}
                                        </p>
                                    </div>
                                </div>

                                {/* Toggle Switch */}
                                <button
                                    onClick={() => setIsActive(!isActive)}
                                    className={`relative w-16 h-8 rounded-full transition-colors duration-300 z-10 ${isActive ? 'bg-purple-600' : 'bg-purple-200 dark:bg-white/10'}`}
                                >
                                    <div className={`absolute top-1 left-1 size-6 bg-white rounded-full shadow-md transition-transform duration-300 ${isActive ? 'translate-x-8' : 'translate-x-0'}`}></div>
                                </button>
                            </div>

                            {/* Stats Grid */}
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/40 dark:text-white/40 mb-2">Saved This Month</p>
                                    <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight">${savedThisMonth.toFixed(2)}</div>
                                    <div className="flex items-center gap-1 text-[10px] font-bold text-emerald-500 dark:text-emerald-400 mt-2">
                                        <TrendingUp size={12} /> +12% vs last mo
                                    </div>
                                </div>
                                <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/40 dark:text-white/40 mb-2">Next Transfer Est.</p>
                                    <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight">${nextTransferEst.toFixed(2)}</div>
                                    <p className="text-[10px] font-bold text-purple-900/30 dark:text-white/30 mt-2">Scheduled for tomorrow</p>
                                </div>
                                <div className="p-5 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                                    <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900/40 dark:text-white/40 mb-2">Yearly Projection</p>
                                    <div className="text-3xl font-black text-purple-950 dark:text-white tracking-tight">${yearlyProjection.toLocaleString()}</div>
                                    <p className="text-[10px] font-bold text-purple-900/30 dark:text-white/30 mt-2">If you maintain this pace</p>
                                </div>
                            </div>
                        </div>

                        {/* How It Works (5 Cols) */}
                        <div className="lg:col-span-5 p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] flex flex-col justify-center transition-colors shadow-sm dark:shadow-none">
                            <h3 className="font-bold text-lg text-purple-950 dark:text-white mb-6">How it works</h3>
                            <div className="space-y-6">
                                <div className="flex gap-4">
                                    <div className="size-10 rounded-xl bg-purple-100 dark:bg-purple-600/10 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0 border border-purple-200 dark:border-purple-600/20">
                                        <TrendingUp size={20} />
                                    </div>
                                    <div>
                                        <h4 className="font-bold text-purple-900 dark:text-white text-sm">Analyze</h4>
                                        <p className="text-xs text-purple-900/60 dark:text-white/40 mt-1 leading-relaxed">We scan your checking account for safe-to-save amounts based on your habits.</p>
                                    </div>
                                </div>
                                <div className="flex gap-4">
                                    <div className="size-10 rounded-xl bg-blue-100 dark:bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 border border-blue-200 dark:border-blue-600/20">
                                        <Calculator size={20} />
                                    </div>
                                    <div>
                                        <h4 className="font-bold text-purple-900 dark:text-white text-sm">Calculate</h4>
                                        <p className="text-xs text-purple-900/60 dark:text-white/40 mt-1 leading-relaxed">AI determines an amount that won't impact your recurring bills.</p>
                                    </div>
                                </div>
                                <div className="flex gap-4">
                                    <div className="size-10 rounded-xl bg-pink-100 dark:bg-pink-600/10 text-pink-600 dark:text-pink-400 flex items-center justify-center shrink-0 border border-pink-200 dark:border-pink-600/20">
                                        <ArrowLeftRight size={20} />
                                    </div>
                                    <div>
                                        <h4 className="font-bold text-purple-900 dark:text-white text-sm">Transfer</h4>
                                        <p className="text-xs text-purple-900/60 dark:text-white/40 mt-1 leading-relaxed">Small amounts move automatically to your selected goal fund.</p>
                                    </div>
                                </div>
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
                                    setMaxDaily(5);
                                    setBuffer(100);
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
                                    onChange={(e) => setMaxDaily(parseInt(e.target.value))}
                                    className="w-full h-2 bg-purple-100 dark:bg-white/10 rounded-lg appearance-none cursor-pointer accent-purple-600"
                                />
                                <div className="flex justify-between mt-2 text-[10px] font-bold text-purple-900/20 dark:text-white/20">
                                    <span>$1.00</span>
                                    <span>$50.00</span>
                                </div>
                            </div>

                            {/* Buffer Input */}
                            <div className="mb-8">
                                <label className="flex items-center gap-2 text-xs font-bold text-purple-900/60 dark:text-white/60 mb-3">
                                    Minimum Checking Balance Buffer <Info size={12} />
                                </label>
                                <div className="relative">
                                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-900/40 dark:text-white/40 font-bold">$</span>
                                    <input
                                        type="number"
                                        value={buffer}
                                        onChange={(e) => setBuffer(parseInt(e.target.value))}
                                        className="w-full h-12 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl pl-8 pr-4 text-purple-900 dark:text-white font-bold text-sm focus:border-purple-600 outline-none transition-colors placeholder:text-purple-900/20"
                                    />
                                </div>
                                <p className="text-[10px] text-purple-900/40 dark:text-white/20 mt-2 font-medium">Transfers pause if checking account drops below this amount.</p>
                            </div>

                            {/* Goal Selection */}
                            <div className="mb-8">
                                <label className="text-xs font-bold text-purple-900/60 dark:text-white/60 mb-3 block">Target Goal Fund</label>
                                <select
                                    value={selectedGoal}
                                    onChange={(e) => setSelectedGoal(e.target.value)}
                                    className="w-full h-12 bg-purple-50 dark:bg-[var(--color-background-dark)] border border-[var(--color-surface-border)] rounded-xl px-4 text-purple-900 dark:text-white font-bold text-sm focus:border-purple-600 outline-none transition-colors appearance-none"
                                >
                                    {goals.length > 0 ? goals.map(g => (
                                        <option key={g.id} value={g.id}>{g.name}</option>
                                    )) : <option>General Savings</option>}
                                </select>
                            </div>

                            <button
                                onClick={handleSaveSettings}
                                className="w-full py-4 bg-purple-600 hover:bg-purple-500 text-white rounded-xl font-bold text-sm shadow-[0_0_20px_-5px_rgba(147,51,234,0.5)] transition-all"
                            >
                                Save Settings
                            </button>
                        </div>

                        {/* Recent Transfers */}
                        <div className="p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] h-full flex flex-col transition-colors shadow-sm dark:shadow-none">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white">Recent Micro-Transfers</h3>
                                <button className="flex items-center gap-1 text-xs font-bold text-purple-900/40 dark:text-white/40 hover:text-purple-600 dark:hover:text-white transition-colors">
                                    View All <ArrowRight size={14} />
                                </button>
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
                    <div className="p-8 rounded-3xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] transition-colors shadow-sm dark:shadow-none">
                        <div className="flex justify-between items-end mb-8">
                            <div>
                                <h3 className="font-bold text-lg text-purple-950 dark:text-white mb-1">Savings Growth Projection</h3>
                                <p className="text-xs text-purple-900/60 dark:text-white/40 font-medium">Estimated growth based on your average of ${(savedThisMonth / 30).toFixed(2)}/day</p>
                            </div>
                            <div className="text-right">
                                <div className="text-3xl font-black text-purple-600 dark:text-purple-400 tracking-tight">~${(yearlyProjection).toFixed(0)}</div>
                                <p className="text-[10px] text-purple-900/40 dark:text-white/40 font-bold uppercase">Projected balance in 12 months</p>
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

                </div>
            </main>
        </>
    );
};

export default MicroSavingsScreen;
