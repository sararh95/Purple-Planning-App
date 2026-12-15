import { expect, Page } from '@playwright/test';
import { createEmulatorAccount } from './finance-emulator';

/**
 * Shared setup for the BNPL specs. Extracted when the third spec needed the
 * same two helpers — no assertions live here, only the steps that get a test to
 * the state it wants to make claims about.
 */

/**
 * The 1st of the current month, so a bi-weekly schedule puts several
 * installments inside the month the Dashboard is showing, whatever day this
 * happens to run.
 */
export const firstOfThisMonth = (): string => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
};

/** A throwaway account per test — the emulator state is shared between them. */
export const signUp = async (page: Page, prefix = 'bnpl') => {
    const email = `${prefix}-${Date.now()}@example.com`;
    const password = 'bnpl-test-pw-123';
    await page.goto('/');
    await createEmulatorAccount(page, email, password);
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
};

/**
 * Create a BNPL provider with one plan on it, from `/#/debt`.
 *
 * The schedule regenerates from the amount and start date, so this waits for the
 * four rows to settle before saving — without that the plan can be written
 * mid-regeneration and land with the wrong installment count.
 */
export const createProviderWithPlan = async (
    page: Page,
    provider: string,
    merchant: string,
    total: string
) => {
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill(provider);
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill(merchant);
    await page.getByPlaceholder('499.00').fill(total);
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());
    await expect(page.locator('div.max-h-40 input[type="date"]')).toHaveCount(4);
    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();
    await expect(page.getByText(provider).first()).toBeVisible({ timeout: 15000 });
};
