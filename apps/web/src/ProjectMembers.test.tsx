import { createI18n } from '@arkebraid/i18n';
import type { ProjectMemberListResponse } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from './api.js';
import { ProjectMembers } from './ProjectMembers.js';

const i18n = await createI18n('en');

const projectId = '33333333-3333-4333-8333-333333333333';
const memberId = '11111111-1111-4111-8111-111111111111';
const availableId = '22222222-2222-4222-8222-222222222222';

// The static render never issues a request; the supplied initial value is enough.
const api = {} as ApiClient;

const initial: ProjectMemberListResponse = {
  members: [
    {
      principal_id: memberId,
      display_name: 'Rival',
      status: 'active',
      role: 'contributor',
    },
  ],
  available_humans: [
    {
      principal_id: availableId,
      display_name: 'Newcomer',
    },
  ],
  returned: 1,
};

function render() {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ProjectMembers api={api} projectId={projectId} initial={initial} />
    </I18nextProvider>,
  );
}

describe('project members', () => {
  it('renders the current member and the grant form with role options', () => {
    const markup = render();
    expect(markup).toContain(`project-member-row-${memberId}`);
    expect(markup).toContain('Rival');
    expect(markup).not.toContain('Disabled');
    expect(markup).toContain(`project-member-role-${memberId}`);
    expect(markup).toContain('project-member-remove');
    expect(markup).toContain('project-member-select');
    expect(markup).toContain('Newcomer');
    expect(markup).toContain('project-member-role');
    expect(markup).toContain('project-member-grant');
    expect(markup).toContain('Viewer');
    expect(markup).toContain('Contributor');
    expect(markup).toContain('Maintainer');
  });
});
