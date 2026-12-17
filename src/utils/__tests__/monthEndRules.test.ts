import { describe, it, expect } from 'vitest';
import * as f from '../monthEndRules';

const M1 = 'Choose what to do with the leftover money first.';
const M2 = 'The amount is not a number. Fix it before closing.';
const M3 = 'Choose a goal for this money.';
const M4 = 'There is no money to put in a goal. Choose another action.';
const cp = (a: any, t: any, c: any) => f.closeChoiceProblem({ action: a, targetGoalId: t, carry: c });
const pm = (t: any, n?: any) => (n === undefined ? f.parseMoneyInput(t) : f.parseMoneyInput(t, n));
const cf = (v: any, a: any, ac: any, m: any) => f.carryFor({ variance: v, adjusted: a, action: ac, missingMoney: m });
const mm = (m: any, p: any, n: any) => f.missingMoneyAfterActionChange(m, p, n);
const cases: Array<[string, () => unknown, unknown]> = [
  ['close: null action', () => cp(null, null, 10), M1],
  ['close: empty action', () => cp('', null, 10), M1],
  ['close: unknown action', () => cp('weird', null, 10), M1],
  ['close: missing action (undefined)', () => cp(undefined, null, 10), M1],
  ['close: rollover carry 10', () => cp('rollover', null, 10), null],
  ['close: rollover carry 0', () => cp('rollover', null, 0), null],
  ['close: rollover carry NaN', () => cp('rollover', null, NaN), M2],
  ['close: rollover carry Infinity', () => cp('rollover', null, Infinity), M2],
  ['close: rollover carry -Infinity', () => cp('rollover', null, -Infinity), M2],
  ['close: null action beats NaN carry', () => cp(null, null, NaN), M1],
  ['close: deduct carry -50', () => cp('deduct', null, -50), null],
  ['close: savings carry -50', () => cp('savings', null, -50), null],
  ['close: debt carry 0', () => cp('debt', null, 0), null],
  ['close: goal g1 carry 25', () => cp('sinking_fund', 'g1', 25), null],
  ['close: goal target null', () => cp('sinking_fund', null, 25), M3],
  ['close: goal target empty', () => cp('sinking_fund', '', 25), M3],
  ['close: goal target a/b', () => cp('sinking_fund', 'a/b', 25), M3],
  ['close: goal g1 carry 0', () => cp('sinking_fund', 'g1', 0), M4],
  ['close: goal g1 carry -5', () => cp('sinking_fund', 'g1', -5), M4],
  ['close: goal target null carry 0 (goal first)', () => cp('sinking_fund', null, 0), M3],
  ['close: goal target null carry NaN (number first)', () => cp('sinking_fund', null, NaN), M2],
  ['parse: 12.5', () => pm('12.5'), 12.5],
  ['parse: 0', () => pm('0'), 0],
  ['parse: 0.00', () => pm('0.00'), 0],
  ['parse: 00', () => pm('00'), 0],
  ['parse: empty', () => pm(''), null],
  ['parse: spaces only', () => pm('  '), null],
  ['parse: trims " 7 "', () => pm(' 7 '), 7],
  ['parse: abc', () => pm('abc'), null],
  ['parse: 1,200', () => pm('1,200'), null],
  ['parse: +5', () => pm('+5'), null],
  ['parse: 1 000', () => pm('1 000'), null],
  ['parse: NaN text', () => pm('NaN'), null],
  ['parse: Infinity text', () => pm('Infinity'), null],
  ['parse: -3 without allowNegative', () => pm('-3'), null],
  ['parse: -3 with allowNegative false', () => pm('-3', false), null],
  ['parse: -3 with allowNegative', () => pm('-3', true), -3],
  ['parse: -0 with allowNegative is +0', () => pm('-0', true), 0],
  ['parse: -0 without allowNegative', () => pm('-0'), null],
  ['parse: -0.0 with allowNegative is +0', () => pm('-0.0', true), 0],
  ['parse: - alone with allowNegative', () => pm('-', true), null],
  ['parse: dot alone', () => pm('.'), null],
  ['parse: 5.', () => pm('5.'), 5],
  ['parse: .5', () => pm('.5'), 0.5],
  ['parse: 12.346 not rounded', () => pm('12.346'), 12.346],
  ['parse: 1000000001 no upper limit', () => pm('1000000001'), 1000000001],
  ['parse: -50.5 with allowNegative', () => pm('-50.5', true), -50.5],
  ['parse: --5 with allowNegative', () => pm('--5', true), null],
  ['parse: 1.2.3', () => pm('1.2.3'), null],
  ['parse: 1e5', () => pm('1e5'), null],
  ['carry: rollover, no missing', () => cf(100, null, 'rollover', false), 100],
  ['carry: rollover, missing', () => cf(100, null, 'rollover', true), 0],
  ['carry: goal ignores missing', () => cf(100, null, 'sinking_fund', true), 100],
  ['carry: adjusted 40', () => cf(100, 40, 'rollover', false), 40],
  ['carry: adjusted 0 kept', () => cf(100, 0, 'rollover', false), 0],
  ['carry: adjusted -30 kept', () => cf(100, -30, 'deduct', false), -30],
  ['carry: negative variance', () => cf(-20, null, 'deduct', false), -20],
  ['carry: adjusted 40 with missing', () => cf(100, 40, 'deduct', true), 0],
  ['carry: null action, missing', () => cf(100, null, null, true), 0],
  ['carry: null action, not missing', () => cf(5, null, null, false), 5],
  ['carry: goal adjusted 0 with missing', () => cf(100, 0, 'sinking_fund', true), 0],
  ['carry: goal adjusted -30 with missing', () => cf(100, -30, 'sinking_fund', true), -30],
  ['missing: rollover to goal', () => mm(true, 'rollover', 'sinking_fund'), false],
  ['missing: rollover to debt', () => mm(true, 'rollover', 'debt'), false],
  ['missing: same action true', () => mm(true, 'rollover', 'rollover'), true],
  ['missing: same action false', () => mm(false, 'rollover', 'rollover'), false],
  ['missing: false stays false on change', () => mm(false, 'rollover', 'debt'), false],
  ['missing: null to rollover', () => mm(true, null, 'rollover'), false],
  ['missing: debt to null', () => mm(true, 'debt', null), false],
  ['missing: null to null', () => mm(true, null, null), true],
  ['missing: goal and back clears it', () => mm(mm(true, 'rollover', 'sinking_fund'), 'sinking_fund', 'rollover'), false],
  ['carry: after goal and back, full variance', () => cf(100, null, 'rollover', mm(true, 'sinking_fund', 'rollover')), 100],
];

describe('monthEndRules', () => {
    for (const [name, run, expected] of cases) {
        it(name, () => {
            expect(run()).toBe(expected); // toBe uses Object.is, so -0 fails
        });
    }
});

describe('month-end choice and amount together', () => {
    it('uses calculated carry when the Adjust Reality text is cleared', () => {
        const adjusted = f.parseMoneyInput(' ', true);
        expect(f.carryFor({ variance: 300, adjusted, action: 'rollover', missingMoney: false })).toBe(300);
    });

    it('checks the goal against the zero adjustment even after changing the action', () => {
        const action = 'sinking_fund';
        const missingMoney = f.missingMoneyAfterActionChange(true, 'rollover', action);
        const adjusted = f.parseMoneyInput('0', true);
        const carry = f.carryFor({ variance: 300, adjusted, action, missingMoney });
        expect(carry).toBe(0);
        expect(f.closeChoiceProblem({ action, targetGoalId: 'trip', carry })).toBe(M4);
    });
});
