const purpleFill = { className: 'bg-purple-500' };
const cssHexColor = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function goalProgressFill(color: string | undefined, fallbackColor?: string): {
    className?: string;
    backgroundColor?: string;
} {
    if (color === 'text-purple-500') return purpleFill;
    if (color && cssHexColor.test(color)) {
        const fullyTransparent = (color.length === 5 && color.endsWith('0'))
            || (color.length === 9 && color.endsWith('00'));
        if (!fullyTransparent) return { backgroundColor: color };
    }
    return fallbackColor ? { backgroundColor: fallbackColor } : purpleFill;
}

interface GoalAmounts {
    readonly savedAmount: number;
    readonly targetAmount?: number;
}

function positiveCents(dollars = 0): bigint {
    const cents = Math.round(dollars * 100);
    return Number.isFinite(cents) && cents > 0 ? BigInt(cents) : 0n;
}

export function combinedGoalProgress(goals: readonly GoalAmounts[]) {
    let targetCents = 0n;
    let countedCents = 0n;
    let includedGoals = 0;
    let allComplete = true;

    for (const goal of goals) {
        const target = positiveCents(goal.targetAmount);
        if (target === 0n) continue;

        const saved = positiveCents(goal.savedAmount);
        targetCents += target;
        countedCents += saved < target ? saved : target;
        includedGoals++;
        if (saved < target) allComplete = false;
    }

    if (includedGoals === 0) return { labelPercent: 0, widthPercent: 0, includedGoals };

    // Integer division and remainder keep exact half-percent ties from rounding down.
    const scaled = countedCents * 100n;
    const whole = scaled / targetCents;
    const remainder = scaled % targetCents;
    const rounded = Number(whole) + Number(remainder * 2n >= targetCents);

    return {
        labelPercent: allComplete ? 100 : Math.min(99, rounded),
        widthPercent: Math.min(100, Number(whole) + Number(remainder) / Number(targetCents)),
        includedGoals,
    };
}
