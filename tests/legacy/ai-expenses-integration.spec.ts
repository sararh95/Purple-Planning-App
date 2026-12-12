import { test, expect } from '@playwright/test';

test.describe('AI Auto-Categorization & Month Separation', () => {

    const BASE_URL = 'http://localhost:3000';

    // --- HELPER: Login/Register ---
    const login = async (page: any) => {
        // Go to root
        await page.goto(BASE_URL);

        // If we are already redirected to dashboard or expenses, we are good
        if (page.url().includes('dashboard') || page.url().includes('expenses')) return;

        // If on Login page
        // Wait for page load
        await page.waitForTimeout(1000);

        if (await page.isVisible('text=Create Account')) {
            // Create a new account to ensure fresh state
            // We need to click "Create Account" toggle if "Log In" is active.
            // Check if "Log In" button (toggle) is active?
            // The toggle text is "Create Account".
            await page.click('text=Create Account');

            const email = `test.user.${Date.now()}@example.com`;
            await page.fill('input[type="email"]', email);
            await page.fill('input[type="password"]', 'password123');
            await page.click('button[type="submit"]');

            // Wait for navigation
            await page.waitForTimeout(3000);
        }
    };

    // --- MONTH SEPARATION CHECK ---
    test('Budgets should be separated by month', async ({ page }) => {
        // Set viewport to ensure buttons are visible (lg breakpoint)
        await page.setViewportSize({ width: 1280, height: 800 });

        await login(page);

        // 1. Go to Budget (Manage Budgets) to create one
        await page.goto(`${BASE_URL}/#/budget`); // Using HashRouter logic if applicable, simple goto often handles it.
        // App uses HashRouter? App.tsx says <HashRouter>
        // So urls are /#/budget

        // WIZARD NAVIGATION:
        // Step 1: Strategy
        if (await page.isVisible('text=Choose Your Budgeting Strategy')) {
            await page.click('text=Zero-Based Budgeting');
        }

        // Step 2: Income
        if (await page.isVisible('text=Lock in your income')) {
            await page.click('button:has-text("Continue to Expenses")');
        } else if (await page.isVisible('button:has-text("Continue to Expenses")')) {
            await page.click('button:has-text("Continue to Expenses")');
        }

        // Step 3: Allocation - NOW we can Add Category
        // Wait for it
        await page.waitForSelector('button:has-text("Add Category")', { timeout: 10000 });
        await page.click('button:has-text("Add Category")');

        const testName = `JanBudget_${Date.now()}`;
        await page.fill('input[placeholder*="Groceries"]', testName);
        await page.fill('input[placeholder="0.00"]', '1000');
        await page.click('button:has-text("Add Budget")'); // In Modal

        // Verify it exists in THIS month
        await expect(page.locator(`text=${testName}`)).toBeVisible();

        // 3. Switch Month to Next Month
        await page.click('span:text("chevron_right")');

        await page.waitForTimeout(1000);

        // 4. Verify it DOES NOT exist 
        await expect(page.locator(`text=${testName}`)).not.toBeVisible();

        // 5. Switch back
        await page.click('span:text("chevron_left")');
        await expect(page.locator(`text=${testName}`)).toBeVisible();
    });

    // --- AI CATEGORIZATION CHECK ---
    test('Auto-Categorize button flow', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });

        await login(page);

        await page.goto(`${BASE_URL}/#/expenses`);

        // 1. Click "Simulate Import" (New Dev Tool)
        // Wait for button to be visible (ensure page loaded)
        await page.waitForSelector('button[title="Dev: Simulate Import"]');
        await page.click('button[title="Dev: Simulate Import"]');

        // Check for success toast
        await expect(page.locator('text=Simulated imported transactions!')).toBeVisible({ timeout: 5000 });

        // 2. Verify Button Appears
        const aiButton = page.locator('button:has-text("Auto-Categorize")');
        await expect(aiButton).toBeVisible();
        await expect(aiButton).toContainText('Auto-Categorize');

        // 3. Click it
        await page.click('button:has-text("Auto-Categorize")');

        // 4. Modal Appears and shows suggestions
        await expect(page.locator('text=AI Categorization')).toBeVisible();
        await expect(page.locator('text=Uber Ride')).toBeVisible();

        // 5. Apply
        await page.click('button:has-text("Apply")');

        // 6. Modal Closes
        await expect(page.locator('text=AI Categorization')).not.toBeVisible();
        await expect(aiButton).not.toBeVisible();

        // 7. Verify Transaction Updated
        await expect(page.locator('text=Uber Ride')).toBeVisible();

        // 8. Verify New Vendors
        await expect(page.locator('div:has-text("Raising Canes")').first()).toContainText('Dining Out');
        await expect(page.locator('div:has-text("SCU Clinic")').first()).toContainText('Health');
    });
});
