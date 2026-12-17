import { describe, it, expect } from 'vitest';
import { shiftMonth } from '../monthShift';

const mk = (y: number, m: number, d: number, hh = 0, mm = 0, ss = 0, ms = 0) =>
    new Date(y, m - 1, d, hh, mm, ss, ms);

const ymd = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const full = (d: Date) =>
    `${ymd(d)} ${d.getHours()}:${d.getMinutes()}:${d.getSeconds()}.${d.getMilliseconds()}`;

function expectedYmd(input: Date, delta: number, ey: number, em: number, ed: number) {
    const r = shiftMonth(input, delta);
    expect(r.getFullYear()).toBe(ey);
    expect(r.getMonth()).toBe(em - 1);
    expect(r.getDate()).toBe(ed);
}

function walk(start: Date, step: number, count: number, startY: number, startM: number) {
    let cur = start;
    const seen = new Set<string>();
    let idx = startY * 12 + (startM - 1);
    for (let i = 1; i <= count; i++) {
        const next = shiftMonth(cur, step);
        idx += step;
        expect(next.getFullYear()).toBe(Math.floor(idx / 12));
        expect(next.getMonth()).toBe(idx % 12);
        seen.add(`${next.getFullYear()}-${next.getMonth()}`);
        cur = next;
    }
    expect(seen.size).toBe(count);
}

function sameYmdNewObject(delta: number) {
    const input = mk(2026, 3, 31, 10, 30, 45, 123);
    const r = shiftMonth(input, delta);
    expect(r).not.toBe(input);
    expect(r.getFullYear()).toBe(2026);
    expect(r.getMonth()).toBe(2);
    expect(r.getDate()).toBe(31);
}

describe('shiftMonth', () => {
    it('2026-12-31 delta -1 -> 2026-11-30', () => {
        expectedYmd(mk(2026, 12, 31), -1, 2026, 11, 30);
    });

    it('2026-01-31 delta +1 -> 2026-02-28', () => {
        expectedYmd(mk(2026, 1, 31), 1, 2026, 2, 28);
    });

    it('2028-01-31 delta +1 -> 2028-02-29 (leap year)', () => {
        expectedYmd(mk(2028, 1, 31), 1, 2028, 2, 29);
    });

    it('2026-03-31 delta -1 -> 2026-02-28', () => {
        expectedYmd(mk(2026, 3, 31), -1, 2026, 2, 28);
    });

    it('2026-12-15 delta +1 -> 2027-01-15', () => {
        expectedYmd(mk(2026, 12, 15), 1, 2027, 1, 15);
    });

    it('2026-07-31 delta -13 -> 2025-06-30', () => {
        expectedYmd(mk(2026, 7, 31), -13, 2025, 6, 30);
    });

    it('keeps the time of day (10:30:45.123)', () => {
        const r = shiftMonth(mk(2026, 3, 31, 10, 30, 45, 123), -1);
        expect(r.getFullYear()).toBe(2026);
        expect(r.getMonth()).toBe(1);
        expect(r.getDate()).toBe(28);
        expect(r.getHours()).toBe(10);
        expect(r.getMinutes()).toBe(30);
        expect(r.getSeconds()).toBe(45);
        expect(r.getMilliseconds()).toBe(123);
    });

    it('delta -1.5 equals delta -1', () => {
        const a = shiftMonth(mk(2026, 12, 31, 8, 9, 10, 11), -1.5);
        const b = shiftMonth(mk(2026, 12, 31, 8, 9, 10, 11), -1);
        expect(full(a)).toBe(full(b));
        expect(ymd(a)).toBe('2026-11-30');
    });

    it('delta Infinity keeps Y-M-D and returns a new object', () => {
        sameYmdNewObject(Infinity);
    });

    it('delta -Infinity keeps Y-M-D and returns a new object', () => {
        sameYmdNewObject(-Infinity);
    });

    it('delta NaN keeps Y-M-D and returns a new object', () => {
        sameYmdNewObject(NaN);
    });

    it('returns a new object and leaves the input unchanged', () => {
        const input = mk(2026, 1, 31, 12, 0, 0, 0);
        const before = input.getTime();
        const r = shiftMonth(input, 1);
        expect(r).not.toBe(input);
        expect(input.getTime()).toBe(before);
    });

    it('invalid input returns a new invalid Date', () => {
        const input = new Date(NaN);
        const r = shiftMonth(input, 1);
        expect(r).toBeInstanceOf(Date);
        expect(r).not.toBe(input);
        expect(Number.isNaN(r.getTime())).toBe(true);
    });

    it('2026-02-28 delta +1 -> 2026-03-28 (no clamp needed)', () => {
        expectedYmd(mk(2026, 2, 28), 1, 2026, 3, 28);
    });

    it('2028-02-29 delta +12 -> 2029-02-28', () => {
        expectedYmd(mk(2028, 2, 29), 12, 2029, 2, 28);
    });

    it('2026-01-30 delta +1 -> 2026-02-28', () => {
        expectedYmd(mk(2026, 1, 30), 1, 2026, 2, 28);
    });

    it('walk from 2026-12-31 by -1 twelve times gives twelve different months in order', () => {
        walk(mk(2026, 12, 31), -1, 12, 2026, 12);
    });

    it('walk from 2026-01-31 by +1 twelve times gives Feb 2026 to Jan 2027 in order', () => {
        walk(mk(2026, 1, 31), 1, 12, 2026, 1);
    });
});
