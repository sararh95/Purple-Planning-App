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
