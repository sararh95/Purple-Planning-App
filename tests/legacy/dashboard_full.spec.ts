import { test, expect } from '@playwright/test';

test.describe('Dashboard Interconnectedness & UI Tests', () => {

    test('Adding an income on Income page updates Dashboard and Calendar', async ({ page }) => {
        await page.goto('/#/income');
        const uniqueAmountStr = '7777';

        // Handle prompt and alert
        page.on('dialog', async dialog => {
            if (dialog.type() === 'prompt') {
                await dialog.accept(uniqueAmountStr);
            } else if (dialog.type() === 'alert') {
                await dialog.accept();
            }
        });

        await page.getByRole('button', { name: 'Quick Add (Test)' }).click();

        // Final verify on income page
        await expect(page.getByText('7,777')).toBeVisible();

        // 2. Go to Dashboard
        await page.goto('/#/dashboard');

        // 3. Confirm Dashboard Total Income card contains the value
        // Look for the card containing INCOME
        const incomeCard = page.locator('div').filter({ has: page.getByText('INCOME', { exact: false }) });
        await expect(incomeCard.getByText('7,777')).toBeVisible();

        // 4. Confirm Calendar has a dot for today
        const now = new Date();
        const todayDay = now.getDate();

        // Select cell for today
        const todayCell = page.locator('div.group.relative').filter({ hasText: new RegExp(`^${todayDay}$`) }).first();
        await expect(todayCell.locator('div[class*="bg-[#059669]"]')).toBeVisible();

        // Hover to see tooltip
        await todayCell.hover();

        // 5. Verify Tooltip content
        const tooltip = page.locator('div.z-\\[60\\]');
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText('Bonus/Test Income');
        await expect(tooltip).toContainText('7,777');
    });

    test('Deleting a subscription on Subscriptions page removes it from Dashboard', async ({ page }) => {
        await page.goto('/#/dashboard');

        // Wait for upcoming subs widget content
        const subItem = page.locator('div:has-text("Upcoming Subs")').locator('..').locator('div.group.flex.items-center.gap-3').first();
        await expect(subItem).toBeVisible();

        const subName = await subItem.locator('div.text-xs.font-bold').textContent();
        expect(subName).toBeTruthy();
        const trimmedName = subName?.trim() || "";

        // Go to subscriptions and cancel it
        await page.goto('/#/subscriptions');
        page.on('dialog', async dialog => await dialog.accept());

        const subRow = page.locator('div.group.p-5.rounded-2xl').filter({ hasText: trimmedName }).first();
        await subRow.locator('button:has-text("Cancel")').click();

        // Verify gone from Subscriptions
        await expect(subRow).not.toBeVisible();

        // Go back to Dashboard and check it's gone from widget
        await page.goto('/#/dashboard');
        await expect(page.locator('div:has-text("Upcoming Subs")').locator('..').locator(`div:has-text("${trimmedName}")`)).not.toBeVisible();
    });

    test('Debt strategy syncs correctly', async ({ page }) => {
        await page.goto('/#/debt');

        // Set to Snowball
        await page.getByRole('button', { name: 'Snowball' }).click();

        // Verify on Planning Hub
        await page.goto('/#/planning');
        await expect(page.getByText('Snowball Method', { exact: false })).toBeVisible();

        // Set back to Avalanche
        await page.goto('/#/debt');
        await page.getByRole('button', { name: 'Avalanche' }).click();

        // Verify on Planning Hub
        await page.goto('/#/planning');
        await expect(page.getByText('Avalanche Method', { exact: false })).toBeVisible();
    });
});
