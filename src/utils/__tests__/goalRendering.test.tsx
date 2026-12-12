import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import SinkingFundCard from '../../components/SinkingFundCard';
import { goalSchema } from '../../schemas/finance.schemas';

describe('goal edge cases', () => {
    it('does not label a legacy zero target complete or render NaN progress', () => {
        const html = renderToStaticMarkup(<SinkingFundCard fund={{ id: 'g', name: 'Goal', targetAmount: 0, savedAmount: 0, targetDate: '', monthlyContribution: 0 }} onContribute={() => {}} onEdit={() => {}} />);
        expect(html).not.toContain('NaN'); expect(html).not.toContain('Goal Reached!');
    });
    it('does not invent a monthly commitment when no date or rate was set', () => {
        const html = renderToStaticMarkup(<SinkingFundCard fund={{ id: 'g', name: 'Goal', targetAmount: 500, savedAmount: 0, targetDate: '', monthlyContribution: 0 }} onContribute={() => {}} onEdit={() => {}} />);
        expect(html).toContain('No monthly plan');
        expect(html).toContain('No Date');
    });
    it('refuses a deadline that is not a real calendar date', () => {
        expect(goalSchema.safeParse({ id: 'g', name: 'Goal', targetAmount: 500, savedAmount: 0, deadline: '2026-02-31' }).success).toBe(false);
    });
});
