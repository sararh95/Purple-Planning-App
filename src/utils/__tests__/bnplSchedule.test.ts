import { describe, it, expect } from 'vitest';
import { buildBnplSchedule } from '../bnplSchedule';

/**
 * Spec `C8` — one list across every provider.
 *
 * `todayStr` is injected, so none of this depends on the day it runs. That is
 * not a stylistic preference: two date-dependent assertions written against the
 * real clock in `T0.5` went red the first time CI ran them after the 15th.
 */

const TODAY = '2026-08-24';

const plan = (id: string, debtId: string, merchant: string, installments: any[]) =>
    ({ id, debtId, merchant, installments } as any);
const inst = (id: string, dueDate: string, amount: number, status = 'pending') =>
    ({ id, dueDate, amount, status });

const DEBTS = [
    { id: 'klarna', name: 'Klarna' },
    { id: 'afterpay', name: 'Afterpay' }
];

describe('buildBnplSchedule', () => {
    it('merges providers into one date-ordered list', () => {
        const s = buildBnplSchedule(
            [
                plan('p1', 'klarna', 'Nike', [inst('a', '2026-09-05', 50), inst('b', '2026-08-30', 50)]),
                plan('p2', 'afterpay', 'Adidas', [inst('c', '2026-09-01', 40)])
            ],
            DEBTS,
            TODAY
        );
        expect(s.items.map(i => i.dueDate)).toEqual(['2026-08-30', '2026-09-01', '2026-09-05']);
        expect(s.items.map(i => i.provider)).toEqual(['Klarna', 'Afterpay', 'Klarna']);
        expect(s.total).toBe(140);
        expect(s.providerCount).toBe(2);
    });

    it('keeps arrears in the list however old, and puts them first', () => {
        // The horizon looks FORWARD. If it also bounded the past, the rows most
        // worth seeing would be the ones it dropped — BL-O112 one layer up.
        const s = buildBnplSchedule(
            [plan('p1', 'klarna', 'Nike', [
                inst('old', '2026-03-02', 25),
                inst('soon', '2026-08-30', 25)
            ])],
            DEBTS,
            TODAY
        );
        expect(s.items.map(i => i.installmentId)).toEqual(['old', 'soon']);
        expect(s.items[0].state).toBe('overdue');
        expect(s.overdueCount).toBe(1);
        expect(s.overdueTotal).toBe(25);
        expect(s.total).toBe(50);
    });

    it('excludes anything past the horizon', () => {
        const s = buildBnplSchedule(
            [plan('p1', 'klarna', 'Nike', [
                inst('in', '2026-09-23', 10),   // day 30
                inst('edge', '2026-09-24', 10), // day 31 — out
            ])],
            DEBTS,
            TODAY,
            30
        );
        expect(s.items.map(i => i.installmentId)).toEqual(['in']);
        expect(s.total).toBe(10);
    });

    it('honours a custom horizon', () => {
        const plans = [plan('p1', 'klarna', 'Nike', [inst('x', '2026-09-05', 10)])];
        expect(buildBnplSchedule(plans, DEBTS, TODAY, 7).items).toHaveLength(0);
        expect(buildBnplSchedule(plans, DEBTS, TODAY, 60).items).toHaveLength(1);
    });

    it('leaves out what is already settled', () => {
        // Paid, and cancelled by a refund (spec C4). Neither is owed.
        const s = buildBnplSchedule(
            [plan('p1', 'klarna', 'Nike', [
                inst('paid', '2026-08-30', 10, 'paid'),
                inst('refunded', '2026-08-30', 10, 'cancelled'),
                inst('owed', '2026-08-30', 10)
            ])],
            DEBTS,
            TODAY
        );
        expect(s.items.map(i => i.installmentId)).toEqual(['owed']);
        expect(s.total).toBe(10);
    });

    it('names a plan whose provider debt is gone rather than dropping it', () => {
        // BL-O109 left exactly these behind. They should be visible, not hidden.
        const s = buildBnplSchedule(
            [plan('p1', 'deleted-debt', 'Ghost', [inst('a', '2026-08-30', 10)])],
            DEBTS,
            TODAY
        );
        expect(s.items[0].provider).toBe('Unknown Provider');
    });

    it('gives every row a key that is unique across plans', () => {
        // Installment ids are only unique within their own plan, so the row key
        // has to carry the plan id too — two plans generated in the same tick
        // can hold the same installment id.
        const s = buildBnplSchedule(
            [
                plan('p1', 'klarna', 'Nike', [inst('i1', '2026-08-30', 10)]),
                plan('p2', 'klarna', 'Zara', [inst('i1', '2026-08-31', 10)])
            ],
            DEBTS,
            TODAY
        );
        expect(new Set(s.items.map(i => i.key)).size).toBe(2);
    });

    it('counts providers, not plans', () => {
        const s = buildBnplSchedule(
            [
                plan('p1', 'klarna', 'Nike', [inst('a', '2026-08-30', 10)]),
                plan('p2', 'klarna', 'Zara', [inst('b', '2026-08-31', 10)])
            ],
            DEBTS,
            TODAY
        );
        expect(s.providerCount).toBe(1);
    });

    it('adds cents without floating-point dust', () => {
        const s = buildBnplSchedule(
            [plan('p1', 'klarna', 'Nike', [inst('a', '2026-08-30', 0.1), inst('b', '2026-08-31', 0.2)])],
            DEBTS,
            TODAY
        );
        expect(s.total).toBe(0.3);
    });

    /**
     * Pins the assumption `tests/bnpl-cross-provider.spec.ts` rests on.
     *
     * That spec builds two bi-weekly plans starting on the 1st and asserts a
     * flat "8 installments · $600.00" at the 90-day horizon. That is only a
     * legitimate assertion if it is true on EVERY day the suite might run —
     * exactly the check I skipped twice before, and both times the test was
     * wrong and the code was right. So run all 31 start days.
     */
    it('holds the cross-provider spec\'s 90-day claim on every day of the month', () => {
        const schedule = (n: number) => [
            plan('p1', 'klarna', 'Nike', [
                inst('a', '2026-08-01', 100), inst('b', '2026-08-15', 100),
                inst('c', '2026-08-29', 100), inst('d', '2026-09-12', 100)
            ]),
            plan('p2', 'afterpay', 'Adidas', [
                inst('e', '2026-08-01', 50), inst('f', '2026-08-15', 50),
                inst('g', '2026-08-29', 50), inst('h', '2026-09-12', 50)
            ])
        ].slice(0, n);

        for (let day = 1; day <= 31; day++) {
            const today = `2026-08-${String(day).padStart(2, '0')}`;
            const s = buildBnplSchedule(schedule(2), DEBTS, today, 90);
            expect(s.items, `on ${today}`).toHaveLength(8);
            expect(s.total, `on ${today}`).toBe(600);
            expect(s.providerCount, `on ${today}`).toBe(2);
        }
    });

    it('survives missing or malformed input rather than throwing', () => {
        expect(buildBnplSchedule(null, DEBTS, TODAY).items).toHaveLength(0);
        expect(buildBnplSchedule(undefined, null, TODAY).items).toHaveLength(0);
        expect(buildBnplSchedule([plan('p1', 'klarna', 'Nike', undefined as never)], DEBTS, TODAY).items).toHaveLength(0);
    });
});
