import React from 'react';
import { HelpCircle, Zap } from 'lucide-react';

interface DebtStrategyPanelProps {
    strategy: 'snowball' | 'avalanche' | 'hybrid';
    setStrategy: (s: 'snowball' | 'avalanche' | 'hybrid') => void;
    investmentReturn: number;
    setInvestmentReturn: (n: number) => void;
}

const DebtStrategyPanel: React.FC<DebtStrategyPanelProps> = ({
    strategy,
    setStrategy,
    investmentReturn,
    setInvestmentReturn
}) => {
    return (
        <div className="p-6 rounded-3xl bg-[var(--color-background-surface)] border border-purple-100 dark:border-white/10 shadow-sm dark:shadow-none transition-colors">
            <div className="flex justify-between items-center mb-6">
                <h3 className="font-bold text-purple-950 dark:text-white flex items-center gap-2">
                    Payoff Strategy <HelpCircle size={16} className="text-[var(--color-text-muted)]" />
                </h3>
            </div>

            {/* Strategy Toggles */}
            <div className="flex bg-purple-50 dark:bg-[var(--color-background-dark)] p-1 rounded-xl mb-6 border border-[var(--color-surface-border)] gap-1">
                <button
                    aria-label="Snowball Smallest Balance"
                    aria-pressed={strategy === 'snowball'}
                    onClick={() => setStrategy('snowball')}
                    className={`flex-1 py-2.5 rounded-lg text-sm font-bold transition-all ${strategy === 'snowball' ? 'bg-[var(--color-background-surface)] text-purple-950 dark:text-white shadow-sm' : 'text-purple-900/40 hover:text-purple-900/60 dark:text-white/40'}`}
                >
                    Snowball
                    <span className="block text-[9px] font-normal opacity-70">Smallest Balance</span>
                </button>
                <button
                    aria-label="Avalanche Highest Interest"
                    aria-pressed={strategy === 'avalanche'}
                    onClick={() => setStrategy('avalanche')}
                    className={`flex-1 py-2.5 rounded-lg text-sm font-bold transition-all ${strategy === 'avalanche' ? 'bg-primary text-white shadow-lg shadow-primary/25' : 'text-purple-900/40 hover:text-purple-900/60 dark:text-white/40'}`}
                >
                    Avalanche
                    <span className="block text-[9px] font-normal opacity-70">Highest Interest</span>
                </button>
                <button
                    aria-label="Smart Hybrid Calculated"
                    aria-pressed={strategy === 'hybrid'}
                    onClick={() => setStrategy('hybrid')}
                    className={`flex-1 py-2.5 rounded-lg text-sm font-bold transition-all ${strategy === 'hybrid' ? 'bg-emerald-500 text-white shadow-lg shadow-emerald-500/25' : 'text-purple-900/40 hover:text-purple-900/60 dark:text-white/40'}`}
                >
                    Smart Hybrid
                    <span className="block text-[9px] font-normal opacity-70">Calculated</span>
                </button>
            </div>

            {/* Investment Return Assumption */}
            <div className="mb-6">
                <div className="flex justify-between items-center mb-2">
                    <label className="text-xs font-bold text-purple-900/60 dark:text-[var(--color-text-muted)]">Expected Investment Return</label>
                    <span className="text-xs font-bold text-primary">{investmentReturn}%</span>
                </div>
                <input
                    type="range"
                    min="1"
                    max="12"
                    step="0.5"
                    value={investmentReturn}
                    onChange={(e) => setInvestmentReturn(Number(e.target.value))}
                    className="w-full h-1.5 bg-purple-100 dark:bg-white/10 rounded-lg appearance-none cursor-pointer accent-primary"
                />
                <p className="text-[10px] text-purple-900/40 dark:text-[var(--color-text-muted)] mt-1 text-right">
                    Used to identify "Cheap Leverage"
                </p>
            </div>

            {/* How this plan works Box */}
            <div className="p-4 rounded-xl bg-primary/10 border border-primary/20 flex gap-3">
                <div className="mt-1">
                    <Zap size={20} className="text-primary fill-primary" />
                </div>
                <div>
                    <h4 className="text-xs font-bold text-primary uppercase tracking-wider mb-1">How this plan works</h4>
                    <p className="text-sm text-purple-900/60 dark:text-[var(--color-text-muted)] leading-relaxed font-medium">
                        The selected strategy orders extra payments in the forecast. Save Plan keeps it with your monthly boost and one-time payment.

                    </p>
                </div>
            </div>
        </div>
    );
};

export default DebtStrategyPanel;
