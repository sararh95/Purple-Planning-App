import { describe, it, expect } from 'vitest';
import * as f from '../onboardingTypedAccount';

const NAME_MSG = 'Add a name for this account, or clear the boxes.';
const NUM_MSG = 'Enter the balance as a number, or clear the boxes.';
const balMsg = (n: string) => `Add a balance for ${n}, or clear the boxes.`;
const NONE = { action: 'none', message: '' };
const ADD = { action: 'add', message: '' };
const refuse = (m: string) => ({ action: 'refuse', message: m });
// Compare only action and message.
const st = (name: any, balance: any) => {
  const r = (f as any).typedAccountStep({ name, balance });
  return { action: r.action, message: r.message };
};
const long60 = 'abcdefghij'.repeat(6);

const cases: Array<[string, () => unknown, unknown]> = [
  // rule 1: both empty
  ['none: both empty', () => st('', ''), NONE],
  ['none: both whitespace', () => st('   ', '  '), NONE],
  ['none: tabs and new lines', () => st('\t\n ', ' \r\n\t'), NONE],
  ['none: non-breaking space counts as whitespace', () => st(' ', ' '), NONE],
  ['none: name undefined, balance empty', () => st(undefined, ''), NONE],
  ['none: both undefined', () => st(undefined, undefined), NONE],
  ['none: both null', () => st(null, null), NONE],
  ['none: no argument fields', () => { const r = (f as any).typedAccountStep({}); return { action: r.action, message: r.message }; }, NONE],

  // rule 2: name empty, balance has text
  ['name missing: balance 250', () => st('', '250'), refuse(NAME_MSG)],
  ['name missing: whitespace name, balance 250', () => st('   ', '250'), refuse(NAME_MSG)],
  ['name missing: balance abc (rule 2 before rule 4)', () => st('', 'abc'), refuse(NAME_MSG)],
  ['name missing: balance 0', () => st('', '0'), refuse(NAME_MSG)],
  ['name missing: balance 1e999 (rule 2 before rule 4)', () => st('', '1e999'), refuse(NAME_MSG)],
  ['name missing: name null, balance 5', () => st(null, '5'), refuse(NAME_MSG)],
  ['name missing: name undefined, balance 5', () => st(undefined, '5'), refuse(NAME_MSG)],
  ['name missing: name is a number, balance 5 (non-string is empty)', () => st(42, '5'), refuse(NAME_MSG)],
  ['name missing: tab name, balance with spaces', () => st('\t', ' 12 '), refuse(NAME_MSG)],

  // rule 3: name, balance empty
  ['balance missing: Checking', () => st('Checking', ''), refuse(balMsg('Checking'))],
  ['balance missing: trimmed name Chase Sapphire', () => st('  Chase Sapphire ', '   '), refuse(balMsg('Chase Sapphire'))],
  ['balance missing: inner spaces kept', () => st(' My  Big   Account ', ''), refuse(balMsg('My  Big   Account'))],
  ['balance missing: quotes and symbols inserted as is', () => st('O\'Brien "Main" <1> & $', ''), refuse(balMsg('O\'Brien "Main" <1> & $'))],
  ['balance missing: 60-letter name not cut', () => st(long60, ''), refuse(balMsg(long60))],
  ['balance missing: tabs and new lines trimmed from name', () => st('\n\tSavings\t\n', '\t'), refuse(balMsg('Savings'))],
  ['balance missing: balance undefined', () => st('Checking', undefined), refuse(balMsg('Checking'))],
  ['balance missing: balance null', () => st('Checking', null), refuse(balMsg('Checking'))],
  ['balance missing: balance is a number 5 (non-string is empty)', () => st('Checking', 5), refuse(balMsg('Checking'))],
  ['balance missing: name that looks like a message', () => st('Add a name', ''), refuse(balMsg('Add a name'))],

  // rule 4: balance is not a number
  ['not a number: abc', () => st('Checking', 'abc'), refuse(NUM_MSG)],
  ['not a number: 12abc', () => st('Checking', '12abc'), refuse(NUM_MSG)],
  ['not a number: 1,200', () => st('Checking', '1,200'), refuse(NUM_MSG)],
  ['not a number: $5', () => st('Checking', '$5'), refuse(NUM_MSG)],
  ['not a number: 1 000', () => st('Checking', '1 000'), refuse(NUM_MSG)],
  ['not a number: dot alone', () => st('Checking', '.'), refuse(NUM_MSG)],
  ['not a number: minus alone', () => st('Checking', '-'), refuse(NUM_MSG)],
  ['not a number: plus alone', () => st('Checking', '+'), refuse(NUM_MSG)],
  ['not a number: e5', () => st('Checking', 'e5'), refuse(NUM_MSG)],
  ['not a number: Infinity', () => st('Checking', 'Infinity'), refuse(NUM_MSG)],
  ['not a number: -Infinity', () => st('Checking', '-Infinity'), refuse(NUM_MSG)],
  ['not a number: NaN', () => st('Checking', 'NaN'), refuse(NUM_MSG)],
  ['not a number: 0x10', () => st('Checking', '0x10'), refuse(NUM_MSG)],
  ['not a number: 1e999 (not finite)', () => st('Checking', '1e999'), refuse(NUM_MSG)],
  ['not a number: -1e999 (not finite)', () => st('Checking', '-1e999'), refuse(NUM_MSG)],
  ['not a number: --5', () => st('Checking', '--5'), refuse(NUM_MSG)],
  ['not a number: +-5', () => st('Checking', '+-5'), refuse(NUM_MSG)],
  ['not a number: 1e', () => st('Checking', '1e'), refuse(NUM_MSG)],
  ['not a number: 1e+', () => st('Checking', '1e+'), refuse(NUM_MSG)],
  ['not a number: 1.2.3', () => st('Checking', '1.2.3'), refuse(NUM_MSG)],
  ['not a number: 5%', () => st('Checking', '5%'), refuse(NUM_MSG)],
  ['not a number: 1_000', () => st('Checking', '1_000'), refuse(NUM_MSG)],
  ['not a number: 0b11', () => st('Checking', '0b11'), refuse(NUM_MSG)],
  ['not a number: 1e3.5', () => st('Checking', '1e3.5'), refuse(NUM_MSG)],
  ['not a number: 12 34 inner space', () => st('Checking', '12 34'), refuse(NUM_MSG)],
  ['not a number: name with spaces still gets the number sentence', () => st('  Checking ', 'abc'), refuse(NUM_MSG)],

  // rule 5: add
  ['add: 100', () => st('Checking', '100'), ADD],
  ['add: trimmed name and -25.5', () => st('  Checking  ', ' -25.5 '), ADD],
  ['add: zero is a real balance', () => st('Checking', '0'), ADD],
  ['add: 0.00', () => st('Checking', '0.00'), ADD],
  ['add: -0', () => st('Checking', '-0'), ADD],
  ['add: +3', () => st('Checking', '+3'), ADD],
  ['add: 5.', () => st('Checking', '5.'), ADD],
  ['add: .5', () => st('Checking', '.5'), ADD],
  ['add: -.5', () => st('Checking', '-.5'), ADD],
  ['add: 1e3', () => st('Checking', '1e3'), ADD],
  ['add: 1E3 capital E', () => st('Checking', '1E3'), ADD],
  ['add: 1e+3', () => st('Checking', '1e+3'), ADD],
  ['add: 1e-3', () => st('Checking', '1e-3'), ADD],
  ['add: 007', () => st('Checking', '007'), ADD],
  ['add: negative 1500.75', () => st('Credit Card', '-1500.75'), ADD],
  ['add: huge but finite 1e300', () => st('Checking', '1e300'), ADD],
  ['add: 12345678.99', () => st('Checking', '12345678.99'), ADD],
  ['add: tabs around the balance', () => st('Checking', '\t42\n'), ADD],
  ['add: 60-letter name, balance 10 (length is checked elsewhere)', () => st(long60, '10'), ADD],
  ['add: very long name', () => st('x'.repeat(500), '1'), ADD],
  ['add: name with symbols', () => st('O\'Brien "Main" <1>', '3'), ADD],

  // result shape
  ['shape: message is a string for none', () => typeof f.typedAccountStep({ name: '', balance: '' }).message, 'string'],
  ['shape: message is the empty string for add', () => f.typedAccountStep({ name: 'A', balance: '1' }).message === '', true],
  ['shape: message is the empty string for none', () => f.typedAccountStep({ name: '', balance: '' }).message === '', true],
  ['shape: action is one of none, add, refuse', () => ['none', 'add', 'refuse'].includes(f.typedAccountStep({ name: 'A', balance: 'x' }).action), true],
  ['shape: does not change a frozen form', () => f.typedAccountStep(Object.freeze({ name: ' A ', balance: ' 1 ' })).action, 'add'],

  // exports
  ['exports: typedAccountStep is a function', () => typeof f.typedAccountStep, 'function'],
  ['exports: exactly one export, typedAccountStep', () => JSON.stringify(Object.keys(f).sort()), JSON.stringify(['typedAccountStep'])],
];

describe('onboardingTypedAccount', () => {
  for (const [name, run, expected] of cases) {
    it(name, () => {
      expect(run()).toEqual(expected);
    });
  }
});
