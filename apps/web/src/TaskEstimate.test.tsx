import { createI18n } from '@arkebraid/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { assert, describe, expect, it, vi } from 'vitest';
import {
  TaskEstimate,
  TaskEstimatePanel,
  estimateControls,
  estimateIntent,
  formatEstimateMinutes,
  parseEstimateInput,
  settledWriteFailure,
} from './TaskEstimate.js';
import { DraftStore, emptyEstimate, type EstimateDraft } from './drafts.js';
import { ApiFailure } from './api.js';

const en = await createI18n('en');
const de = await createI18n('de');
const es = await createI18n('es');
const fr = await createI18n('fr');

const projectId = '55555555-5555-4555-8555-555555555555';
const taskId = '33333333-3333-4333-8333-333333333333';

const task = {
  id: taskId,
  project_id: projectId,
  version: 4,
} as unknown as Parameters<typeof TaskEstimate>[0]['task'];

function markup(
  i18n: typeof en,
  element: Parameters<typeof renderToStaticMarkup>[0],
): string {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>{element}</I18nextProvider>,
  );
}

function buttonTag(source: string, testId: string): string {
  const match = source.match(
    new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`),
  );
  assert.ok(match, `missing button ${testId}`);
  return match[0];
}

const panel = {
  locale: 'en',
  canWrite: true,
  busy: false,
  loaded: true,
  loading: false,
  inFlight: false,
  pending: false,
  error: null,
  value: null as number | null,
  input: '',
  onInput: vi.fn(),
  onSave: vi.fn(),
  onClear: vi.fn(),
  onRetry: vi.fn(),
  onReload: vi.fn(),
};

describe('estimate input parsing', () => {
  it('accepts whole minutes inside the established scheme', () => {
    expect(parseEstimateInput('0')).toEqual({ ok: true, value: 0 });
    expect(parseEstimateInput('15')).toEqual({ ok: true, value: 15 });
    expect(parseEstimateInput(' 15 ')).toEqual({ ok: true, value: 15 });
    expect(parseEstimateInput('007')).toEqual({ ok: true, value: 7 });
    expect(parseEstimateInput('1000000')).toEqual({
      ok: true,
      value: 1_000_000,
    });
  });

  it('rejects empty, fractional, negative, non-numeric and over-large input', () => {
    for (const input of ['', '   ', '-1', '1.5', 'abc', '1000001', '1e3']) {
      expect(parseEstimateInput(input)).toEqual({ ok: false });
    }
  });

  it('keeps unknown and a known zero apart when formatting', () => {
    expect(formatEstimateMinutes('en', 0)).toBe('0');
    expect(formatEstimateMinutes('en', 90_000)).toBe('90,000');
  });
});

describe('estimate command intent', () => {
  const freshKey = () => 'fresh-key';

  it('uses a new key and the current version for a new value', () => {
    expect(estimateIntent({ estimate_minutes: 15 }, null, freshKey, 4)).toEqual(
      {
        key: 'fresh-key',
        version: 4,
        body: { estimate_minutes: 15 },
      },
    );
  });

  it('replays a lost write with its own exact key and version', () => {
    const retained: EstimateDraft['pending'] = {
      key: 'uncertain-key',
      version: 2,
      body: { estimate_minutes: 15 },
    };
    // The projection was refreshed and now reports version 9; the uncertain
    // command must still be replayed as the same command.
    expect(
      estimateIntent({ estimate_minutes: 15 }, retained, freshKey, 9),
    ).toBe(retained);
  });

  it('replays a pending clear of null rather than re-issuing it', () => {
    const retained: EstimateDraft['pending'] = {
      key: 'clear-key',
      version: 3,
      body: { estimate_minutes: null },
    };
    expect(
      estimateIntent({ estimate_minutes: null }, retained, freshKey, 3),
    ).toBe(retained);
  });

  it('treats a different value as a new command', () => {
    const retained: EstimateDraft['pending'] = {
      key: 'clear-key',
      version: 3,
      body: { estimate_minutes: null },
    };
    expect(
      estimateIntent({ estimate_minutes: 15 }, retained, freshKey, 3),
    ).toEqual({ key: 'fresh-key', version: 3, body: { estimate_minutes: 15 } });
  });
});

describe('estimate write outcome settlement', () => {
  it('keeps the intent when the transport never answered', () => {
    // ApiClient maps a fetch failure to this exact failure: the request may
    // still have been committed, so the intent and its replay key stay.
    expect(settledWriteFailure(new ApiFailure('network_error', 0))).toBe(false);
  });

  it('keeps the intent for a rate limit and a server failure', () => {
    expect(settledWriteFailure(new ApiFailure('rate_limited', 429))).toBe(
      false,
    );
    expect(settledWriteFailure(new ApiFailure('internal_error', 500))).toBe(
      false,
    );
    expect(settledWriteFailure(new ApiFailure('unavailable', 503))).toBe(false);
  });

  it('settles an ordinary definitive denial or stale version', () => {
    expect(settledWriteFailure(new ApiFailure('unauthorized', 401))).toBe(true);
    expect(settledWriteFailure(new ApiFailure('forbidden', 403))).toBe(true);
    expect(settledWriteFailure(new ApiFailure('not_found', 404))).toBe(true);
    expect(
      settledWriteFailure(new ApiFailure('conflict_stale_version', 409)),
    ).toBe(true);
    expect(settledWriteFailure(new ApiFailure('validation_failed', 400))).toBe(
      true,
    );
  });

  it('never settles a failure that is not an API answer', () => {
    expect(settledWriteFailure(new TypeError('fetch failed'))).toBe(false);
    expect(settledWriteFailure(undefined)).toBe(false);
  });
});

describe('estimate control states', () => {
  const base = {
    canWrite: true,
    busy: false,
    loading: false,
    inFlight: false,
    pending: false,
    dirty: false,
    hasValue: false,
  };

  it('freezes editing and clearing but keeps one retry while an intent is pending', () => {
    const controls = estimateControls({ ...base, pending: true });
    expect(controls.frozen).toBe(true);
    expect(controls.inputDisabled).toBe(true);
    expect(controls.saveDisabled).toBe(true);
    expect(controls.clearDisabled).toBe(true);
    expect(controls.retryVisible).toBe(true);
    expect(controls.retryDisabled).toBe(false);
  });

  it('disables the retry while a request is in flight', () => {
    expect(
      estimateControls({ ...base, pending: true, inFlight: true })
        .retryDisabled,
    ).toBe(true);
  });

  it('hides the retry when nothing is pending', () => {
    const controls = estimateControls({ ...base, inFlight: true });
    expect(controls.retryVisible).toBe(false);
    expect(controls.frozen).toBe(true);
  });

  it('treats a read, a busy task and a read-only viewer as frozen', () => {
    expect(estimateControls({ ...base, loading: true }).frozen).toBe(true);
    expect(estimateControls({ ...base, busy: true }).frozen).toBe(true);
    const viewer = estimateControls({ ...base, canWrite: false });
    expect(viewer.frozen).toBe(true);
    expect(viewer.retryDisabled).toBe(true);
  });

  it('enables save only for a real change and clear only when a value exists', () => {
    expect(estimateControls({ ...base, dirty: true }).saveDisabled).toBe(false);
    expect(estimateControls(base).saveDisabled).toBe(true);
    expect(estimateControls(base).clearDisabled).toBe(true);
    expect(estimateControls({ ...base, hasValue: true }).clearDisabled).toBe(
      false,
    );
  });
});

describe('estimate panel markup', () => {
  it('shows unknown for null and a localized zero for a real zero', () => {
    const unknown = markup(en, <TaskEstimatePanel {...panel} />);
    expect(unknown).toContain('Unknown');
    expect(unknown).not.toContain('0 min');
    const zero = markup(
      en,
      <TaskEstimatePanel {...panel} value={0} input="0" />,
    );
    expect(zero).toContain('0 min');
    expect(zero).not.toContain('Unknown');
  });

  it('localizes the minutes wording in every supported locale', () => {
    const cases: Array<[typeof en, string, string]> = [
      [de, 'Unbekannt', '15 Min.'],
      [es, 'Desconocido', '15 min'],
      [fr, 'Inconnu', '15 min'],
    ];
    for (const [i18n, unknown, minutes] of cases) {
      const unknownMarkup = markup(
        i18n,
        <TaskEstimatePanel {...panel} locale={i18n.language} />,
      );
      expect(unknownMarkup).toContain(unknown);
      const valueMarkup = markup(
        i18n,
        <TaskEstimatePanel
          {...panel}
          locale={i18n.language}
          value={15}
          input="15"
        />,
      );
      expect(valueMarkup).toContain(minutes);
    }
  });

  it('offers a single explicit retry for a retained intent', () => {
    const pending = markup(
      en,
      <TaskEstimatePanel {...panel} pending input="15" value={15} />,
    );
    expect(pending).toContain('data-testid="task-estimate-retry"');
    expect(buttonTag(pending, 'task-estimate-retry')).not.toContain('disabled');
    // The save control must not masquerade as the retry.
    expect(buttonTag(pending, 'task-estimate-save')).toContain('disabled');
    expect(pending).toContain('Save estimate');
    expect(buttonTag(pending, 'task-estimate-clear')).toContain('disabled');
  });

  it('disables the retry while a request is in flight', () => {
    const inFlight = markup(
      en,
      <TaskEstimatePanel {...panel} pending inFlight input="15" value={15} />,
    );
    expect(buttonTag(inFlight, 'task-estimate-retry')).toContain('disabled');
  });

  it('hides the retry when nothing is pending', () => {
    const idle = markup(
      en,
      <TaskEstimatePanel {...panel} value={15} input="15" />,
    );
    expect(idle).not.toContain('task-estimate-retry');
    expect(buttonTag(idle, 'task-estimate-save')).toContain('disabled');
    expect(buttonTag(idle, 'task-estimate-clear')).not.toContain('disabled');
  });

  it('renders the editor read-only for a viewer', () => {
    const viewer = markup(
      en,
      <TaskEstimatePanel {...panel} canWrite={false} value={15} input="15" />,
    );
    expect(viewer).toContain('data-testid="task-estimate-input"');
    expect(viewer).toContain('Read only');
    expect(buttonTag(viewer, 'task-estimate-save')).toContain('disabled');
    expect(buttonTag(viewer, 'task-estimate-clear')).toContain('disabled');
  });

  it('shows the scoped error and a reload affordance', () => {
    const failed = markup(
      en,
      <TaskEstimatePanel {...panel} error="conflict_stale_version" />,
    );
    expect(failed).toContain('data-testid="task-estimate-error"');
    expect(failed).toContain(
      'This changed in the meantime. Please reload and try again.',
    );
  });
});

describe('estimate disclosure', () => {
  it('does not read the projection while the disclosure stays closed', () => {
    const api = { request: vi.fn() };
    const store = new DraftStore();
    const closed = markup(
      en,
      <TaskEstimate
        api={api as unknown as Parameters<typeof TaskEstimate>[0]['api']}
        task={task}
        locale="en"
        draftStore={store}
        canWrite
        busy={false}
        onChanged={vi.fn()}
      />,
    );
    expect(api.request).not.toHaveBeenCalled();
    expect(closed).toContain('data-testid="task-estimate-open"');
    expect(closed).toContain('Estimate');
    // renderToStaticMarkup does not run effects, so the open body, the scoped
    // read and the save/clear/retry flows are exercised by the responsive
    // browser fixture in scripts/interface-assertions.mjs.
  });

  it('keeps a retained intent out of the read-only seed path', () => {
    const store = new DraftStore();
    store.updateEstimate(projectId, taskId, {
      pending: { key: 'k', version: 4, body: { estimate_minutes: null } },
    });
    expect(store.get(projectId).estimates[taskId]).toEqual({
      ...emptyEstimate,
      pending: { key: 'k', version: 4, body: { estimate_minutes: null } },
    });
  });
});
