/**
 * Interest-bearing BNPL plans — spec `C6`, ledger `BL-O118`.
 *
 * `apr` has been collected on every plan since the form was written, declared in
 * `bnplPlanSchema`, and read by nothing. Installments were split evenly from the
 * purchase price whatever the rate, so Affirm's 3-to-60-month products — the
 * entire non-pay-in-4 line — were captured accurately and then modelled as 0%.
 * A 12-month plan at 15% showed the user the price of the item as the amount
 * they would pay.
 *
 * Standard annuity amortisation, at the rate for the plan's own period: a
 * bi-weekly plan compounds 26 times a year, not 12.
 *
 * ── What the numbers mean afterwards ────────────────────────────────────────
 * `totalPayable` (not the purchase price) becomes the plan's `totalAmount` and
 * its opening `remainingBalance`. That is deliberate and it is what keeps the
 * existing cascade correct without touching it: `onTransactionWrite` decrements
 * `remainingBalance` by each payment as it is made, so it can only land on zero
 * if the opening figure is the sum of the payments. The purchase price is kept
 * separately as `principalAmount`, which is what lets the card say how much of
 * the plan is interest.
 *
 * At `apr === 0` this produces the same even split it replaces — the zero-rate
 * path is not a special case bolted on, it is the same formula with the interest
 * terms vanishing. One deliberate difference: the stray cents of a total that
 * does not divide evenly now land on the LAST payment rather than being spread
 * across the first few. Both sum to the same figure; remainder-on-last is the
 * amortisation convention and keeps the 0% and interest-bearing paths
 * consistent with each other.
 */

export type BnplFrequency = 'weekly' | 'bi-weekly' | 'monthly';

/** How many times a year each frequency compounds and pays. */
export const periodsPerYear = (frequency: BnplFrequency): number =>
    frequency === 'weekly' ? 52 : frequency === 'bi-weekly' ? 26 : 12;

export interface AmortisedSchedule {
    /** Payment amount per installment, in order. Cents-exact. */
    amounts: number[];
    /** Σ amounts — what the plan will actually cost. */
    totalPayable: number;
    /** totalPayable − principal. Zero when apr is 0. */
    totalInterest: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * @param principal The purchase price.
 * @param apr Annual percentage rate, 0-100. Anything falsy is treated as 0%.
 * @param count Number of installments. Must be at least 1.
 */
export const amortiseBnpl = (
    principal: number,
    apr: number,
    count: number,
    frequency: BnplFrequency
): AmortisedSchedule => {
    const n = Math.max(1, Math.floor(count || 0));
    const p = Math.max(0, principal || 0);
    const rate = Math.max(0, apr || 0);

    if (p === 0) return { amounts: new Array(n).fill(0), totalPayable: 0, totalInterest: 0 };

    const r = rate / 100 / periodsPerYear(frequency);

    // Cents throughout. Money split in floats leaves a stray penny that shows up
    // as a plan that never quite reaches zero.
    const principalCents = Math.round(p * 100);

    let paymentCents: number;
    if (r === 0) {
        paymentCents = Math.floor(principalCents / n);
    } else {
        // Standard annuity payment: P·r / (1 − (1+r)^−n).
        const exact = (principalCents * r) / (1 - Math.pow(1 + r, -n));
        // Rounded to the nearest cent, which is what a lender quotes — $1,200 at
        // 15% over 12 months is the $108.31 they advertise, not $108.30. The
        // final payment absorbs whatever that rounding leaves over, so the
        // schedule still sums exactly.
        paymentCents = Math.round(exact);
    }

    const amounts: number[] = [];
    let totalCents = 0;
    for (let i = 0; i < n - 1; i++) {
        amounts.push(paymentCents / 100);
        totalCents += paymentCents;
    }

    // The last payment absorbs every rounding remainder, which is what real
    // lenders do and what makes the schedule sum exactly to the total.
    let finalCents: number;
    if (r === 0) {
        finalCents = principalCents - totalCents;
    } else {
        // Walk the balance down at the periodic rate to find what is genuinely
        // left after n−1 payments, rather than trusting the closed form twice.
        let balance = principalCents;
        for (let i = 0; i < n - 1; i++) {
            const interest = balance * r;
            balance = balance + interest - paymentCents;
        }
        finalCents = Math.round(balance * (1 + r));
    }
    // Rounding each payment UP can in principle leave the final one at or below
    // zero on a pathological schedule, and `bnplInstallmentSchema` requires a
    // positive amount. Clamp, and let the total follow what was actually
    // scheduled rather than what the formula wanted.
    if (finalCents < 1) finalCents = Math.max(0, finalCents);
    amounts.push(finalCents / 100);
    totalCents += finalCents;

    return {
        amounts,
        totalPayable: round2(totalCents / 100),
        totalInterest: round2((totalCents - principalCents) / 100)
    };
};
