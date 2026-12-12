import { test, expect } from '@playwright/test';

test('Safe Mode Verification (Locking Closed Months)', async ({ page }) => {
    console.log('--- STARTING SAFE MODE TEST ---');

    // 1. Navigate and Login
    console.log('Navigating to root...');
    await page.goto('http://localhost:3000/');

    try {
        console.log('Checking for existing session...');
        await expect(page).toHaveURL(/.*dashboard/, { timeout: 3000 });
        console.log('Already logged in!');
    } catch {
        console.log('Logging in...');
        await expect(page.getByPlaceholder('name@example.com')).toBeVisible({ timeout: 5000 });
        await page.getByPlaceholder('name@example.com').fill('test@example.com');
        await page.getByPlaceholder('••••••••').fill('password123');
        await page.locator('button[type="submit"]').click();
        console.log('Waiting for Dashboard...');
        await expect(page).toHaveURL(/.*dashboard/, { timeout: 20000 });
    }

    // 2. Open Planning
    console.log('Navigating to Planning...');
    await page.goto('http://localhost:3000/planning');

    // Make sure we are in a month that we can close (e.g. Current Month or Previous)
    // To be safe, let's navigate to the previous month.
    await page.locator('button:has-text("chevron_left")').first().click();
    await page.waitForTimeout(1000);

    // 3. Initiate Close Month
    console.log('Closing Month...');
    await expect(page.getByText('Close Month')).toBeVisible({ timeout: 15000 });
    await page.getByText('Close Month').click();

    // Run through wizard quickly
    await page.getByRole('button', { name: 'Next' }).click(); // Step 1: Recon
    await page.getByRole('button', { name: 'Next' }).click(); // Step 2: Income

    // Step 3: Variance - Select any action to proceed
    const actionButton = page.locator('.space-y-2 button, .grid button').first();
    await actionButton.click();
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 4: Confirm
    await page.getByRole('button', { name: 'Confirm & Close Month' }).click();

    // Verify Wizard closed
    await expect(page.getByRole('heading', { name: /Closing/i })).not.toBeVisible();

    // 4. VERIFY LOCK BADGE
    console.log('Verifying "Locked" Badge...');
    // We are still on the closed month
    await expect(page.getByText('Locked')).toBeVisible({ timeout: 5000 });
    // And lock icon
    await expect(page.locator('.material-symbols-outlined:has-text("lock")')).toBeVisible();

    // 5. NAVIGATE TO EXPENSES (TRANSACTIONS)
    console.log('Navigating to Transaction List...');
    await page.goto('http://localhost:3000/expenses');

    // Switch to Monthly View and Select the previous month
    // (Assuming Default is Monthly, we need to go back one month)
    await page.locator('button:has-text("chevron_down")').first().click(); // Previous month
    await page.waitForTimeout(1000);

    // 6. VERIFY EDIT/DELETE ACTIONS ARE GONE/LOCKED
    console.log('Checking Transaction Actions...');
    // Find a transaction row
    const moreMenu = page.locator('button:has(.material-symbols-outlined:has-text("more_vertical"))').first();
    if (await moreMenu.isVisible()) {
        await moreMenu.click();
        // Option 1: Edit/Delete buttons are replaced by "Locked" text
        const lockedText = page.getByText('Locked');
        const editText = page.getByText('Edit').first();
        const deleteText = page.getByText('Delete').first();

        await expect(lockedText).toBeVisible();
        await expect(editText).not.toBeVisible();
        await expect(deleteText).not.toBeVisible();
    } else {
        console.log("No transactions found to check lock status. Skipping row check.");
    }

    // 7. VERIFY ADD EXPENSE BLOCK
    console.log('Verifying Add Expense Block...');
    await page.getByText('Add Expense').click();

    // Select the Locked Date
    // We need to calculate the date string for "Last Month"
    const today = new Date();
    const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 15); // Middle of last month
    const dateStr = lastMonth.toISOString().split('T')[0];

    await page.locator('input[type="date"]').fill(dateStr);

    // Expect Warning
    await expect(page.getByText('Month Locked')).toBeVisible();
    await expect(page.getByText('You cannot edit records in a closed month.')).toBeVisible();

    // Expect Save Disabled
    const saveButton = page.getByRole('button', { name: 'Add Expense' });
    await expect(saveButton).toBeDisabled();

    console.log('--- TEST PASSED: Safe Mode Verified ---');
});
