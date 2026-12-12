import { describe, it, expect } from 'vitest';
import { getSubscriptionOccurrences } from '../subscriptionUtils';

// getDaysUntilRenewal depends on "today" — covered indirectly through the
// occurrence engine below, which drives the auto-log and calendar features.

describe('getSubscriptionOccurrences — monthly', () => {
    it('projects the anchor day into the target month', () => {
        expect(getSubscriptionOccurrences('2026-01-15', 'Monthly', 2026, 6))
            .toEqual(['2026-07-15']);
    });

    it('clamps day 31 to the end of shorter months', () => {
        expect(getSubscriptionOccurrences('2026-01-31', 'Monthly', 2026, 1))
            .toEqual(['2026-02-28']);
        expect(getSubscriptionOccurrences('2024-01-31', 'Monthly', 2024, 1))
            .toEqual(['2024-02-29']); // leap year
    });
});

describe('getSubscriptionOccurrences — weekly', () => {
    it('returns every 7th day aligned to the anchor', () => {
        // Anchor Wednesday 2026-07-01; July 2026 Wednesdays: 1, 8, 15, 22, 29
        expect(getSubscriptionOccurrences('2026-07-01', 'Weekly', 2026, 6))
            .toEqual(['2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29']);
    });

    it('aligns correctly in months after the anchor month', () => {
        // Anchor 2026-07-01 (Wed); August 2026 Wednesdays: 5, 12, 19, 26
        expect(getSubscriptionOccurrences('2026-07-01', 'Weekly', 2026, 7))
            .toEqual(['2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26']);
    });
});

describe('getSubscriptionOccurrences — yearly', () => {
    it('occurs only in the anchor month', () => {
        expect(getSubscriptionOccurrences('2025-03-10', 'Yearly', 2026, 2))
            .toEqual(['2026-03-10']);
        expect(getSubscriptionOccurrences('2025-03-10', 'Yearly', 2026, 5))
            .toEqual([]);
    });
});

describe('getSubscriptionOccurrences — input hardening', () => {
    it('returns empty for missing or malformed dates', () => {
        expect(getSubscriptionOccurrences('', 'Monthly', 2026, 6)).toEqual([]);
        expect(getSubscriptionOccurrences('not-a-date', 'Monthly', 2026, 6)).toEqual([]);
    });
});


describe('tracked subscription lifecycle', () => {
    it('does not invent bills before the first tracked payment', () => {
        expect(getSubscriptionOccurrences('2026-09-22', 'Weekly', 2026, 8, undefined, '2026-09-22')).toEqual(['2026-09-22', '2026-09-29']);
        expect(getSubscriptionOccurrences('2026-10-22', 'Monthly', 2026, 8, undefined, '2026-10-22')).toEqual([]);
    });
    it('keeps the paused gap excluded after resume', () => {
        expect(getSubscriptionOccurrences('2026-09-01', 'Weekly', 2026, 8, undefined, '2026-09-01', [{ startDate: '2026-09-08', endDate: '2026-09-22', reason: 'paused' }])).toEqual(['2026-09-01', '2026-09-22', '2026-09-29']);
    });
});
