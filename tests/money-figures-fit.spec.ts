import { test, expect, Locator, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O199. Synthetic emulator data. A person must be able to read their own money
// figure, so a stat tile must never cut one off with dots.
const pad = (n: number) => String(n).padStart(2, '0');
const today = () => {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

async function tiles(page: Page) {
    return page.locator('main .grid.grid-cols-2 h3').evaluateAll(nodes => nodes.map(node => ({
        text: (node.textContent ?? '').trim(),
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
        // Width alone would let a fix that splits the number onto lines pass.
        numberFitsOneLine: (() => {
            if (!node.textContent?.includes('$')) return true;
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(node).lineHeight);
        })(),
    })));
}

for (const viewport of [{ width: 1536, height: 864 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 768, height: 1024 }, { width: 375, height: 812 }]) {
    test(`Expenses tiles show the whole figure at ${viewport.width} wide (BL-O199)`, async ({ page, request }) => {
        test.setTimeout(90_000);
        await signUp(page, `o199-${viewport.width}`);
        const data = await financeEmulator(page, request);
        await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 123456.78 });
        await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 12345.67, rate: 22.99, minPayment: 35, dueDate: 12 });
        await data.set('transactions/t1', { id: 't1', description: 'Big shop', amount: 12345.67, type: 'expense', category: 'Food', date: today() });
        await page.setViewportSize(viewport);
        await page.goto('/#/expenses');
        await page.reload();
        await expect(page.getByText('Safe to Spend', { exact: false }).first()).toBeVisible({ timeout: 20000 });
        await expect(page.locator('main .grid.grid-cols-2 h3').first()).toBeVisible();
        await page.waitForTimeout(1500);
        await expect(page.locator('main .grid.grid-cols-2 h3')).toHaveText([
            '$123,421.78', '$12,345.67', '$12,346', 'No budget set',
        ], { timeout: 20000 });
        const measured = await tiles(page);
        console.log(`AT ${viewport.width}: ${JSON.stringify(measured)}`);
        await page.screenshot({ path: `audit_evidence/BL-O199/expenses-${viewport.width}.png`, fullPage: false });
        expect(measured.length).toBeGreaterThanOrEqual(4);
        expect(measured.filter(tile => tile.scrollWidth > tile.clientWidth)).toEqual([]);
        expect(measured.every(tile => tile.numberFitsOneLine)).toBe(true);
    });

    for (const scenario of [
        { name: 'million', cash: 1234567.89, limit: 2469135.78, safe: '$1,234,567.89', remaining: '$1,234,567.89' },
        { name: 'negative', cash: -1234567.89, limit: 0, safe: '-$1,234,567.89', remaining: '-$1,234,567.89' },
    ]) {
        test(`Expenses tiles show the whole ${scenario.name} figure at ${viewport.width} wide (BL-O199)`, async ({ page, request }) => {
            test.setTimeout(90_000);
            await signUp(page, `o199-${scenario.name}-${viewport.width}`);
            const data = await financeEmulator(page, request);
            await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: scenario.cash });
            // Zero minimum isolates the display from Safe-to-Spend reservations.
            await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 1234567.89, rate: 0, minPayment: 0, dueDate: 12 });
            await data.set('transactions/t1', { id: 't1', description: 'Big shop', amount: 1234567.89, type: 'expense', category: 'Food', date: today() });
            await data.set('budgets/food', { id: 'food', category: 'Food', month: today().slice(0, 7), limit: scenario.limit, spent: 0 });
            await page.setViewportSize(viewport);
            await page.goto('/#/expenses');
            await page.reload();
            await expect(page.locator('main .grid.grid-cols-2 h3')).toHaveText([
                scenario.safe, '$1,234,567.89', '$1,234,568', scenario.remaining,
            ], { timeout: 20000 });
            const measured = await tiles(page);
            console.log(`AT ${viewport.width} ${scenario.name}: ${JSON.stringify(measured)}`);
            await page.screenshot({ path: `audit_evidence/BL-O199/expenses-${scenario.name}-${viewport.width}.png`, fullPage: false });
            expect(measured).toHaveLength(4);
            expect(measured.filter(tile => tile.scrollWidth > tile.clientWidth)).toEqual([]);
            expect(measured.every(tile => tile.numberFitsOneLine)).toBe(true);
        });
    }
}

// An input hides what does not fit, so its figure must fit while it is edited.
const inputFit = (input: Locator) => input.evaluate((node: HTMLInputElement) => ({
    value: node.value, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
}));

for (const width of [1536, 1280, 1024, 768, 375]) {
    test(`the budget target shows the whole figure while it is edited at ${width} wide (BL-O199)`, async ({ page, request }) => {
        test.setTimeout(90_000);
        await signUp(page, `o199-budget-${width}`);
        const data = await financeEmulator(page, request);
        const month = today().slice(0, 7);
        await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
        await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 12345.67, spent: 0 });
        await page.setViewportSize({ width, height: 812 });
        await page.goto(`/#/budget?month=${month}`);
        await page.reload();
        const target = page.getByText('$12,345.67', { exact: true }).first();
        await expect(target).toBeVisible({ timeout: 20000 });
        // Pinned to the row's name: the figure itself turns into an input when the editor opens.
        const card = page.getByRole('heading', { name: 'Food', exact: true }).locator('xpath=ancestor::div[contains(@class,"overflow-hidden")][1]');
        const checkRow = async (state: string) => {
            const fits = await card.evaluate(node => {
                const cardBox = node.getBoundingClientRect();
                const progress = node.querySelector('.flex-1.min-w-0');
                const target = node.querySelector('.w-40');
                const targetBox = target!.getBoundingClientRect();
                const leaves = [...node.querySelectorAll('span')].filter(el => el.textContent?.includes('$'));
                const moneyRects = leaves.map(el => {
                    const range = document.createRange(); range.selectNodeContents(el);
                    return { text: el.textContent, rects: [...range.getClientRects()] };
                });
                const outside = leaves.filter(el => {
                    const range = document.createRange(); range.selectNodeContents(el);
                    return [...range.getClientRects()].some(rect => rect.left < cardBox.left || rect.right > cardBox.right);
                }).map(el => el.textContent);
                const collisions = moneyRects.flatMap((a, i) => moneyRects.slice(i + 1).filter(b =>
                    a.rects.some(x => b.rects.some(y => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 0.5
                        && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 0.5)))
                    .map(b => [a.text, b.text]));
                const targetOverflow = [...target!.querySelectorAll('span, input')].some(el => {
                    const box = el.getBoundingClientRect();
                    return box.left < targetBox.left || box.right > targetBox.right;
                });
                const progressBox = progress!.getBoundingClientRect();
                const overlaps = progressBox.left < targetBox.right && targetBox.left < progressBox.right
                    && progressBox.top < targetBox.bottom && targetBox.top < progressBox.bottom;
                return { outside, collisions, targetOverflow, overlaps, cardWidth: cardBox.width, progressWidth: progressBox.width, targetWidth: targetBox.width };
            });
            console.log(`CENTS ROW ${width} ${state}: ${JSON.stringify(fits)}`);
            expect(fits.outside).toEqual([]); expect(fits.overlaps).toBe(false);
            expect(fits.collisions).toEqual([]); expect(fits.targetOverflow).toBe(false);
        };
        await checkRow('closed');
        await page.getByText('$12,345.67', { exact: true }).first().click();
        const input = page.locator('input[type="number"]').first();
        await expect(input).toHaveValue('12345.67', { timeout: 10000 });
        const fit = await inputFit(input);
        await checkRow('open');
        console.log(`EDITOR budget ${width}: ${JSON.stringify(fit)}`);
        // The open editor must not cover the progress figures beside it.
        const editorBox = await input.locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]').boundingBox();
        const leftBox = await page.getByText('$12,345.67 left', { exact: true }).first().boundingBox();
        const badgeBox = await page.getByText('On Track', { exact: false }).first().boundingBox();
        console.log(`EDITOR boxes ${width}: ${JSON.stringify({ editorBox, leftBox, badgeBox })}`);
        for (const box of [leftBox, badgeBox]) {
            const overlaps = !!box && !!editorBox && box.x < editorBox.x + editorBox.width && editorBox.x < box.x + box.width
                && box.y < editorBox.y + editorBox.height && editorBox.y < box.y + box.height;
            expect(overlaps).toBe(false);
        }
        await page.screenshot({ path: `audit_evidence/BL-O199/budget-editor-${width}.png` });
        expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
    });

    test(`the debt target shows the whole figure while it is edited at ${width} wide (BL-O199)`, async ({ page, request }) => {
        test.setTimeout(90_000);
        await signUp(page, `o199-debt-${width}`);
        const data = await financeEmulator(page, request);
        await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 20000, rate: 22.99, minPayment: 35, dueDate: 12, targetPayment: 12345.67 });
        await page.setViewportSize({ width, height: 812 });
        await page.goto('/#/debt');
        await page.reload();
        await page.getByRole('button', { name: 'Debt options for Visa Rewards' }).first().click({ timeout: 20000 });
        await page.getByRole('button', { name: /Adjust Target/ }).click();
        const input = page.getByRole('spinbutton', { name: 'Monthly target', exact: true });
        await expect(input).toHaveValue('12345.67', { timeout: 10000 });
        const fit = await inputFit(input);
        console.log(`EDITOR debt ${width}: ${JSON.stringify(fit)}`);
        await page.screenshot({ path: `audit_evidence/BL-O199/debt-editor-${width}.png` });
        expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
    });
}

test('Expenses tiles show ordinary figures on the smallest phone, 320 wide (BL-O199)', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'o199-320');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 123456.78 });
    await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 12345.67, rate: 22.99, minPayment: 35, dueDate: 12 });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.locator('main .grid.grid-cols-2 h3').first()).toHaveText('$123,421.78', { timeout: 20000 });
    const measured = await tiles(page);
    console.log(`AT 320: ${JSON.stringify(measured)}`);
    expect(measured.filter(tile => tile.scrollWidth > tile.clientWidth)).toEqual([]);
});

for (const width of [1536, 1280, 1024, 768]) {
    for (const limit of [12345, 1234567]) {
        test(`a budget row keeps its target inside the card at ${width} wide with $${limit} (BL-O199)`, async ({ page, request }) => {
            test.setTimeout(90_000);
            await signUp(page, `o199-row-${width}-${limit}`);
            const data = await financeEmulator(page, request);
            const month = today().slice(0, 7);
            await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
            await data.set('budgets/food', { id: 'food', category: 'Food', month, limit, spent: limit });
            await page.setViewportSize({ width, height: 812 });
            await page.goto(`/#/budget?month=${month}`);
            await page.reload();
            const section = page.getByText('Target', { exact: false }).first().locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
            await expect(section).toBeVisible({ timeout: 20000 });
            const card = section.locator('xpath=ancestor::div[contains(@class,"overflow-hidden")][1]');
            const inside = async (label: string) => {
                const [right, box] = [await section.boundingBox(), await card.boundingBox()];
                console.log(`ROW ${width} ${limit} ${label}: section ends ${right!.x + right!.width}, card ends ${box!.x + box!.width}`);
                expect(right!.x + right!.width).toBeLessThanOrEqual(box!.x + box!.width);
                expect(right!.x).toBeGreaterThanOrEqual(box!.x);
            };
            await inside('closed');
            await page.screenshot({ path: `audit_evidence/BL-O199/budget-row-${width}-${limit}.png` });
            await section.click();
            await expect(section.locator('input[type="number"]')).toBeVisible();
            await inside('open');
            await page.screenshot({ path: `audit_evidence/BL-O199/budget-row-${width}-${limit}-open.png` });
        });
    }
}
