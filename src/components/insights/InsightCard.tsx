import React from 'react';
import { Insight } from '../../services/ai/cloudAIService';
import { AlertTriangle, TrendingUp, Award, ArrowRight } from 'lucide-react';

interface InsightCardProps {
    insight: Insight;
}

export const InsightCard: React.FC<InsightCardProps> = ({ insight }) => {
    const getIcon = () => {
        switch (insight.type) {
            case 'warning': return <AlertTriangle className="text-red-500" size={24} />;
            case 'opportunity': return <TrendingUp className="text-emerald-500" size={24} />;
            case 'kudos': return <Award className="text-purple-500" size={24} />;
        }
    };

    const getColors = () => {
        switch (insight.type) {
            case 'warning': return 'bg-red-500/10 border-red-500/20 hover:border-red-500/40';
            case 'opportunity': return 'bg-emerald-500/10 border-emerald-500/20 hover:border-emerald-500/40';
            case 'kudos': return 'bg-purple-500/10 border-purple-500/20 hover:border-purple-500/40';
        }
    };

    return (
        <div className={`p-5 rounded-2xl border transition-all duration-300 ${getColors()} flex flex-col gap-3 group cursor-pointer`}>
            <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                    <div className="p-2 rounded-full bg-[var(--color-background-base)]">
                        {getIcon()}
                    </div>
                    <div>
                        <h4 className="font-bold text-[var(--color-text-main)]">{insight.title}</h4>
                        <span className="text-[10px] uppercase tracking-wider font-bold opacity-60">
                            {insight.type} • Score: {insight.score}
                        </span>
                    </div>
                </div>
            </div>

            <p className="text-sm text-[var(--color-text-muted)] leading-relaxed">
                {insight.message}
            </p>

            <div className="flex items-center text-xs font-bold mt-1 opacity-0 group-hover:opacity-100 transition-opacity transform translate-y-2 group-hover:translate-y-0">
                <span>View Details</span>
                <ArrowRight size={12} className="ml-1" />
            </div>
        </div>
    );
};
