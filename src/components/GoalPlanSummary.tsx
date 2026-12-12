import React from 'react';
import { goalPlan, GoalPlanInput } from '../utils/goalPlan';
import { formatCurrency } from '../utils/currency';

export default function GoalPlanSummary({ goal }: { goal: GoalPlanInput }) {
    const plan = goalPlan(goal);
    if (goal.targetAmount <= 0) return <p className="text-xs text-[var(--color-text-muted)]">Set a target</p>;
    if (plan.remaining === 0) return <p className="text-xs text-emerald-500">Goal Reached!</p>;
    return <div className="space-y-1 text-xs text-[var(--color-text-muted)]">
        <p>Chosen monthly plan: {formatCurrency(plan.monthlyPlan)}/mo</p>
        {plan.requiredMonthly !== null && <p>Needed by deadline: {formatCurrency(plan.requiredMonthly)}/mo</p>}
        {plan.deadlineState === 'overdue' && <p>Deadline passed; {formatCurrency(plan.remaining)} still needed.</p>}
        {plan.deadlineState === 'today' && <p>Due today: {formatCurrency(plan.remaining)} still needed.</p>}
        {plan.deadlineState === 'invalid' && <p>Set a valid deadline.</p>}
        <p>{plan.completionDate ? `Estimated completion: ${plan.completionDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}${plan.onTime === false ? ' (after deadline)' : ''}` : 'No monthly plan; no completion estimate.'}</p>
    </div>;
}
