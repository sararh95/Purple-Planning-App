import { describe, it, expect } from 'vitest';
import * as f from '../monthClosable';

const BAD = 'That month cannot be closed.';
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const mc = (c: any, n?: any) => (f as any).monthCloseProblem(c, n);

const cases: Array<[string, () => unknown, unknown]> = [
  // past months: allowed
  ['past: 2026-11 vs 2026-12', () => mc('2026-11', '2026-12'), ''],
  ['past: 2025-01 vs 2026-12', () => mc('2025-01', '2026-12'), ''],
  ['past: December 2026 vs January 2027', () => mc('2026-12', '2027-01'), ''],
  ['past: 2026-01 vs 2026-12', () => mc('2026-01', '2026-12'), ''],
  ['past: 0001-01 vs 2026-12', () => mc('0001-01', '2026-12'), ''],
  ['past: 2026-05 vs 2026-06', () => mc('2026-05', '2026-06'), ''],

  // current month: refused with the sentence
  ['current: December 2026', () => mc('2026-12', '2026-12'), 'You can close December 2026 from January 1, 2027.'],
  ['current: June 2026', () => mc('2026-06', '2026-06'), 'You can close June 2026 from July 1, 2026.'],
  ['current: January 2026', () => mc('2026-01', '2026-01'), 'You can close January 2026 from February 1, 2026.'],
  ['current: November 2026', () => mc('2026-11', '2026-11'), 'You can close November 2026 from December 1, 2026.'],
  ['current: year 0099 December rolls to 0100', () => mc('0099-12', '0099-12'), 'You can close December 0099 from January 1, 0100.'],
  ['current: year 0000 May', () => mc('0000-05', '0000-05'), 'You can close May 0000 from June 1, 0000.'],
  ['current: year 0007 February pads to four digits', () => mc('0007-02', '0007-02'), 'You can close February 0007 from March 1, 0007.'],

  // future months: refused with the sentence
  ['future: February 2027 vs 2026-12', () => mc('2027-02', '2026-12'), 'You can close February 2027 from March 1, 2027.'],
  ['future: January 2027 vs 2026-12', () => mc('2027-01', '2026-12'), 'You can close January 2027 from February 1, 2027.'],
  ['future: December 2027 vs 2026-12', () => mc('2027-12', '2026-12'), 'You can close December 2027 from January 1, 2028.'],
  ['future: May 2030 vs 2026-12', () => mc('2030-05', '2026-12'), 'You can close May 2030 from June 1, 2030.'],
  ['future: next month 2026-07 vs 2026-06', () => mc('2026-07', '2026-06'), 'You can close July 2026 from August 1, 2026.'],
  ['future: year 0099 December vs 0001-01', () => mc('0099-12', '0001-01'), 'You can close December 0099 from January 1, 0100.'],
];
for (let i = 0; i < 12; i++) {
  const mm = String(i + 1).padStart(2, '0');
  const next = i === 11 ? 'January 1, 2028' : `${NAMES[i + 1]} 1, 2027`;
  cases.push([`month name: ${mm} is ${NAMES[i]}`, () => mc(`2027-${mm}`, `2027-${mm}`), `You can close ${NAMES[i]} 2027 from ${next}.`]);
}
cases.push(
  // invalid closing month
  ['invalid closing: 2026-13', () => mc('2026-13', '2026-12'), BAD],
  ['invalid closing: 2026-1', () => mc('2026-1', '2026-12'), BAD],
  ['invalid closing: 2026-00', () => mc('2026-00', '2026-12'), BAD],
  ['invalid closing: empty', () => mc('', '2026-12'), BAD],
  ['invalid closing: abc', () => mc('abc', '2026-12'), BAD],
  ['invalid closing: leading space', () => mc(' 2026-11', '2026-12'), BAD],
  ['invalid closing: trailing space', () => mc('2026-11 ', '2026-12'), BAD],
  ['invalid closing: 2026-5', () => mc('2026-5', '2026-12'), BAD],
  ['invalid closing: 2026-011', () => mc('2026-011', '2026-12'), BAD],
  ['invalid closing: 20261-01', () => mc('20261-01', '2026-12'), BAD],
  ['invalid closing: slash', () => mc('2026/11', '2026-12'), BAD],
  ['invalid closing: trailing newline', () => mc('2026-11\n', '2026-12'), BAD],
  ['invalid closing: 26-11', () => mc('26-11', '2026-12'), BAD],
  ['invalid closing: lowercase text month', () => mc('2026-nov', '2026-12'), BAD],
  ['invalid closing: invalid and in the past is still invalid', () => mc('1999-13', '2026-12'), BAD],
  ['invalid closing: invalid and in the future is still invalid', () => mc('2099-00', '2026-12'), BAD],
  ['invalid closing: null', () => mc(null, '2026-12'), BAD],
  ['invalid closing: undefined', () => mc(undefined, '2026-12'), BAD],
  ['invalid closing: number 202611', () => mc(202611, '2026-12'), BAD],
  ['invalid closing: object', () => mc({}, '2026-12'), BAD],
  ['invalid closing: no arguments', () => (f as any).monthCloseProblem(), BAD],

  // invalid current month
  ['invalid current: 2026-13', () => mc('2026-11', '2026-13'), BAD],
  ['invalid current: empty', () => mc('2026-11', ''), BAD],
  ['invalid current: abc', () => mc('2026-11', 'abc'), BAD],
  ['invalid current: 2026-1', () => mc('2026-11', '2026-1'), BAD],
  ['invalid current: 2026-00', () => mc('2026-11', '2026-00'), BAD],
  ['invalid current: leading space', () => mc('2026-11', ' 2026-12'), BAD],
  ['invalid current: undefined', () => mc('2026-11', undefined), BAD],
  ['invalid current: null', () => mc('2026-11', null), BAD],
  ['invalid current: number', () => mc('2026-11', 202612), BAD],
  ['invalid current: one argument only', () => (f as any).monthCloseProblem('2026-11'), BAD],
  ['invalid current beats a future closing month', () => mc('2027-02', '2026-13'), BAD],
  ['invalid both', () => mc('abc', 'xyz'), BAD],

  // exports
  ['exports: monthCloseProblem is a function', () => typeof f.monthCloseProblem, 'function'],
  ['exports: exactly one export, monthCloseProblem', () => JSON.stringify(Object.keys(f).sort()), JSON.stringify(['monthCloseProblem'])],
  ['result: always a string (valid past)', () => typeof mc('2026-11', '2026-12'), 'string'],
  ['result: always a string (invalid)', () => typeof mc('x', 'y'), 'string'],
);

describe('monthClosable', () => {
  for (const [name, run, expected] of cases) {
    it(name, () => {
      expect(run()).toBe(expected);
    });
  }
});
