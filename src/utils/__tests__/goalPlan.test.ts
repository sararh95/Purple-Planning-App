import { describe, expect, it } from 'vitest';
import { goalPlan, aggregateGoalPlan, editedGoalMonthly } from '../goalPlan';

const today = new Date(2026, 8, 22);
const base = { targetAmount: 600, savedAmount: 0, monthlyContribution: 0, deadline: '2027-03-22' };
describe('goal required contribution and chosen plan', () => {
    it('keeps a deadline requirement separate from an unchosen plan', () => {
        const plan = goalPlan(base, today);
        expect(plan.requiredMonthly).toBe(100);
        expect(plan.monthlyPlan).toBe(0);
        expect(plan.completionDate).toBeNull();
    });
    it('estimates from the chosen rate and reports missing the deadline', () => {
        const plan = goalPlan({ ...base, monthlyContribution: 80 }, today);
        expect(plan.monthsToComplete).toBe(8);
        expect(plan.completionDate).toEqual(new Date(2027, 4, 22));
        expect(plan.onTime).toBe(false);
    });
    it('clamps completion dates at month end', () => {
        expect(goalPlan({ ...base, monthlyContribution: 600 }, new Date(2026, 0, 31)).completionDate).toEqual(new Date(2026, 1, 28));
    });
    it('does not invent a future monthly requirement for an overdue goal', () => {
        const plan = goalPlan({ ...base, deadline: '2026-09-21', monthlyContribution: 100 }, today);
        expect(plan.deadlineState).toBe('overdue');
        expect(plan.requiredMonthly).toBeNull();
        expect(plan.onTime).toBe(false);
    });
    it('handles due today, invalid dates, completed and zero-target goals', () => {
        expect(goalPlan({ ...base, deadline: '2026-09-22' }, today).deadlineState).toBe('today');
        expect(goalPlan({ ...base, deadline: '2026-02-31' }, today).deadlineState).toBe('invalid');
        expect(goalPlan({ ...base, savedAmount: 600, monthlyContribution: 100 }, today).monthsToComplete).toBe(0);
        expect(goalPlan({ ...base, targetAmount: 0 }, today).completionDate).toBeNull();
    });
    it('finishes all goals at the slowest individual rate without redistributing contributions', () => {
        const goals = [{ ...base, monthlyContribution: 100 }, { ...base, targetAmount: 100, monthlyContribution: 10 }, { ...base, savedAmount: 600, monthlyContribution: 1000 }];
        expect(aggregateGoalPlan(goals, today)).toMatchObject({ monthlyPlan: 110, monthsToComplete: 10 });
        expect(aggregateGoalPlan([...goals, base], today).monthsToComplete).toBeNull();
    });
    it('editing a deadline never silently changes the chosen contribution', () => {
        expect(editedGoalMonthly({ targetAmount: 600, currentAmount: 0, dueDate: '2027-03-22', monthlyContribution: 80, originalPlan: { targetAmount: 600, savedAmount: 0, deadline: '', monthlyContribution: 80 } })).toBe(80);
    });
});
