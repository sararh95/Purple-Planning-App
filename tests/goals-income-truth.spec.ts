import { test, expect, type Page, type Locator } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';
import { mkdir, writeFile } from 'node:fs/promises';

// BL-O205/206/207. Synthetic emulator fixtures, adapted from the coordinator's hunt specs.
// Prepared for the coordinator; do not run during the fixer job.
const pad = (n: number) => String(n).padStart(2, '0');
const today = () => {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};
const source = (id: string, name: string) => ({ id, name, type: 'salary', expectedMonthly: 3000, receivedThisMonth: 0, frequency: 'monthly' });

async function openIncome(page: Page, name: string) {
    await page.goto('/#/income');
    await page.reload();
    await expect(page.getByRole('button', { name: `Manage income source ${name}`, exact: true }).first()).toBeVisible({ timeout: 20000 });
}

test('[BL-O206 F1] moving an income entry to another source moves its money too', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j5-f1');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 5000 });
    await data.set('incomeSources/a', source('a', 'Source A'));
    await data.set('incomeSources/b', source('b', 'Source B'));
    await data.set('transactions/pay', { id: 'pay', type: 'income', amount: 3000, sourceId: 'a', category: 'Source A', description: 'Paycheck', date: today(), isRecurring: false });
    await openIncome(page, 'Source A');

    const amount = page.getByText(/^\+\$3,?000/).first();
    await expect(amount).toBeVisible();
    await amount.locator('xpath=ancestor::div[contains(@class,"gap-3")][1]').locator('[data-menu] button').first().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button').filter({ hasText: 'Source B' }).click();
    await page.waitForTimeout(500);
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await page.waitForTimeout(2000);

    const row = await data.get('transactions/pay');
    console.log(`F1 sourceId=${row?.sourceId} category=${row?.category} amount=${row?.amount}`);
    await page.reload();
    await page.waitForTimeout(2000);
    await page.screenshot({ path: 'audit_evidence/goals-income/F1-after-move.png', fullPage: true });
    expect(row?.category).toBe('Source B');
    expect(row?.sourceId).toBe('b');
    for (const [name, expected] of [['Source A', '$0'], ['Source B', '$3,000']]) {
        const card = page.getByRole('button', { name: `Manage income source ${name}`, exact: true })
            .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
        await expect(card.locator('.text-2xl.font-black').first()).toHaveText(expected);
    }
    expect((await data.get('accounts/checking'))?.balance).toBe(5000);
});

test('[BL-O207 F2] the income form offers no recurring deposit switch', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j5-f2');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2000 });
    await data.set('incomeSources/a', source('a', 'Source A'));
    await openIncome(page, 'Source A');

    await page.getByRole('button', { name: 'Log Income' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const label = dialog.getByText('Recurring Income', { exact: true });
    await expect(label).toHaveCount(0);
    await expect(dialog.getByText('This income repeats monthly', { exact: true })).toHaveCount(0);
    await dialog.getByPlaceholder('0.00').first().fill('3000');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await page.waitForTimeout(2000);

    const rows = (await data.list('transactions')).filter((row: any) => row.type === 'income');
    console.log(`F2 rows=${rows.length} isRecurring=${JSON.stringify(rows.map((row: any) => row.isRecurring ?? null))}`);
    await page.screenshot({ path: 'audit_evidence/goals-income/F2-after-log.png', fullPage: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].isRecurring).not.toBe(true);
    await page.reload();
    await expect(page.getByText(/^\+\$3,?000/).first()).toBeVisible();
});

test('[BL-O205] Goals shows the cents of saved money, and agrees with Safe to Spend', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'o205');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2000 });
    await data.set('goals/trip', { id: 'trip', name: 'Trip Fund', targetAmount: 1200, savedAmount: 300.49, type: 'short-term' });
    await page.goto('/#/goals');
    await page.reload();
    await expect(page.getByText('Trip Fund').first()).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: 'audit_evidence/goals-income/goals.png' });
    const money = await page.locator('main').getByText(/^\$[\d,]+(\.\d\d)?$/).allTextContents();
    console.log(`O205 goals money=${JSON.stringify(money)}`);
    await page.goto('/#/expenses');
    await expect(page.getByText('Safe to Spend', { exact: false }).first()).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1500);
    const tile = await page.locator('main .grid.grid-cols-2 h3').first().textContent();
    console.log(`O205 safe to spend=${tile}`);
    expect(money).toContain('$300.49');
    expect(tile).toBe('$1,699.51');
});

// Measure every rendered currency token after fonts load. A token must stay on
// one line, inside its card and viewport, and clear of other currency tokens.
async function moneyFits(root: Locator, label: string, width: number) {
    const measured = await root.evaluate(async node => {
        await document.fonts.ready;
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const figures: { text: string; width: number; font: string; left: number; right: number; top: number; bottom: number; lines: number; outside: boolean }[] = [];
        while (walker.nextNode()) {
            const textNode = walker.currentNode;
            const parent = textNode.parentElement;
            if (!parent || !parent.getClientRects().length) continue;
            for (const match of (textNode.textContent ?? '').matchAll(/\$[\d,]+(?:\.\d{2})?/g)) {
                const range = document.createRange();
                range.setStart(textNode, match.index!); range.setEnd(textNode, match.index! + match[0].length);
                const rect = range.getBoundingClientRect();
                let outside = rect.left < 0 || rect.right > window.innerWidth;
                // A visible token may not spill out of any enclosing card.
                for (let el: HTMLElement | null = parent; el && el !== node.parentElement; el = el.parentElement) {
                    if (el.classList.contains('border') || ['hidden', 'auto', 'scroll'].includes(getComputedStyle(el).overflowX)) {
                        const box = el.getBoundingClientRect();
                        outside ||= rect.left < box.left - 0.5 || rect.right > box.right + 0.5;
                    }
                }
                figures.push({ text: match[0], width: rect.width, font: getComputedStyle(parent).font,
                    left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, lines: range.getClientRects().length, outside });
            }
        }
        const collisions = figures.flatMap((a, i) => figures.slice(i + 1).filter(b =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5)
            .map(b => [a.text, b.text]));
        return { figures, collisions };
    });
    console.log(`${label} ${width}: ${JSON.stringify(measured)}`);
    await mkdir('audit_evidence/goals-income', { recursive: true });
    await writeFile(`audit_evidence/goals-income/${label}-${width}-widths.json`, JSON.stringify(measured, null, 2));
    expect(measured.figures.length).toBeGreaterThan(0);
    expect(measured.figures.filter(f => f.outside || f.lines !== 1)).toEqual([]);
    expect(measured.collisions).toEqual([]);
    return measured;
}

async function numericInputFits(input: Locator) {
    const fit = await input.evaluate(async (el: HTMLInputElement) => {
        await document.fonts.ready;
        const style = getComputedStyle(el); const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d')!; ctx.font = style.font;
        return { needed: ctx.measureText(el.value).width, available: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 20 };
    });
    expect(fit.needed).toBeLessThanOrEqual(fit.available);
}

for (const width of [1280, 375]) {
    test(`[BL-O205] Goals, simulator, Planning and sinking funds fit cents at ${width}`, async ({ page, request }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height: 900 });
        await signUp(page, `goal-width-${width}`);
        const data = await financeEmulator(page, request);
        // Half saved, so the goal is unfinished and Velocity counts its monthly plan.
        await data.set('goals/trip', { id: 'trip', name: 'Trip Fund', targetAmount: 24691.34, savedAmount: 12345.67,
            monthlyContribution: 12345.67, type: 'short-term' });
        await page.goto('/#/goals'); await page.reload();
        await expect(page.getByText('Trip Fund', { exact: true })).toBeVisible({ timeout: 20000 });
        const main = page.locator('main');
        await expect(main.getByRole('heading', { level: 2 }).first()).toHaveText('$24,691.34');
        await expect(main.getByRole('heading', { level: 2 }).nth(1)).toHaveText('$12,345.67of $24,691.34');
        await expect(main.getByRole('heading', { level: 2 }).nth(2)).toHaveText('+$12,345.67/mo');
        await moneyFits(main, 'goals', width);
        await page.screenshot({ path: `audit_evidence/goals-income/goals-${width}.png`, fullPage: true });
        await main.getByRole('button', { name: /Create New Goal/ }).click();
        const create = page.getByRole('heading', { name: 'Create New Goal', exact: true })
            .locator('xpath=ancestor::div[contains(@class,"max-w-lg")][1]');
        for (const label of ['Goal target amount', 'Monthly contribution']) {
            const field = create.getByLabel(label, { exact: true });
            await field.fill('12345.67'); await numericInputFits(field);
        }
        await moneyFits(create, 'create-goal', width);
        await page.screenshot({ path: `audit_evidence/goals-income/create-goal-${width}.png`, fullPage: true });
        await create.getByRole('button').filter({ hasText: 'close' }).click();

        // An unfinished goal makes 12,345.67 the monthly plan and the surplus.
        await data.set('goals/trip', { id: 'trip', name: 'Trip Fund', targetAmount: 24691.34, savedAmount: 12345.67,
            monthlyContribution: 24691.34, type: 'short-term' });
        await page.reload();
        await expect(main.getByRole('heading', { level: 2 }).first()).toHaveText('$24,691.34');
        await page.getByRole('button', { name: /What-If/ }).click();
        const simulator = page.getByRole('heading', { name: 'What If? Simulator', exact: true })
            .locator('xpath=ancestor::div[contains(@class,"max-w-6xl")][1]');
        await expect(simulator.getByRole('heading', { name: '$12,345.67', exact: true })).toBeVisible();
        await simulator.getByLabel('One-time contribution', { exact: true }).fill('12345.67');
        const input = simulator.getByLabel('One-time contribution', { exact: true });
        await numericInputFits(input);
        await input.fill('0');
        await moneyFits(simulator, 'simulator', width);
        await page.screenshot({ path: `audit_evidence/goals-income/simulator-${width}.png`, fullPage: true });

        await data.set('goals/trip', { id: 'trip', name: 'Trip Fund', targetAmount: 24691.34, savedAmount: 12345.67,
            monthlyContribution: 12345.67, type: 'short-term' });
        await page.goto('/#/planning'); await page.reload();
        await expect(page.getByText('Financial Goals', { exact: true })).toBeVisible({ timeout: 20000 });
        await expect(page.getByText('$12,345.67', { exact: true }).first()).toBeVisible();
        const goalCard = page.getByText('Financial Goals', { exact: true })
            .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
        const fundCard = page.getByRole('heading', { name: 'Trip Fund', exact: true })
            .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
        await moneyFits(goalCard, 'planning-goals', width);
        await moneyFits(fundCard, 'planning-sinking-fund', width);
        await page.screenshot({ path: `audit_evidence/goals-income/planning-${width}.png`, fullPage: true });
    });
}
