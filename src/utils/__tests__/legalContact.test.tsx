import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivacyPolicy, TermsOfService } from '../../pages/Legal';

const contactEmail = 'owner@example.com';
const fallback = 'Questions or requests: contact the app owner.';

afterEach(() => {
    vi.unstubAllEnvs();
});

describe.each([
    { page: 'Privacy Policy', Page: PrivacyPolicy },
    { page: 'Terms of Service', Page: TermsOfService },
])('$page contact', ({ page, Page }) => {
    it.each([
        { setting: 'configured', email: contactEmail },
        { setting: 'empty', email: '' },
        { setting: 'missing', email: undefined },
    ])('handles a $setting contact email', ({ setting, email }) => {
        vi.stubEnv('VITE_CONTACT_EMAIL', email);
        const html = renderToStaticMarkup(
            <MemoryRouter>
                <Page />
            </MemoryRouter>,
        );

        const links = [...html.matchAll(/href="mailto:([^"]*)"/g)];
        const passed = email
            ? links.length === 1 && links[0][1] === contactEmail
            : !html.includes('mailto:') && html.includes(fallback);

        console.info(`${passed ? 'PASS' : 'FAIL'} ${page}: ${setting} contact email`);
        expect(passed, email ? 'one link to the configured address' : 'fallback text without a mailto link')
            .toBe(true);
    });
});
