import { createI18n } from '@arkebraid/i18n';
import type { WorkspaceUserListResponse } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from './api.js';
import { WorkspaceUsers } from './WorkspaceUsers.js';

const i18n = await createI18n('en');

const ownerId = '11111111-1111-4111-8111-111111111111';
const memberId = '22222222-2222-4222-8222-222222222222';
const invitationId = '33333333-3333-4333-8333-333333333333';
const projectId = '44444444-4444-4444-8444-444444444444';

// The static render never issues a request; the supplied initial value is enough.
const api = {} as ApiClient;

const initial: WorkspaceUserListResponse = {
  users: [
    {
      principal_id: ownerId,
      display_name: 'Owner One',
      status: 'active',
      workspace_role: 'owner',
      login: 'owner',
      project_count: 3,
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      principal_id: memberId,
      display_name: 'Member Two',
      status: 'active',
      workspace_role: 'member',
      login: 'member',
      project_count: 2,
      created_at: '2026-01-02T00:00:00.000Z',
    },
  ],
  invitations: [
    {
      id: invitationId,
      login: 'pending',
      display_name: 'Pending Three',
      project_id: projectId,
      project_role: 'viewer',
      state: 'pending',
      expires_at: '2026-01-08T00:00:00.000Z',
      accepted_at: null,
      revoked_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
    },
  ],
  returned: 2,
};

function render() {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <WorkspaceUsers api={api} initial={initial} />
    </I18nextProvider>,
  );
}

describe('workspace users', () => {
  it('renders users, invitations, role and status labels', () => {
    const markup = render();
    expect(markup).toContain(`workspace-user-row-${ownerId}`);
    expect(markup).toContain(`workspace-user-row-${memberId}`);
    expect(markup).toContain(`workspace-invitation-row-${invitationId}`);
    expect(markup).toContain('Owner One');
    expect(markup).toContain('Member Two');
    expect(markup).toContain('Pending Three');
    expect(markup).toContain('Owner');
    expect(markup).toContain('Member');
    expect(markup).toContain('Active');
    expect(markup).toContain('Pending');
  });

  it('offers the inline disable confirmation only to active members', () => {
    const markup = render();
    expect(markup).toContain(`workspace-user-disable-${memberId}`);
    expect(markup).not.toContain(`workspace-user-disable-${ownerId}`);
    expect(markup).toContain(`workspace-invitation-revoke-${invitationId}`);
  });
});
