import { describe, expect, it } from 'vitest';

// The helper module is new. Discover it without blocking the BASE run on import resolution.
const [helpers] = Object.values(import.meta.glob<{
    failedSteps: (results: readonly { label: string; ok: boolean }[]) => string[];
    saveProblemMessage: (failed: readonly string[], anyOtherSaved: boolean) => string;
}>('../onboardingSave.ts', { eager: true }));

describe('failedSteps', () => {
    it('returns no failures for an empty result list', () => {
        expect(helpers?.failedSteps([])).toEqual([]);
    });

    it('returns no failures when every item saved', () => {
        expect(helpers?.failedSteps([{ label: 'Checking', ok: true }])).toEqual([]);
    });

    it('returns just the failed labels in order', () => {
        expect(helpers?.failedSteps([
            { label: 'Visa', ok: false },
            { label: 'Savings', ok: true },
            { label: 'Checking', ok: false },
        ])).toEqual(['Visa', 'Checking']);
    });

    it('names a repeated failed label once', () => {
        expect(helpers?.failedSteps([
            { label: 'Checking', ok: false },
            { label: 'Visa', ok: false },
            { label: 'Checking', ok: false },
        ])).toEqual(['Checking', 'Visa']);
    });
});

describe('saveProblemMessage', () => {
    it.each([false, true])('has no message without failures (other items saved = %s)', anyOtherSaved => {
        expect(helpers?.saveProblemMessage([], anyOtherSaved)).toBe('');
    });

    it.each([
        { labels: ['Checking'], display: 'Checking' },
        { labels: ['Checking', 'Visa'], display: 'Checking and Visa' },
        { labels: ['Checking', 'Visa', 'Trip'], display: 'Checking, Visa and Trip' },
        { labels: ['A', 'B', 'C', 'D'], display: 'A, B, C and D' },
        { labels: ['A', 'B', 'C', 'D', 'E'], display: 'A, B, C, D and 1 more' },
        { labels: ['A', 'B', 'C', 'D', 'E', 'F'], display: 'A, B, C, D and 2 more' },
    ])('names $display and reports other saves only when they succeeded', ({ labels, display }) => {
        expect.soft(helpers?.saveProblemMessage(labels, false))
            .toBe(`We could not save ${display}. Press Go to Dashboard to try again.`);
        expect(helpers?.saveProblemMessage(labels, true))
            .toBe(`We could not save ${display}. Your other items were saved. Press Go to Dashboard to try again.`);
    });
});

type TestAccount = import('../../types').Account;
type TestDebt = import('../../types').Debt;
type TestFailure = { label: string; sentence?: string };

const [corrections] = Object.values(import.meta.glob<{
    saveFailureReason: (kind: 'account' | 'card', item: TestAccount | TestDebt) => { field: string; sentence: string } | null;
    saveItemProblemMessage: (failures: readonly TestFailure[], anyOtherSaved: boolean) => string;
    buildCardPayload: (card: TestAccount) => TestDebt;
}>('../onboardingSave.ts', { eager: true }));

const checking: TestAccount = { id: 'account', name: 'Checking', type: 'checking', balance: 10 };
const visa: TestDebt = { id: 'card', name: 'Visa', type: 'credit_card', balance: 200, rate: 20, minPayment: 25 };
const longName = 'A'.repeat(60);

describe('S1 saveFailureReason', () => {
    it.each([
        ['name over 50', { name: longName }, 'name', 'The name can be at most 50 letters.'],
        ['empty name', { name: '' }, 'name', 'The name cannot be empty.'],
        ['invalid balance', { balance: NaN }, 'balance', 'The balance must be a number.'],
        ['infinite balance', { balance: Infinity }, 'balance', 'The balance must be a number.'],
        ['invalid APR', { apr: NaN }, 'apr', 'The interest rate must be a number.'],
        ['invalid limit', { limit: NaN }, 'limit', 'The credit limit must be a number.'],
        ['first issue only', { name: '', balance: NaN }, 'name', 'The name cannot be empty.'],
    ] as const)('maps an account with %s', (_case, change, field, sentence) => {
        expect(corrections?.saveFailureReason?.('account', { ...checking, ...change })).toEqual({ field, sentence });
    });

    it.each([
        ['empty name', { name: '' }, 'name', 'The name cannot be empty.'],
        ['invalid balance', { balance: NaN }, 'balance', 'The balance must be a number.'],
        ['invalid rate', { rate: NaN }, 'apr', 'The interest rate must be a number.'],
        ['negative rate', { rate: -1 }, 'apr', 'The interest rate must be between 0 and 100.'],
        ['rate above 100', { rate: 150 }, 'apr', 'The interest rate must be between 0 and 100.'],
        ['invalid limit', { creditLimit: NaN }, 'limit', 'The credit limit must be a number.'],
    ] as const)('maps a card with %s', (_case, change, field, sentence) => {
        expect(corrections?.saveFailureReason?.('card', { ...visa, ...change })).toEqual({ field, sentence });
    });

    it('returns no field for a valid account, a valid long card name or an unmapped first issue', () => {
        expect.soft(corrections?.saveFailureReason?.('account', checking)).toBeNull();
        expect.soft(corrections?.saveFailureReason?.('card', { ...visa, name: longName })).toBeNull();
        expect(corrections?.saveFailureReason?.('card', { ...visa, minPayment: -5 })).toBeNull();
    });
});

describe('S2 last-step messages with item details', () => {
    const nameReason = 'The name can be at most 50 letters.';
    const rateReason = 'The interest rate must be between 0 and 100.';
    const retry = 'Press Go to Dashboard to try again.';

    it('shows one field reason using the existing retry wording', () => {
        expect(corrections?.saveItemProblemMessage?.([{ label: 'Checking', sentence: nameReason }], true))
            .toBe(`We could not save Checking. ${nameReason} Your other items were saved. ${retry}`);
    });

    it('prefixes each known reason with its item in a multiple-failure message', () => {
        expect(corrections?.saveItemProblemMessage?.([
            { label: 'Checking', sentence: nameReason }, { label: 'Visa', sentence: rateReason }, { label: 'Trip' },
        ], false)).toBe(`We could not save Checking, Visa and Trip. Checking: ${nameReason} Visa: ${rateReason} ${retry}`);
    });

    it('numbers repeated names in form order and lists all five failures', () => {
        expect(corrections?.saveItemProblemMessage?.([
            { label: 'Shared', sentence: rateReason }, { label: 'Savings' }, { label: 'Shared', sentence: nameReason },
            { label: 'Other' }, { label: 'Trip' },
        ], false)).toBe(`We could not save Shared (1 of 2), Savings, Shared (2 of 2), Other and Trip. Shared (1 of 2): ${rateReason} Shared (2 of 2): ${nameReason} ${retry}`);
    });

    it('keeps the existing wording for unique failures without field reasons', () => {
        for (const anyOtherSaved of [false, true]) {
            const failures = [{ label: 'Visa' }, { label: 'Trip' }];
            expect(corrections?.saveItemProblemMessage?.(failures, anyOtherSaved))
                .toBe(helpers?.saveProblemMessage(failures.map(failure => failure.label), anyOtherSaved));
        }
    });
});

describe('S3 buildCardPayload', () => {
    it.each([
        { balance: -2345.67, apr: 20, limit: 5000, minPayment: 46.91 },
        { balance: -200, apr: undefined, limit: undefined, minPayment: 25 },
    ])('preserves the saved card shape for balance $balance', ({ balance, apr, limit, minPayment }) => {
        expect(corrections?.buildCardPayload?.({ id: 'card', name: 'Visa', type: 'credit_card', balance, apr, limit })).toEqual({
            id: 'card', name: 'Visa', type: 'credit_card', balance: Math.abs(balance), rate: apr ?? 0,
            minPayment, dueDate: 15, creditLimit: limit,
        });
    });
});
