import React, { useEffect, useState } from 'react';
import { Flame } from 'lucide-react';

export const StreakCounter: React.FC = () => {
    const [streak, setStreak] = useState(0);
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        // Simple LocalStorage Logic
        const storedStreak = parseInt(localStorage.getItem('purple_streak_count') || '0');
        const lastLoginDate = localStorage.getItem('purple_last_login_date');

        const today = new Date().toDateString();

        if (lastLoginDate !== today) {
            // New Day
            if (lastLoginDate === new Date(Date.now() - 86400000).toDateString()) {
                // Consecutive Day!
                const newStreak = storedStreak + 1;
                localStorage.setItem('purple_streak_count', newStreak.toString());
                setStreak(newStreak);
            } else {
                // Streak Broken (or first time)
                // If it's the very first time, start at 1.
                // If broken, reset to 1.
                localStorage.setItem('purple_streak_count', '1');
                setStreak(1);
            }
            localStorage.setItem('purple_last_login_date', today);
        } else {
            // Same Day, just show current
            setStreak(storedStreak);
        }

        // Animation delay
        setTimeout(() => setVisible(true), 500);
    }, []);

    return (
        <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-orange-500/10 border border-orange-500/20 transition-all duration-700 ${visible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2'}`}>
            <Flame size={14} className="text-orange-500 fill-orange-500 animate-pulse" />
            <span className="text-xs font-black text-orange-600 dark:text-orange-400 font-mono">
                {streak}
            </span>
        </div>
    );
};
