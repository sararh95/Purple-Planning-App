import { defineConfig } from 'vitest/config';

// Unit tests only — Playwright owns tests/**/*.spec.ts (run via test:e2e).
export default defineConfig({
    test: {
        include: ['src/**/*.test.{ts,tsx}']
    }
});
