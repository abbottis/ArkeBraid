import { createI18n } from '@arkebraid/i18n';
import type { ContextPolicy } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import {
  ProjectContextPolicy,
  contextPolicyWrite,
} from './ProjectContextPolicy.js';

const i18n = await createI18n('en');
const projectId = '66666666-6666-4666-8666-666666666666';

const empty: ContextPolicy = {
  project_id: projectId,
  mode: 'disabled',
  revision_id: null,
  revision_version: null,
  actor_id: null,
  changed_at: null,
};

const versioned: ContextPolicy = {
  ...empty,
  mode: 'enabled',
  revision_id: '77777777-7777-4777-8777-777777777777',
  revision_version: 3,
  actor_id: '88888888-8888-4888-8888-888888888888',
  changed_at: '2026-01-01T00:00:00.000Z',
};

function render(workspaceRole: 'owner' | 'member') {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ProjectContextPolicy
        api={{ request: vi.fn() } as never}
        projectId={projectId}
        workspaceRole={workspaceRole}
      />
    </I18nextProvider>,
  );
}

describe('context policy control intent', () => {
  it('never writes when the draft already matches the stored mode', () => {
    expect(contextPolicyWrite(empty, 'disabled')).toBeNull();
    expect(contextPolicyWrite(versioned, 'enabled')).toBeNull();
  });

  it('omits a version for the first write so absence is expected', () => {
    expect(contextPolicyWrite(empty, 'enabled')).toEqual({
      body: { mode: 'enabled' },
    });
  });

  it('matches the stored revision for an existing policy', () => {
    expect(contextPolicyWrite(versioned, 'disabled')).toEqual({
      body: { mode: 'disabled' },
      version: 3,
    });
  });
});

describe('context policy control markup', () => {
  it('renders the owner control with bounds and access text but no auto-save', () => {
    const markup = render('owner');
    expect(markup).toContain('data-testid="project-context-policy"');
    expect(markup).toContain('data-testid="project-context-policy-save"');
    expect(markup).toContain('data-testid="project-context-policy-bounds"');
    expect(markup).toContain('data-testid="project-context-policy-access"');
    expect(markup).toContain('At most 256 captured claims');
    expect(markup).toContain('Disabling stops new copies');
    // Loading a disabled policy must not present it as enabled or auto-save it.
    expect(markup).not.toContain('checked=""');
    expect(markup).not.toContain('project-context-policy-saved');
    expect(markup).not.toContain('project-context-policy-owner-only');
  });

  it('shows the owner-only explanation to a non-owner', () => {
    const markup = render('member');
    expect(markup).toContain('data-testid="project-context-policy-owner-only"');
    expect(markup).toContain(
      'Only the workspace owner can change context history.',
    );
    expect(markup).not.toContain('project-context-policy-saved');
  });
});
