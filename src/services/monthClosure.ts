import { doc, runTransaction, type Firestore } from 'firebase/firestore';
import type { MonthlyClosure } from '../types';
import { getCurrentMonthId } from '../utils/dateUtils';
import { monthCloseProblem } from '../utils/monthClosable';
import { previousMonthId, savedCarryForMonth } from '../utils/budgetLogic';

const cents = (value: number) => Math.round(value * 100);
export const isClosedMonth = (value?: MonthlyClosure): boolean => value?.status === 'finalized' || Boolean(value?.isClosed);
const closed = isClosedMonth;
const validMonth = (id: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(id);
function effect(closure: MonthlyClosure) {
    const surplus = cents(closure.surplus) / 100;
    return {
        appliedGoal: closure.selectedAction === 'sinking_fund' && surplus > 0 ? { id: closure.targetGoalId!, amount: surplus } : null,
        carryAmount: closure.selectedAction === 'rollover' || closure.selectedAction === 'deduct' ? surplus : 0
    };
}

/** No synthetic money rows: carry is an allowance and a goal allocation is an earmark. */
export function finalizeMonthCommand(db: Firestore, uid: string, closure: MonthlyClosure, commandId: string) {
    if (!validMonth(closure.id) || !commandId || commandId.includes('/')
        || ![closure.surplus, closure.totalSpend, closure.totalLimit].every(Number.isFinite)
        || ![closure.totalIncome, closure.carryIn].every(value => value === undefined || Number.isFinite(value))
        || (closure.surplusBasis !== undefined && closure.surplusBasis !== 'cashflow')
        || !['rollover', 'deduct', 'sinking_fund', 'debt', 'savings'].includes(closure.selectedAction ?? '')
        || (closure.selectedAction === 'sinking_fund' && (!closure.targetGoalId || closure.targetGoalId.includes('/') || closure.surplus <= 0))) {
        return Promise.reject(new Error('Check the month, amount and selected goal.'));
    }
    const desired = effect(closure);
    const intent = JSON.stringify(closure.totalIncome === undefined
        ? [closure.id, closure.selectedAction, desired, cents(closure.totalSpend), cents(closure.totalLimit)]
        : [closure.id, closure.selectedAction, desired, cents(closure.totalSpend), cents(closure.totalLimit), cents(closure.totalIncome)]);
    const monthRef = doc(db, 'users', uid, 'monthlyClosures', closure.id);
    const commandRef = doc(db, 'users', uid, 'monthCloseCommands', commandId);
    const [y, m] = closure.id.split('-').map(Number);
    const previousMonth = previousMonthId(closure.id);
    const nextMonth = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}`;
    return runTransaction(db, async tx => {
        const [currentDoc, receipt, nextDoc, previousDoc] = await Promise.all([tx.get(monthRef), tx.get(commandRef),
            ...[nextMonth, previousMonth].map(id => tx.get(doc(db, 'users', uid, 'monthlyClosures', id)))]);
        if (receipt.exists()) {
            if (receipt.data().intent !== intent) throw new Error('This close command has changed. Reopen the wizard.');
            return;
        }
        const current = currentDoc.data() as MonthlyClosure | undefined;
        if (closed(current)) {
            if (current?.effectsVersion === 1 && current.selectedAction === closure.selectedAction
                && current.appliedGoal?.id === desired.appliedGoal?.id && current.appliedGoal?.amount === desired.appliedGoal?.amount
                && current.carryAmount === desired.carryAmount) {
                tx.set(commandRef, { month: closure.id, intent });
                return;
            }
            throw new Error('This month is already closed. Reopen it before changing its action.');
        }
        const dateProblem = monthCloseProblem(closure.id, getCurrentMonthId());
        if (dateProblem) throw new Error(dateProblem);
        // The amount on the screen holds the carry of the month before. That month can be closed again in another window.
        const carryIn = savedCarryForMonth(previousDoc.exists() ? [{ ...previousDoc.data() as MonthlyClosure, id: previousMonth }] : [], previousMonth) ?? 0;
        if (closure.carryIn !== undefined && cents(closure.carryIn) !== cents(carryIn)) throw new Error('The month before changed in another window. Check the new amount, then close again.');
        if (current?.legacyEffectsUntracked && desired.appliedGoal) throw new Error('This older closure has no allocation receipt. Its goal funding cannot be safely applied again.');
        if (closed(nextDoc.data() as MonthlyClosure) && (!current?.effectsVersion || desired.carryAmount !== current.carryAmount)) throw new Error('Next month is already closed. Reopen it before changing its carry.');
        const prior = current?.appliedGoal;
        const goalIds = [...new Set([prior?.id, desired.appliedGoal?.id].filter(Boolean) as string[])];
        const goals = await Promise.all(goalIds.map(async id => {
            const ref = doc(db, 'users', uid, 'goals', id);
            return { id, ref, snapshot: await tx.get(ref) };
        }));
        for (const goal of goals) {
            // A deleted goal took its earlier earmark with it. Only a goal chosen now must exist.
            if (!goal.snapshot.exists() && goal.id !== desired.appliedGoal?.id) continue;
            if (!goal.snapshot.exists()) throw new Error('An allocated goal no longer exists. Review the allocation before closing.');
            const balance = goal.snapshot.data().savedAmount;
            const value = cents(balance) - (prior?.id === goal.id ? cents(prior.amount) : 0)
                + (desired.appliedGoal?.id === goal.id ? cents(desired.appliedGoal.amount) : 0);
            if (!Number.isFinite(value) || value < 0) throw new Error('The previous earmark is no longer available to reallocate.');
            tx.update(goal.ref, { savedAmount: value / 100 });
        }
        tx.set(monthRef, JSON.parse(JSON.stringify({ ...closure, ...desired, legacyEffectsUntracked: current?.legacyEffectsUntracked || false, effectsVersion: 1, isClosed: true, status: 'finalized' })));
        tx.set(commandRef, { month: closure.id, intent });
    });
}

export function reopenMonthCommand(db: Firestore, uid: string, id: string) {
    if (!validMonth(id)) return Promise.reject(new Error('Invalid month.'));
    const ref = doc(db, 'users', uid, 'monthlyClosures', id);
    return runTransaction(db, async tx => {
        const snapshot = await tx.get(ref);
        if (!snapshot.exists()) throw new Error('Month closure no longer exists.');
        const current = snapshot.data();
        tx.update(ref, { status: 'draft', isClosed: false, legacyEffectsUntracked: current.legacyEffectsUntracked || !current.effectsVersion });
    });
}

export function saveMonthDraftCommand(db: Firestore, uid: string, closure: MonthlyClosure) {
    if (!validMonth(closure.id) || ![closure.surplus, closure.totalSpend, closure.totalLimit].every(Number.isFinite)
        || ![closure.totalIncome, closure.carryIn].every(value => value === undefined || Number.isFinite(value))
        || (closure.surplusBasis !== undefined && closure.surplusBasis !== 'cashflow')) return Promise.reject(new Error('Check the month and draft amounts.'));
    const ref = doc(db, 'users', uid, 'monthlyClosures', closure.id);
    return runTransaction(db, async tx => {
        const snapshot = await tx.get(ref);
        if (closed(snapshot.data() as MonthlyClosure)) throw new Error('This month was closed in another window. Reopen it first.');
        const current = snapshot.data();
        tx.set(ref, JSON.parse(JSON.stringify({ ...closure, status: 'draft', isClosed: false,
            appliedGoal: current?.appliedGoal ?? null, carryAmount: current?.carryAmount,
            effectsVersion: current?.effectsVersion, legacyEffectsUntracked: current?.legacyEffectsUntracked })));
    });
}
