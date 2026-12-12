
import { test, expect } from '@playwright/test';

test('Soft Lock and Reopen Flow', async ({ page }) => {
    // 1. Navigate to Planning
    console.log('Navigating to Planning...');
    await page.goto('http://localhost:3000/planning');

    // Handle Login if needed
    if (await page.getByPlaceholder('name@example.com').isVisible()) {
        console.log('Logging in...');
        await page.getByPlaceholder('name@example.com').fill('test@example.com');
        await page.getByPlaceholder('••••••••').fill('password123');
        await page.locator('button[type="submit"]').click();
        await expect(page).toHaveURL(/.*dashboard/);
        await page.goto('http://localhost:3000/planning');
    }

    // 2. Close the current month (if not already)
    console.log('Checking for Month End button...');
    await expect(page.locator('button', { hasText: /Close Month|Prepare Month End|Resume Month End/ })).toBeVisible();
    await page.locator('button', { hasText: /Close Month|Prepare Month End|Resume Month End/ }).click();

    // Walk through wizard quickly
    // Step 1
    console.log('Wizard Step 1...');
    await page.getByRole('button', { name: 'Next' }).waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 2
    console.log('Wizard Step 2...');
    await page.getByRole('button', { name: 'Next' }).waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 3 (Variance) - Select Rollover
    console.log('Wizard Step 3...');
    await expect(page.getByText(/Surplus|Deficit/)).toBeVisible();
    // Use more specific selector if possible, or fallback to first button in grid
    await page.locator('.space-y-2 button, .grid button').first().click();
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 4 (Confirm)
    console.log('Confirming Closure...');
    const closeBtn = page.getByRole('button', { name: /Confirm & Close|Update Closure/ });
    await expect(closeBtn).toBeVisible();
    await closeBtn.click();

    // Wait for Close Wizard to vanish
    await expect(page.getByRole('heading', { name: /Closing|Preparing/i })).not.toBeVisible();

    // 3. Verify Soft Lock on Add Expense
    console.log('Verifying Locked Badge...');
    await expect(page.getByText('Locked').first()).toBeVisible({ timeout: 5000 });

    console.log('Navigating to Expenses...');
    await page.goto('http://localhost:3000/expenses');

    console.log('Opening Add Expense Modal...');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();

    // Verify "Month Locked" warning banner is visible
    console.log('Checking for Month Locked banner...');
    await expect(page.getByText('Month Locked')).toBeVisible();

    // Setup dialog listener
    page.once('dialog', async dialog => {
        console.log(`Dialog message: ${dialog.message()}`);
        await dialog.accept();
    });

    console.log('Attempting to Save...');
    await page.getByPlaceholder('Optional notes...').fill('Test Expense');
    // Ensure we fill amount
    await page.locator('input[type="text"]').nth(0).fill('123.45'); // Amount input usually first text input or specific placeholder?
    // Looking at AddExpenseModal, amount has NO placeholder? 
    // It has value={amount}. 
    // Let's use getByPlaceholder if exists or layout.
    // Line 821 in modal: `placeholder="0.00"` was removed?
    // Let's find by type="number" or class.
    // In code: type="number"
    const amountInput = page.locator('input[type="number"]');
    if (await amountInput.count() > 0) {
        await amountInput.fill('123.45');
    } else {
        // Fallback 
        await page.locator('input').first().fill('123.45');
    }

    await page.getByRole('button', { name: /Add Expense|Log Income/ }).click();

    // Verify success by checking modal closure
    await expect(page.getByText('Add Expense').first()).not.toBeVisible();
    console.log('Expense Added despite lock (Soft Lock Verified).');

    // 4. Verify Reopen Flow
    console.log('Navigating back to Planning...');
    await page.goto('http://localhost:3000/planning');

    // Button should say "Review Closed Month"
    console.log('Checking for Review button...');
    await expect(page.getByText('Review Closed Month')).toBeVisible();
    await page.getByText('Review Closed Month').click();

    // Verify Reopen Button exists
    console.log('Checking for Reopen button...');
    await expect(page.getByRole('button', { name: 'Reopen Month' })).toBeVisible();

    // Click Reopen
    await page.getByRole('button', { name: 'Reopen Month' }).click();

    // Verify toast or state change
    await expect(page.getByText('Month reopened!')).toBeVisible();
    console.log('Month Reopened.');

    // Button should now say "Resume Month End" (since status is draft)
    await expect(page.getByText('Resume Month End')).toBeVisible({ timeout: 5000 });
});
