import { test, expect } from '@playwright/test';

test('Month-End Wizard Close Flow (Verify Data)', async ({ page }) => {
    console.log('--- STARTING DATA VERIFICATION TEST ---');

    // 1. Navigate and Login
    console.log('Navigating to root...');
    await page.goto('http://localhost:3000/');

    try {
        console.log('Checking for existing session...');
        await expect(page).toHaveURL(/.*dashboard/, { timeout: 3000 });
        console.log('Already logged in!');
    } catch {
        console.log('Logging in...');
        await expect(page.getByText('Email address')).toBeVisible({ timeout: 5000 });
        await page.getByPlaceholder('name@example.com').fill('test@example.com');
        await page.getByPlaceholder('••••••••').fill('password123');
        await page.locator('button[type="submit"]').click();
        console.log('Waiting for Dashboard...');
        await expect(page).toHaveURL(/.*dashboard/, { timeout: 20000 });
    }

    // 2. Open Planning
    console.log('Navigating to Planning...');
    await page.goto('http://localhost:3000/planning');

    // 3. Open Wizard
    console.log('Waiting for Month End button...');
    const monthEndBtn = page.locator('button', { hasText: /Close Month|Prepare Month End|Resume Month End/ });
    await expect(monthEndBtn).toBeVisible({ timeout: 15000 });
    const initialBtnText = await monthEndBtn.innerText();
    console.log(`Initial Button Text: ${initialBtnText}`);
    await monthEndBtn.click();

    // 4. Wizard Steps
    console.log('Verifying Wizard Open...');
    await expect(page.getByRole('heading', { name: /Closing|Preparing/i })).toBeVisible();

    // --- TEST DRAFT SAVE ---
    console.log('Testing Save Draft...');
    await page.getByRole('button', { name: 'Save Draft' }).click();
    await expect(page.getByText('Draft saved!')).toBeVisible();
    // Close using the X button to simulate leaving and coming back
    await page.locator('.material-symbols-outlined:has-text("close")').last().click();

    // Verify Resume Button
    console.log('Verifying Resume State...');
    await expect(page.getByText('Resume Month End')).toBeVisible();
    await page.getByText('Resume Month End').click();
    console.log('Resumed Wizard.');

    // Step 1: Reconciliation (Should be preserved or reset? Draft preserves state?)
    // Actually our Draft implementation saves 'status', but wizard state (step) is local state
    // So it resets to Step 1.
    console.log('Step 1: Reconciliation');
    await Promise.race([
        expect(page.getByText('Transactions Need Review')).toBeVisible(),
        expect(page.getByText('All transactions are categorized!')).toBeVisible()
    ]);
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 2: Income Audit
    console.log('Step 2: Income Audit');
    await expect(page.getByText('Income Audit')).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 3: Variance Analysis
    console.log('Step 3: Variance Analysis');
    await expect(page.getByText(/Surplus|Deficit/)).toBeVisible();

    // Select Action
    console.log('Selecting Action...');
    const actionButton = page.locator('.space-y-2 button, .grid button').first();
    // Wait for buttons to be ready
    await expect(actionButton).toBeVisible();
    const actionText = await actionButton.innerText();
    console.log(`Selected Action: ${actionText}`);
    await actionButton.click();

    await page.getByRole('button', { name: 'Next' }).click();

    // Step 4: Confirm
    console.log('Step 4: Confirm');
    await expect(page.getByText('Confirm & Close Month')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm & Close Month' }).click();

    // 5. Verify Success
    console.log('Verifying Wizard Close...');
    await expect(page.getByRole('heading', { name: /Closing|Preparing/i })).not.toBeVisible();

    // 6. Navigate to NEXT Month
    console.log('Navigating to Next Month...');
    await page.locator('button:has-text("chevron_right")').click();
    await page.waitForTimeout(1000);

    // 7. Verify Transaction Exists
    console.log('Checking for Data Entry...');
    try {
        await expect(page.getByText(/Surplus from|Deficit from/)).toBeVisible({ timeout: 10000 });
        console.log('--- TEST PASSED: Data Logic Verified ---');
    } catch (e) {
        console.error('FAILED to find transaction. Configuring for debugging...');
        // Log visible text to help debugging
        const bodyText = await page.locator('body').innerText();
        console.log('Visible Page Text:', bodyText.substring(0, 500));
        throw e;
    }
});
