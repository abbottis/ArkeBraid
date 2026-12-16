import { useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  projectExportSchema,
  projectImportResponseSchema,
  type ProjectExport,
  type ProjectImportResponse,
} from '@arkebraid/contracts';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';

type ImportStrategy = 'create_new' | 'merge_append_only';

function total(values: Record<string, number>): number {
  return Object.values(values).reduce((sum, value) => sum + value, 0);
}

export function ProjectPortability({
  api,
  projectId,
  archived,
  canImport = true,
}: {
  api: ApiClient;
  projectId: string;
  archived: boolean;
  canImport?: boolean;
}) {
  const { t } = useTranslation('projectSettings');
  const [bundle, setBundle] = useState<ProjectExport | null>(null);
  const [strategy, setStrategy] = useState<ImportStrategy>('create_new');
  const [report, setReport] = useState<ProjectImportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const effectiveStrategy: ImportStrategy = archived ? 'create_new' : strategy;

  async function exportJson() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const exported = await api.request(
        `/projects/${encodeURIComponent(projectId)}/export`,
        projectExportSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(exported, null, 2)], {
          type: 'application/json',
        }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `arkebraid-project-${projectId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function loadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setReport(null);
    setBundle(null);
    try {
      const parsed = projectExportSchema.safeParse(
        JSON.parse(await file.text()),
      );
      if (!parsed.success) {
        setError('validation_failed');
        return;
      }
      setBundle(parsed.data);
    } catch {
      setError('validation_failed');
    }
  }

  async function submitImport(dryRun: boolean) {
    if (!bundle || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const result = await api.request(
        effectiveStrategy === 'create_new'
          ? '/projects/import'
          : `/projects/${encodeURIComponent(projectId)}/import`,
        projectImportResponseSchema,
        {
          method: 'POST',
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          body: { strategy: effectiveStrategy, dry_run: dryRun, bundle },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setReport(result);
    } catch (failure) {
      if (aborted(failure) || controller.signal.aborted) return;
      setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="project-portability"
      aria-labelledby="project-portability-title"
      data-testid="project-portability"
    >
      <h3 id="project-portability-title">{t('portabilityTitle')}</h3>
      <p className="field-help">{t('portabilityHint')}</p>
      {error !== null && <ErrorNotice code={error} />}
      <div className="notice-actions">
        <button
          className="button button-secondary"
          data-testid="project-export-button"
          type="button"
          disabled={busy}
          onClick={() => void exportJson()}
        >
          {busy ? t('exporting') : t('exportJson')}
        </button>
      </div>
      {canImport && (
        <>
          <div className="form-field">
            <label htmlFor="project-import-file">{t('importFile')}</label>
            <input
              id="project-import-file"
              data-testid="project-import-file"
              type="file"
              accept="application/json,.json"
              onChange={(event) => void loadFile(event)}
            />
          </div>
          <div className="form-field">
            <label htmlFor="project-import-strategy">
              {t('importStrategy')}
            </label>
            <select
              id="project-import-strategy"
              data-testid="project-import-strategy"
              value={effectiveStrategy}
              onChange={(event) => {
                if (!archived)
                  setStrategy(event.target.value as ImportStrategy);
              }}
            >
              <option value="create_new">{t('strategyCreateNew')}</option>
              <option value="merge_append_only" disabled={archived}>
                {t('strategyMergeAppendOnly')}
              </option>
            </select>
          </div>
          <div className="notice-actions">
            <button
              className="button button-secondary"
              data-testid="project-import-preview"
              type="button"
              disabled={bundle === null || busy}
              onClick={() => void submitImport(true)}
            >
              {t('importPreview')}
            </button>
            <button
              className="button button-primary"
              data-testid="project-import-apply"
              type="button"
              disabled={bundle === null || busy}
              onClick={() => void submitImport(false)}
            >
              {t('importApply')}
            </button>
          </div>
        </>
      )}
      {report !== null && (
        <Notice
          tone={report.dry_run ? 'info' : 'success'}
          testId="project-import-result"
        >
          <p>{t(report.dry_run ? 'importPreviewReady' : 'importComplete')}</p>
          <p>
            {t('importSummary', {
              created: total(report.created),
              skipped: total(report.skipped),
              appended: total(report.appended_history),
            })}
          </p>
          {report.warnings.length > 0 && (
            <div data-testid="project-import-warnings">
              <p>{t('importWarnings')}</p>
              <ul>
                {report.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}
        </Notice>
      )}
    </section>
  );
}
