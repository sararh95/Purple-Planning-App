import { dateInMonth, formatLocalDateString, parseLocalDate } from './dateUtils';

export interface GoalPlanInput {
    targetAmount: number;
    savedAmount: number;
    monthlyContribution?: number;
    deadline?: string | null;
}
const positive = (value: number | undefined) => Number.isFinite(value) ? Math.max(0, value || 0) : 0;

/** Estimates assume monthly contributions starting one month from today; no interest or redistribution. */
export function goalPlan(goal: GoalPlanInput, today = new Date()) {
    const target = positive(goal.targetAmount);
    const remaining = Math.max(0, Math.round((target - positive(goal.savedAmount)) * 100) / 100);
    const monthlyPlan = target > 0 && remaining > 0 ? positive(goal.monthlyContribution) : 0;
    const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const date = goal.deadline ? parseLocalDate(goal.deadline) : null;
    const validDeadline = date !== null && Number.isFinite(date.getTime()) && formatLocalDateString(date) === goal.deadline;
    const deadlineState = !goal.deadline ? 'none' : !validDeadline ? 'invalid'
        : date! < todayDate ? 'overdue' : date!.getTime() === todayDate.getTime() ? 'today' : 'future';
    let requiredMonthly: number | null = null;
    if (target > 0 && deadlineState === 'future') {
        let months = (date!.getFullYear() - todayDate.getFullYear()) * 12 + date!.getMonth() - todayDate.getMonth();
        if (dateInMonth(todayDate.getFullYear(), todayDate.getMonth() + months, todayDate.getDate()) > date!) months--;
        requiredMonthly = Math.ceil(remaining * 100 / Math.max(1, months)) / 100;
    }
    const monthsToComplete = target <= 0 ? null : remaining === 0 ? 0 : monthlyPlan > 0 ? Math.ceil(remaining / monthlyPlan) : null;
    const completionDate = monthsToComplete === null ? null : dateInMonth(todayDate.getFullYear(), todayDate.getMonth() + monthsToComplete, todayDate.getDate());
    const onTime = validDeadline && completionDate ? completionDate <= date! : null;
    return { remaining, monthlyPlan, requiredMonthly, monthsToComplete, completionDate, deadlineState, onTime };
}

export function aggregateGoalPlan(goals: readonly GoalPlanInput[], today = new Date()) {
    const plans = goals.filter(goal => goal.targetAmount > 0).map(goal => goalPlan(goal, today));
    const monthsToComplete = plans.length === 0 || plans.some(plan => plan.monthsToComplete === null) ? null
        : Math.max(...plans.map(plan => plan.monthsToComplete!));
    return { monthlyPlan: plans.reduce((sum, plan) => sum + plan.monthlyPlan, 0), monthsToComplete };
}

/** Deadline requirement retained for callers explicitly requesting a suggested rate. */
export function plannedGoalMonthly(target: number, saved: number, deadline?: string | null, existingMonthly = 0, today = new Date()) {
    const plan = goalPlan({ targetAmount: target, savedAmount: saved, deadline, monthlyContribution: existingMonthly }, today);
    return deadline ? plan.requiredMonthly || 0 : plan.monthlyPlan;
}

export function averageGoalContribution(monthly: number, frequency = 'monthly') {
    return frequency === 'weekly' ? monthly * 12 / 52 : frequency === 'bi-weekly' ? monthly * 12 / 26 : monthly;
}

/** A deadline is a target, not authorization to change the user's monthly commitment. */
export function editedGoalMonthly(form: { monthlyContribution: number; [key: string]: unknown }) {
    return positive(form.monthlyContribution);
}
