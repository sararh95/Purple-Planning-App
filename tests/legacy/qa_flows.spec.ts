import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = 'https://purple-planning.web.app';
// const BASE_URL = 'http://localhost:3000'; // Localhost toggle

// STATIC Developer Account (Single Source of Truth)
// Credentials come from the environment — never commit real passwords.
// Run with:  QA_PROD=1 QA_EMAIL=... QA_PASS=... npx playwright test tests/qa_flows.spec.ts
const TEST_EMAIL = process.env.QA_EMAIL || '';
const TEST_PASS = process.env.QA_PASS || '';

// Execution Log File
const LOG_FILE = 'qa_execution_log.md';

/**
 * Appends a log entry to the persistent QA Record.
 */
function logExecution(runId: string, scenario: string, status: 'PASS' | 'FAIL', notes: string) {
    const timestamp = new Date().toISOString();
    const logLine = `| ${timestamp} | ${runId} | ${scenario} | **${status}** | ${notes} |\n`;

    try {
        if (!fs.existsSync(LOG_FILE)) {
            const header = `| Timestamp | Run ID | Scenario | Status | Context/Notes |\n|---|---|---|---|---|\n`;
            fs.writeFileSync(LOG_FILE, header + logLine);
        } else {
            fs.appendFileSync(LOG_FILE, logLine);
        }
        console.log(`[QA-LOG] Recorded: ${scenario} -> ${status}`);
    } catch (err) {
        console.error('Failed to write to execution log:', err);
    }
}

test.describe('Production QA - Persistent Data Suite', () => {
    test.skip(process.env.QA_PROD !== '1' || !TEST_EMAIL || !TEST_PASS,
        'Production QA suite is opt-in: set QA_PROD=1, QA_EMAIL, QA_PASS');

    // Unique ID for this specific run
    const RUN_ID = Date.now().toString().slice(-6);

    test.beforeEach(async ({ page, context }) => {
        test.setTimeout(90000); // 1.5 min timeout for safety

        // CRITICAL: Ensure NO personal session leakage.
        await context.clearCookies();
        await context.clearPermissions();
        console.log(`[${RUN_ID}] Session Cleared. Initializing: ${TEST_EMAIL}`);

        try {
            await page.goto(BASE_URL);
            await page.waitForLoadState('networkidle');

            // Check if already on Dashboard
            if (page.url().includes('dashboard')) {
                console.log('Redirected to Dashboard immediately.');
                return;
            }

            // --- AUTHENTICATION FLOW ---
            let loggedIn = false;

            // 1. Attempt Login
            const loginBtn = page.locator('button:has-text("Log In")');
            const emailInput = page.locator('input[type="email"]');

            if (await loginBtn.isVisible() || await emailInput.isVisible()) {
                if (await loginBtn.isVisible() && !await emailInput.isVisible()) {
                    await loginBtn.click();
                }

                await page.fill('input[type="email"]', TEST_EMAIL);
                await page.fill('input[type="password"]', TEST_PASS);
                await page.click('button[type="submit"]');

                try {
                    // Wait for Dashboard OR Onboarding
                    await page.waitForFunction(() => {
                        return window.location.href.includes('dashboard') || window.location.href.includes('onboarding');
                    }, null, { timeout: 10000 });
                    console.log('Login Successful!');
                    loggedIn = true;
                } catch (e) {
                    console.log('Login timed out. Checking if registration is needed...');
                }
            }

            // 2. Register Failover
            if (!loggedIn) {
                console.log('Checking for Registration need...');
                const errorVisible = await page.isVisible('text=User not found') || await page.isVisible('text=Invalid email');

                if (errorVisible || await page.isVisible('button:has-text("Create Account")') || await page.isVisible('text=Sign Up')) {
                    console.log('Proceeding to Registration...');

                    if (await page.isVisible('text=Sign Up')) await page.click('text=Sign Up');
                    else if (await page.isVisible('text=Create Account')) await page.click('text=Create Account');
                    else {
                        await page.goto(BASE_URL);
                        if (await page.isVisible('button:has-text("Create Account")')) await page.click('button:has-text("Create Account")');
                    }

                    await page.fill('input[type="email"]', TEST_EMAIL);
                    await page.fill('input[type="password"]', TEST_PASS);
                    await page.click('button[type="submit"]');

                    await page.waitForFunction(() => {
                        return window.location.href.includes('dashboard') || window.location.href.includes('onboarding');
                    }, null, { timeout: 30000 });
                }
            }

            // --- ONBOARDING HANDLING ---
            if (page.url().includes('onboarding') || await page.isVisible('text=Let\'s get to know you')) {
                console.log('Onboarding Detected. Starting Safe Script...');

                // Step 1: Name
                const nameInput = page.locator('input[placeholder="e.g. Alex"]');
                if (await nameInput.isVisible()) {
                    await nameInput.fill('QA Automation');
                    await page.click('button:has-text("Next Step")');
                    await page.waitForTimeout(1000);
                }

                // Step 2: Accounts (SEEDING)
                console.log('Step 2: Account Seeding...');
                // We use getByPlaceholder for better reliability
                if (await page.getByPlaceholder('e.g. Chase Sapphire').isVisible() || await page.isVisible('text=Add your Accounts')) {

                    await page.getByPlaceholder('e.g. Chase Sapphire').fill('Main Checking');
                    await page.getByPlaceholder('0.00').fill('5000');

                    // Explicitly click Add
                    await page.getByRole('button', { name: 'Add Account' }).click();

                    // Wait for the list to update 
                    await expect(page.locator('text=Main Checking')).toBeVisible({ timeout: 5000 });
                    console.log(' -> Account "Main Checking" added to list.');

                    // Click Continue
                    await page.getByRole('button', { name: /Continue/ }).click();

                } else if (await page.isVisible('button:has-text("Skip for now")')) {
                    // Should only hit if "Add your Accounts" text missing but skip execution exists
                    await page.click('button:has-text("Skip for now")');
                }

                // Step 3: Goals
                console.log('Step 3: Goals...');
                if (await page.isVisible('text=Build Wealth')) {
                    await page.click('text=Build Wealth');
                    await page.click('button:has-text("Set Goal & Continue")');
                    await page.waitForTimeout(1000);
                }

                // Step 4: Success
                console.log('Step 4: Completion...');
                if (await page.isVisible('button:has-text("Go to Dashboard")')) {
                    await page.click('button:has-text("Go to Dashboard")');
                    await page.waitForURL('**/dashboard', { timeout: 30000 });
                    console.log('Onboarding Finalized.');
                }
            }

            // --- POST-LOGIN CHECK ---
            await page.waitForURL('**/dashboard', { timeout: 30000 });
            console.log('On Dashboard. Verifying "Main Checking"...');

            const hasChecking = await page.isVisible('text=Main Checking');
            if (!hasChecking) {
                console.log('Main Checking missing. Creating via Modal...');
                // Open Modal
                await page.click('button:has-text("Manage Accounts")');

                // Ensure Modal Open
                await expect(page.locator('text=Add Account').first()).toBeVisible();

                if (await page.isVisible('button:has-text("Add Account")')) {
                    await page.click('button:has-text("Add Account")'); // Switches to Form view? checking Onboarding logic vs Modal logic

                    await page.fill('input[placeholder="e.g. Chase Sapphire"]', 'Main Checking');
                    await page.fill('input[placeholder="0.00"]', '5000');
                    await page.click('button:has-text("Save Account")'); // Modal usually says "Save" vs Onboarding "Add"
                }

                await page.keyboard.press('Escape');
                await page.reload();
            }

            console.log('Session Fully Ready.');

        } catch (e) {
            console.error('BEFORE EACH FAILURE:', e);
            // SNAPSHOT
            const shotPath = `test-results/BeforeEach-FAIL-${RUN_ID}.png`;
            await page.screenshot({ path: shotPath, fullPage: true });
            console.log(`Saved screenshot to: ${shotPath}`);
            const text = await page.locator('body').innerText();
            console.log('BODY TEXT START:', text.substring(0, 500));
            console.log('BODY TEXT END:', text.substring(text.length - 500));
            throw e;
        }
    });

    // --- SCENARIO A ---
    test('Scenario A: BNPL "Happy Path"', async ({ page }) => {
        const PROVIDER_NAME = `Peloton ${RUN_ID}`;
        const ITEM_NAME = `Bike ${RUN_ID}`;
        console.log(`Scenario A: ${PROVIDER_NAME}`);

        try {
            await page.click('a[href="#/debt"]');
            await page.waitForTimeout(1000);

            if (await page.isVisible('button:has-text("Add Debt")')) {
                await page.click('button:has-text("Add Debt")');
            } else {
                await page.click('text=Add Debt');
            }

            await page.click('text=Buy Now Pay Later');
            await page.fill('input[placeholder*="Affirm"]', PROVIDER_NAME);
            await page.click('button:has-text("Create Provider")');
            await page.fill('input[placeholder*="Amazon"]', ITEM_NAME);
            await page.fill('input[placeholder="499.00"]', '1200');
            await page.fill('input[type="number"][value="4"]', '12');
            await page.click('button:has-text("Add Plan")');

            console.log('Debt Created. Waiting for Trigger...');
            await page.waitForTimeout(10000); // 10s cold start safety

            await page.reload();
            await page.waitForURL('**/debt');
            await expect(page.locator(`text=${PROVIDER_NAME}`)).toBeVisible();

            await page.click('a[href="#/expenses"]');
            await page.click('button:has-text("Add Expense")');
            await page.fill('input[placeholder="What was this for?"]', `Payment for ${ITEM_NAME}`);
            await page.fill('input[placeholder="0.00"]', '100');

            if (await page.isVisible('text=Link to Debt')) await page.click('text=Link to Debt');
            await page.click(`div[role="dialog"] >> text=${PROVIDER_NAME}`);
            await page.click(`text=${ITEM_NAME}`);
            await page.click('button:has-text("Add Expense")');

            console.log('Transaction Created. Waiting for Trigger...');
            await page.waitForTimeout(10000);

            await page.goto(BASE_URL + '/#/debt');
            await page.reload();

            // Check
            const balanceText = await page.locator('text=$1,100').first().isVisible();
            if (!balanceText) throw new Error('Balance did not update to $1,100');

            logExecution(RUN_ID, 'Scenario A', 'PASS', `Success: ${PROVIDER_NAME}`);

        } catch (error) {
            console.error('Scenario A Failed:', error);
            logExecution(RUN_ID, 'Scenario A', 'FAIL', (error as Error).message);
            await page.screenshot({ path: `test-results/A-${RUN_ID}-FAIL.png` });
            throw error;
        }
    });

    // --- SCENARIO B ---
    test('Scenario B: Standard Debt', async ({ page }) => {
        const DEBT_NAME = `Visa ${RUN_ID}`;
        console.log(`Scenario B: ${DEBT_NAME}`);

        try {
            await page.click('a[href="#/debt"]');
            await page.waitForTimeout(1000);
            if (await page.isVisible('button:has-text("Add Debt")')) await page.click('button:has-text("Add Debt")');
            else await page.click('text=Add Debt');

            await page.click('text=Credit Card');
            await page.fill('input[placeholder*="Chase"]', DEBT_NAME);
            await page.fill('input[placeholder="0.00"]', '500');
            await page.fill('input[placeholder="24.99"]', '20');
            await page.click('button:has-text("Add Credit Card")');

            await page.waitForTimeout(5000);

            await page.click('a[href="#/expenses"]');
            await page.click('button:has-text("Add Expense")');
            await page.fill('input[placeholder="What was this for?"]', `${DEBT_NAME} Payment`);
            await page.fill('input[placeholder="0.00"]', '100');

            await page.click('text=Link to Debt');
            await page.click(`text=${DEBT_NAME}`);
            await page.click('button:has-text("Add Expense")');

            await page.waitForTimeout(5000);
            await page.goto(BASE_URL + '/#/debt');
            await page.reload();

            await expect(page.locator('text=$400').first()).toBeVisible();
            logExecution(RUN_ID, 'Scenario B', 'PASS', `Success: ${DEBT_NAME}`);

        } catch (error) {
            console.error('Scenario B Failed:', error);
            logExecution(RUN_ID, 'Scenario B', 'FAIL', (error as Error).message);
            await page.screenshot({ path: `test-results/B-${RUN_ID}-FAIL.png` });
            throw error;
        }
    });
});
