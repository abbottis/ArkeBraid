import { createI18n } from '@arkebraid/i18n';
import type { MfaStatusResponse } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from './api.js';
import { AccountSecurity } from './AccountSecurity.js';

const i18n = await createI18n('en');

// The static render never issues a request; the supplied initial value is enough.
const api = {} as ApiClient;

const disabled: MfaStatusResponse = {
  enabled: false,
  verified_at: null,
  remaining_recovery_codes: 0,
  oidc_linked: false,
  oidc_configured: false,
};

const enabled: MfaStatusResponse = {
  enabled: true,
  verified_at: '2026-01-01T00:00:00.000Z',
  remaining_recovery_codes: 8,
  oidc_linked: true,
  oidc_configured: true,
};

function render(initial: MfaStatusResponse) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <AccountSecurity api={api} initial={initial} />
    </I18nextProvider>,
  );
}

describe('account security', () => {
  it('offers TOTP enrollment when multi-factor authentication is disabled', () => {
    const markup = render(disabled);
    expect(markup).toContain('mfa-enroll-start');
    expect(markup).toContain('Disabled');
    expect(markup).not.toContain('mfa-disable-code');
    expect(markup).not.toContain('mfa-recovery-codes');
    expect(markup).toContain('No SSO identity linked');
    expect(markup).not.toContain('oidc-unlink');
  });

  it('shows the recovery count and SSO unlink for enabled MFA with OIDC', () => {
    const markup = render(enabled);
    expect(markup).toContain('Enabled');
    expect(markup).toContain('Remaining recovery codes: 8');
    expect(markup).toContain('mfa-disable-code');
    expect(markup).toContain('oidc-unlink');
    expect(markup).toContain('Single sign-on linked');
    expect(markup).not.toContain('mfa-enroll-start');
  });
});
