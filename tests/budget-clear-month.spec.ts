import { expect, test } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('G2 Clear All Allocations deletes only the open non-current month in the Budget URL', async ({ page, request }) => {
    await signUp(page, 'g2-budget-clear');
    const data = await financeEmulator(page, request);
    const { current, selected, monthLabel } = await page.evaluate(() => {
        const now = new Date();
        const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const monthId = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        return {
            current: monthId(now),
            selected: monthId(previous),
            monthLabel: previous.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
        };
    });
    const currentIds = ['current-food', 'current-rent', 'current-fuel'];
    const selectedIds = ['selected-food', 'selected-rent', 'selected-fuel'];
    const defaultId = 'default-gifts';
    const allocation = { limit: 100, spent: 0, type: 'need' };
    for (const id of currentIds) {
        await data.set(`budgets/${id}`, { ...allocation, category: id, month: current });
    }
    for (const id of selectedIds) {
        await data.set(`budgets/${id}`, { ...allocation, category: id, month: selected });
    }
    await data.set(`budgets/${defaultId}`, { ...allocation, category: defaultId });

    await page.goto(`/#/budget?month=${selected}`);
    await expect(page.getByText(monthLabel, { exact: true })).toBeVisible();
    for (const id of selectedIds) {
        await expect(page.getByText(id, { exact: true })).toBeVisible();
    }
    const questions: string[] = [];
    page.on('dialog', async dialog => {
        questions.push(dialog.message());
        await dialog.accept();
    });
    await page.getByRole('button', { name: /\bClear All Allocations$/ }).click();

    expect.soft(questions).toHaveLength(1);
    expect.soft(questions[0]).toContain(monthLabel);
    let remainingIds: string[] = [];
    try {
        await expect.poll(async () => {
            remainingIds = (await data.list('budgets')).map(row => row.id).sort();
            return remainingIds.filter(id => selectedIds.includes(id));
        }).toEqual([]);
    } finally {
        console.log(`G2 (e) ${JSON.stringify({ selected, questions, remainingIds })}`);
    }
    expect(remainingIds).toEqual([...currentIds, defaultId].sort());
});
