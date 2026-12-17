import { expect, test } from '@playwright/test';
import { signUp } from './helpers/bnpl';

test.use({ viewport: { width: 390, height: 844 } });

const cases = [
    {
        name: 'Dec 31 previous goes to November',
        date: new Date(2026, 11, 31, 12),
        start: 'Dec 2026',
        end: 'Nov 2026',
        incomeStart: 'December 2026',
        incomeEnd: 'November 2026',
        arrow: 'preceding-sibling::button[1]',
    },
    {
        name: 'Jan 31 next goes to February',
        date: new Date(2026, 0, 31, 12),
        start: 'Jan 2026',
        end: 'Feb 2026',
        incomeStart: 'January 2026',
        incomeEnd: 'February 2026',
        arrow: 'following-sibling::button[1]',
    },
];

for (const route of ['expenses', 'subscriptions', 'income'] as const) {
    for (const scenario of cases) {
        test(`${route} month arrows: ${scenario.name}`, async ({ page }, testInfo) => {
            await page.clock.setFixedTime(scenario.date);
            await signUp(page, `month-arrows-${route}-${scenario.date.getMonth()}`);
            await page.goto(`/#/${route}`);

            if (route !== 'subscriptions') {
                await page.getByRole('button', { name: 'Monthly', exact: true }).click();
            }

            const income = route === 'income';
            const monthLabel = income
                ? page.locator('div.text-primary').filter({ hasText: /^[A-Z][a-z]+ \d{4}$/ })
                : page.getByRole('button', { name: /^[A-Z][a-z]{2} \d{4}$/ });
            await expect(monthLabel).toBeVisible();
            await expect(monthLabel).toHaveText(income ? scenario.incomeStart : scenario.start);
            await monthLabel.locator(`xpath=${scenario.arrow}`).click();
            await expect(monthLabel).toHaveText(income ? scenario.incomeEnd : scenario.end);

            if (!income && scenario.arrow === 'preceding-sibling::button[1]') {
                const header = monthLabel.locator('xpath=ancestor::header[1]');
                await header.screenshot({ path: testInfo.outputPath(`${route}-390.png`) });
                await page.setViewportSize({ width: 1280, height: 800 });
                await header.screenshot({ path: testInfo.outputPath(`${route}-1280.png`) });
            }
        });
    }
}
