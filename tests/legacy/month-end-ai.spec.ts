import { test, expect } from '@playwright/test';

test.describe('Month End Wizard - AI & Budget Features', () => {
    test.beforeEach(async ({ page }) => {
        // 1. Clear Data / Reset
        await page.goto('http://localhost:3000/settings');
        await page.getByText('Danger Zone').click();
        await page.on('dialog', dialog => dialog.accept());
        await page.getByRole('button', { name: 'Clear All Data' }).click();
        await page.waitForTimeout(1000);
    });

    test('AI Budget Prep: Should recommend update for overspending', async ({ page }) => {
        // SETUP: Overspending ($600 on $500)
        await page.goto('http://localhost:3000/expenses');
        await page.getByRole('button', { name: 'Add Budget' }).click();
        await page.getByPlaceholder('Category Name').fill('Groceries');
        await page.getByPlaceholder('Monthly Limit').fill('500');
        await page.getByRole('button', { name: 'Save Budget' }).click();

        await page.getByRole('button', { name: 'Add Expense' }).first().click();
        await page.getByPlaceholder('0.00').fill('600');
        await page.getByPlaceholder('Description').fill('Big Run');
        await page.getByRole('combobox').selectOption('Groceries');
        await page.getByRole('button', { name: 'Add Expense' }).click();

        // Start Wizard
        await page.goto('http://localhost:3000/planning');
        await page.getByRole('button', { name: /Close Month|Prepare Month End/ }).click();

        // Navigate to AI Prep (Step 1 -> 2 -> 3 -> 4)
        await page.getByRole('button', { name: 'Next' }).click(); // Reconciliation
        await page.getByRole('button', { name: 'Next' }).click(); // Income

        // Step 3: Financial Health (Deficit of -100)
        // Must select action: Deduct or Cover
        await page.getByRole('button', { name: /Deduct|Cover/ }).first().click();
        await page.getByRole('button', { name: 'Next' }).click(); // Triggers AI

        // Step 4: AI Budget Prep
        await expect(page.getByText('AI Budget Prep')).toBeVisible();

        // Verify Recommendation "Over Budget"
        await expect(page.getByText('Groceries')).toBeVisible();
        const card = page.locator('.bg-\\[var\\(--color-background-main\\]').filter({ hasText: 'Groceries' });
        await expect(card).toContainText('over budget');

        // Click Update
        await card.getByRole('button', { name: 'Update to' }).click();

        // Complete Wizard
        await page.getByRole('button', { name: 'Next' }).click(); // To Summary
        await page.getByRole('button', { name: 'Close Month' }).click();

        await expect(page.getByText('Official Close:')).toBeVisible();
    });

    test('Phantom Surplus: Should create adjustment transaction', async ({ page }) => {
        // SETUP: Underspending ($1000 Budget, $0 Spend) -> $1000 Surplus
        await page.goto('http://localhost:3000/expenses');
        await page.getByRole('button', { name: 'Add Budget' }).click();
        await page.getByPlaceholder('Category Name').fill('Rent');
        await page.getByPlaceholder('Monthly Limit').fill('1000');
        await page.getByRole('button', { name: 'Save Budget' }).click();

        // Start Wizard
        await page.goto('http://localhost:3000/planning');
        await page.getByRole('button', { name: /Close Month|Prepare Month End/ }).click();

        // Navigate to Summary (Step 1 -> 2 -> 3 -> 4 -> 5)
        await page.getByRole('button', { name: 'Next' }).click();
        await page.getByRole('button', { name: 'Next' }).click();

        // Step 3: Financial Health (Surplus of +1000)
        // Must select action: Rollover or Sinking Fund
        await page.getByRole('button', { name: /Rollover|Surplus/ }).first().click();
        await page.getByRole('button', { name: 'Next' }).click(); // To Budget Prep

        await page.getByRole('button', { name: 'Next' }).click(); // Skip Budget Prep -> Summary

        // Verify Reality Check (Should appear because Variance > 0)
        await expect(page.getByText('Reality Check')).toBeVisible();

        // Select "No, it's missing"
        await page.getByRole('button', { name: 'No, it\'s missing' }).click();

        // Verify Status Text update
        await expect(page.getByText('Phantom Adjustment (Reset to Zero)')).toBeVisible();

        // Close
        await page.getByRole('button', { name: 'Close Month' }).click();

        // Verify Transaction Created
        await page.goto('http://localhost:3000/expenses');
        await expect(page.getByText('Phantom Surplus')).toBeVisible();
    });
});
