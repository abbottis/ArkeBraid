import { createI18n } from '@arkebraid/i18n';
import type { TaskReadiness } from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { TaskReadinessSummary } from './TaskReadinessSummary.js';

const i18n = await createI18n('en');

function render(readiness: TaskReadiness) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskReadinessSummary readiness={readiness} />
    </I18nextProvider>,
  );
}

describe('task readiness summary', () => {
  it('reports a ready task without missing items', () => {
    const markup = render({
      ready_for_handoff: true,
      policy_mode: 'strict',
      missing: [],
    });
    expect(markup).toContain('Ready for handoff');
    expect(markup).not.toContain('task-readiness-missing-');
  });

  it('lists the missing readiness items in strict mode', () => {
    const markup = render({
      ready_for_handoff: false,
      policy_mode: 'strict',
      missing: ['description', 'blocking_question'],
    });
    expect(markup).toContain('Needs attention before handoff (strict)');
    expect(markup).toContain('task-readiness-missing-description');
    expect(markup).toContain('task-readiness-missing-blocking_question');
  });
});
