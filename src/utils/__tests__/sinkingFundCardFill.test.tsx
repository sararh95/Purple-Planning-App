import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import SinkingFundCard from '../../components/SinkingFundCard';
import { goalProgressFill } from '../goalProgress';

const bar = (color: string | undefined) => {
    const html = renderToStaticMarkup(<SinkingFundCard onContribute={() => {}} onEdit={() => {}}
        fund={{ id: 'g', name: 'Trip', targetAmount: 1000, savedAmount: 500, targetDate: '', monthlyContribution: 0, color }} />);
    const found = [...html.matchAll(/<div class="([^"]*)" style="([^"]*)"/g)].filter(match => match[2].includes('width:50%'));
    expect(found).toHaveLength(1);
    return { className: found[0][1].split(' '), style: found[0][2] };
};

describe('Sinking Funds bar on Planning (BL-O453)', () => {
    it.each(['text-purple-500', 'text-red-500', undefined])('fills the bar when the stored color is %s', color => {
        const fill = goalProgressFill(color).className;
        expect(fill).toMatch(/bg-/);
        for (const name of fill!.split(' ')) expect(bar(color).className).toContain(name);
    });
    it('fills the bar with a stored hex color', () => {
        expect(bar('#a855f7').style).toMatch(/background-color:#a855f7/);
        expect(bar('#a855f7').className).not.toContain('#a855f7');
    });
});
