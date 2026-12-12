import { describe, it, expect } from 'vitest';
import { BNPLInstallment } from '../../types';
import { installmentState, summarisePlan, summariseProvider } from '../bnplStatus';

const inst = (
    id: string,
    dueDate: string,
    amount: number,
    status: 'pending' | 'paid' | 'cancelled' = 'pending'
): BNPLInstallment => ({ id, dueDate, amount, status });

const TODAY = '2026-08-24';

describe('installmentState', () => {
    it('is paid when it is paid, whatever the date says', () => {
        expect(installmentState(inst('a', '2026-01-01', 50, 'paid'), TODAY)).toBe('paid');
        expect(installmentState(inst('b', '2099-01-01', 50, 'paid'), TODAY)).toBe('paid');
    });

    it('is overdue when unpaid and the due date has passed', () => {
        expect(installmentState(inst('a', '2026-08-23', 50), TODAY)).toBe('overdue');
        expect(installmentState(inst('b', '2026-07-28', 50), TODAY)).toBe('overdue');
        // BL-O112 in one assertion: a July miss is still overdue in August.
        expect(installmentState(inst('c', '2025-12-31', 50), TODAY)).toBe('overdue');
    });

    it('is not overdue on the due date itself', () => {
        // You have all day to pay. Strict <, not <=.
        expect(installmentState(inst('a', TODAY, 50), TODAY)).toBe('pending');
    });

    it('is pending when it is still in the future', () => {
        expect(installmentState(inst('a', '2026-08-25', 50), TODAY)).toBe('pending');
    });

    it('does not call a date-less installment overdue', () => {
        expect(installmentState({ status: 'pending', dueDate: '' }, TODAY)).toBe('pending');
    });

    it('is cancelled when a refund cancelled it, however long ago it was due', () => {
        // Spec C4. The ordering inside installmentState is the whole point: a
        // refunded plan's cancelled installments sit in the past, so if the
        // overdue check ran first every refund would immediately invent arrears
        // for money the user does not owe.
        expect(installmentState(inst('a', '2025-01-01', 50, 'cancelled'), TODAY)).toBe('cancelled');
        expect(installmentState(inst('b', '2099-01-01', 50, 'cancelled'), TODAY)).toBe('cancelled');
    });
});

describe('summarisePlan', () => {
    const plan = {
        installments: [
            inst('i1', '2026-07-28', 100, 'paid'),   // paid, in the past
            inst('i2', '2026-08-11', 100),           // MISSED
            inst('i3', '2026-08-25', 100),           // due tomorrow
            inst('i4', '2026-09-08', 100)            // future
        ]
    };

    it('counts only unpaid past-due installments as arrears', () => {
        const s = summarisePlan(plan, TODAY);
        expect(s.overdueCount).toBe(1);
        expect(s.overdueAmount).toBe(100);
    });

    it('counts every unpaid installment as remaining', () => {
        expect(summarisePlan(plan, TODAY).remainingCount).toBe(3);
    });

    it('puts arrears first when picking the next unpaid installment', () => {
        // Not "the next one in the future" — the oldest thing still owed.
        expect(summarisePlan(plan, TODAY).nextUnpaid?.id).toBe('i2');
    });

    it('reports nothing owed once every installment is paid', () => {
        const done = { installments: plan.installments.map(i => ({ ...i, status: 'paid' as const })) };
        const s = summarisePlan(done, TODAY);
        expect(s).toMatchObject({ overdueCount: 0, overdueAmount: 0, remainingCount: 0, nextUnpaid: null });
    });

    it('treats cancelled installments as settled, not as arrears', () => {
        // What a refund leaves behind: the two paid rows stay paid, the two
        // unpaid ones are cancelled. Nothing is owed and nothing is late, even
        // though two of the four dates are in the past.
        const refunded = {
            installments: [
                inst('i1', '2026-07-28', 100, 'paid'),
                inst('i2', '2026-08-11', 100, 'cancelled'),   // was MISSED before the refund
                inst('i3', '2026-08-25', 100, 'cancelled'),
                inst('i4', '2026-09-08', 100, 'cancelled')
            ]
        };
        const s = summarisePlan(refunded, TODAY);
        expect(s).toMatchObject({ overdueCount: 0, overdueAmount: 0, remainingCount: 0, nextUnpaid: null });
    });

    it('still reports what is left when only some installments are cancelled', () => {
        // Not a shape the refund flow produces, but the roll-up should not care:
        // cancelled is settled, pending is not, one row at a time.
        const partial = {
            installments: [
                inst('i1', '2026-08-11', 100, 'cancelled'),
                inst('i2', '2026-08-12', 40),
                inst('i3', '2026-09-08', 60)
            ]
        };
        const s = summarisePlan(partial, TODAY);
        expect(s.overdueCount).toBe(1);
        expect(s.overdueAmount).toBe(40);
        expect(s.remainingCount).toBe(2);
        expect(s.nextUnpaid?.id).toBe('i2');
    });

    it('survives a malformed plan rather than throwing', () => {
        expect(summarisePlan(null, TODAY).remainingCount).toBe(0);
        expect(summarisePlan({ installments: undefined as never }, TODAY).remainingCount).toBe(0);
    });
});

describe('summariseProvider', () => {
    it('adds arrears across plans and keeps the oldest unpaid overall', () => {
        const total = summariseProvider(
            [
                { installments: [inst('a1', '2026-08-01', 25), inst('a2', '2026-09-01', 25)] },
                { installments: [inst('b1', '2026-07-15', 60), inst('b2', '2026-08-30', 60)] }
            ],
            TODAY
        );
        expect(total.overdueCount).toBe(2);
        expect(total.overdueAmount).toBe(85);
        expect(total.remainingCount).toBe(4);
        expect(total.nextUnpaid?.id).toBe('b1'); // 15 Jul, the oldest arrear
    });

    it('adds cents without floating-point dust', () => {
        const total = summariseProvider(
            [
                { installments: [inst('a', '2026-08-01', 0.1)] },
                { installments: [inst('b', '2026-08-02', 0.2)] }
            ],
            TODAY
        );
        expect(total.overdueAmount).toBe(0.3);
    });
});
