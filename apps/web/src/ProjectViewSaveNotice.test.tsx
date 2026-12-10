import { createI18n } from '@arkebraid/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { ProjectViewSaveNotice } from './ProjectViewSaveNotice.js';
import type { ProjectViewSaveState } from './projectViewPreferences.js';

const i18n = await createI18n('en');

function render(status: ProjectViewSaveState['status']) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ProjectViewSaveNotice
        state={{ status, limitReached: false }}
        onRetry={vi.fn()}
        onUseSaved={vi.fn()}
      />
    </I18nextProvider>,
  );
}

describe('project view save feedback', () => {
  it('offers both recovery actions when another session changed the view', () => {
    const markup = render('conflict');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('project-view-preferences-retry');
    expect(markup).toContain('Use saved view');
  });

  it('announces a load failure and offers a reload', () => {
    const markup = render('load-failed');
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('Reload saved view');
    expect(markup).not.toContain('project-view-preferences-use-saved');
  });
});
