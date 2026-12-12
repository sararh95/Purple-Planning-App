import { test, expect } from '@playwright/test';

test.describe('Smoke Tests', () => {

    test('App loads and Dashboard renders', async ({ page }) => {
        // Go to dashboard
        await page.goto('/#/dashboard');

        // Check for "Financial Calendar" which is a main unique component of the Dashboard
        await expect(page.getByText('Financial Calendar')).toBeVisible();

        // Check for "Add Transaction" button
        await expect(page.getByRole('link', { name: 'Add Transaction' })).toBeVisible();
    });

    test('Navigate to Income and chart renders', async ({ page }) => {
        await page.goto('/#/dashboard');
        // Click Income link
        await page.click('a[href="#/income"]');

        // Verify URL
        await expect(page).toHaveURL(/.*#\/income/);

        // Verify Header
        await expect(page.getByRole('heading', { name: 'Income Management' })).toBeVisible();

        // Check for specific Income elements
        await expect(page.getByText('Received Income')).toBeVisible();
    });

    test('Add mock entry and confirm UI updates', async ({ page }) => {
        await page.goto('/#/income');

        // Handle the prompt
        page.on('dialog', async dialog => {
            await dialog.accept('12345'); // Enter a unique amount
        });

        // Click "Quick Add (Test)"
        await page.getByRole('button', { name: 'Quick Add (Test)' }).click();

        // Verify the new entry appears in the list
        await expect(page.getByText('12,345')).toBeVisible();
    });

});
