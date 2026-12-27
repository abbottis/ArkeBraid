import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  Download,
  FileUp,
  FolderPlus,
  Pencil,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  templateApplyResultSchema,
  templateDocumentByteLimit,
  templateDocumentSchema,
  templateRecordSchema,
  templateListResponseSchema,
  validateTemplateDocument,
  type TemplateApplyResult,
  type TemplateDocument,
  type TemplateRecord,
  type TemplateSummary,
} from '@arkebraid/contracts';
import { formatDateOnly, type Locale } from '@arkebraid/i18n';
import { aborted, type ApiClient } from './api.js';
import { ErrorNotice, Notice, Spinner, errorCode } from './components.js';
import { newIdempotencyKey } from './drafts.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';
import './templates.css';

const readTemplates: ReadPage<TemplateSummary> = async (api, path, signal) => {
  const result = await api.request(path, templateListResponseSchema, {
    signal,
  });
  return { items: result.templates, nextCursor: result.next_cursor };
};

function TemplateTree({ document }: { document: TemplateDocument }) {
  const { t, i18n } = useTranslation('templates');
  const nodes = document.nodes;
  const byParent = new Map<string | null, typeof nodes>();
  for (const node of nodes) {
    const key = node.parent;
    byParent.set(key, [...(byParent.get(key) ?? []), node]);
  }
  const labelNames = new Map(
    document.labels.map((label) => [label.key, label]),
  );
  const renderNode = (node: (typeof nodes)[number]) => (
    <li key={node.key}>
      <span className="template-node-title">{node.title}</span>
      <span className="template-node-meta">
        {[
          node.due_date
            ? formatDateOnly(node.due_date, i18n.language as Locale)
            : null,
          node.pull_enabled ? t('pullIntent') : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {node.description && (
        <span className="template-node-meta">{node.description}</span>
      )}
      {node.labels.length > 0 && (
        <span className="template-node-meta">
          {node.labels
            .map((key) => labelNames.get(key)?.name ?? key)
            .join(', ')}
        </span>
      )}
      {(byParent.get(node.key) ?? []).length > 0 && (
        <ul>
          {(byParent.get(node.key) ?? []).map((child) => renderNode(child))}
        </ul>
      )}
    </li>
  );
  const roots = byParent.get(null) ?? [];
  const titles = new Map(nodes.map((node) => [node.key, node.title]));
  return (
    <div data-testid="template-preview-hierarchy">
      <h4>{t('hierarchy')}</h4>
      {roots.length > 0 ? (
        <ol className="template-tree">
          {roots.map((node) => renderNode(node))}
        </ol>
      ) : (
        <p className="templates-hint">{t('noLabels')}</p>
      )}
      {document.dependencies.length > 0 && (
        <>
          <h4>{t('dependencies')}</h4>
          <ul>
            {document.dependencies.map((dependency) => (
              <li key={`${dependency.prerequisite}:${dependency.dependent}`}>
                {t('dependencyEdge', {
                  prerequisite:
                    titles.get(dependency.prerequisite) ??
                    dependency.prerequisite,
                  dependent:
                    titles.get(dependency.dependent) ?? dependency.dependent,
                })}
              </li>
            ))}
          </ul>
        </>
      )}
      {document.labels.length > 0 && (
        <>
          <h4>{t('labels')}</h4>
          <p className="templates-hint">
            {document.kind === 'project'
              ? t('labelRecreate')
              : t('labelMapHint')}
          </p>
          <ul>
            {document.labels.map((label) => (
              <li key={label.key}>{label.name}</li>
            ))}
          </ul>
        </>
      )}
      {document.external_edges.length > 0 && (
        <>
          <h4>{t('externalEdges')}</h4>
          <ul>
            {document.external_edges.map((edge) => (
              <li key={`${edge.node}:${edge.direction}`}>
                {t('externalEdge', {
                  node: titles.get(edge.node) ?? edge.node,
                  direction:
                    edge.direction === 'prerequisite'
                      ? t('directionPrerequisite')
                      : t('directionDependent'),
                })}
              </li>
            ))}
          </ul>
          <p className="templates-hint">{t('externalWarning')}</p>
        </>
      )}
    </div>
  );
}

function ApplyWarnings({ result }: { result: TemplateApplyResult }) {
  const { t } = useTranslation('templates');
  if (result.warnings.length === 0) return null;
  return (
    <div data-testid="template-apply-warnings">
      <p>{t('warnings')}</p>
      <ul>
        {result.warnings.map((warning) => (
          <li
            key={`${warning.kind}:${warning.kind === 'external_edge' ? `${warning.node}:${warning.direction}` : warning.label}`}
          >
            {warning.kind === 'external_edge'
              ? t('externalEdge', {
                  node: warning.node,
                  direction:
                    warning.direction === 'prerequisite'
                      ? t('directionPrerequisite')
                      : t('directionDependent'),
                })
              : t('labelUnmapped')}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TemplatesSection({
  api,
  projectId,
  projectStatus,
  canWrite,
  workspaceRole,
  onOpenTask,
  onOpenProject,
}: {
  api: ApiClient;
  projectId: string;
  projectStatus: 'active' | 'paused' | 'archived';
  canWrite: boolean;
  workspaceRole: 'owner' | 'member';
  onOpenTask: (id: string) => void;
  onOpenProject: (id: string) => void;
}) {
  const { t } = useTranslation('templates');
  const [showArchived, setShowArchived] = useState(false);
  const collection = useCollection<TemplateSummary>(
    api,
    `/projects/${encodeURIComponent(projectId)}/templates${
      showArchived ? '?archived=true' : ''
    }`,
    readTemplates,
    { limit: 10 },
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<TemplateRecord | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [selectedReload, setSelectedReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [captureName, setCaptureName] = useState('');
  const [captureDescription, setCaptureDescription] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importDocument, setImportDocument] = useState<TemplateDocument | null>(
    null,
  );
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyResult, setApplyResult] = useState<TemplateApplyResult | null>(
    null,
  );
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const importRead = useRef(0);
  const applyIntent = useRef<{
    templateId: string;
    version: number;
    key: string;
  } | null>(null);

  useEffect(() => {
    return () => {
      importRead.current += 1;
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setSelected(null);
      return;
    }
    const controller = new AbortController();
    setDetailError(null);
    api
      .request(
        `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(selectedId)}`,
        templateRecordSchema,
        { signal: controller.signal },
      )
      .then((record) => {
        if (!controller.signal.aborted) setSelected(record);
      })
      .catch((failure) => {
        if (!aborted(failure) && !controller.signal.aborted)
          setDetailError(errorCode(failure));
      });
    return () => controller.abort();
  }, [api, projectId, selectedId, selectedReload]);

  function choose(record: TemplateRecord | TemplateSummary) {
    if (busy) return;
    applyIntent.current = null;
    setSelectedId(record.id);
    setSelected('payload' in record ? record : null);
    setApplyOpen(false);
    setArchiveOpen(false);
    setEditOpen(false);
    setApplyResult(null);
    setNotice(null);
    setFormError(null);
    setDetailError(null);
  }

  async function send(
    path: string,
    schema: typeof templateRecordSchema,
    options: NonNullable<Parameters<ApiClient['request']>[2]>,
  ): Promise<TemplateRecord | null> {
    if (request.current) return null;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFormError(null);
    try {
      const record = await api.request(path, schema, {
        ...options,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      return record;
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setFormError(errorCode(failure));
      return null;
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function captureProject(event: FormEvent) {
    event.preventDefault();
    const record = await send(
      `/projects/${encodeURIComponent(projectId)}/templates/capture-project`,
      templateRecordSchema,
      {
        method: 'POST',
        csrf: true,
        idempotencyKey: newIdempotencyKey(),
        body: {
          name: captureName.trim() || undefined,
          description: captureDescription.trim() || undefined,
        },
      },
    );
    if (!record) return;
    setCaptureOpen(false);
    setCaptureName('');
    setCaptureDescription('');
    setNotice(t('taskCaptured'));
    choose(record);
    collection.refresh();
  }

  async function importTemplate(event: FormEvent) {
    event.preventDefault();
    if (!importDocument) return;
    const record = await send(
      `/projects/${encodeURIComponent(projectId)}/templates/import`,
      templateRecordSchema,
      {
        method: 'POST',
        csrf: true,
        idempotencyKey: newIdempotencyKey(),
        body: { document: importDocument },
      },
    );
    if (!record) return;
    setImportOpen(false);
    setImportDocument(null);
    setFileError(null);
    setNotice(t('importSuccess'));
    choose(record);
    collection.refresh();
  }

  async function loadImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setFileError(null);
    setImportDocument(null);
    const read = ++importRead.current;
    if (file.size > templateDocumentByteLimit) {
      setFileError('importInvalid');
      return;
    }
    try {
      const text = await file.text();
      if (read !== importRead.current) return;
      const parsed = templateDocumentSchema.safeParse(JSON.parse(text));
      if (!parsed.success || !validateTemplateDocument(parsed.data).ok) {
        setFileError('importInvalid');
        return;
      }
      setImportDocument(parsed.data);
    } catch {
      setFileError('importInvalid');
    }
  }

  async function exportTemplate() {
    if (!selected) return;
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFormError(null);
    try {
      const template = await api.request(
        `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(selected.id)}/export`,
        templateDocumentSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(template)], {
          type: 'application/json',
        }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `arkebraid-template-${selected.id}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setFormError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function saveMetadata(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    const record = await send(
      `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(selected.id)}`,
      templateRecordSchema,
      {
        method: 'PATCH',
        version: selected.version,
        csrf: true,
        body: {
          name: editName.trim(),
          description: editDescription.trim(),
        },
      },
    );
    if (!record) return;
    setEditOpen(false);
    setNotice(t('metadataSuccess'));
    choose(record);
    collection.refresh();
  }

  async function toggleArchive() {
    if (!selected) return;
    const record = await send(
      `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(selected.id)}/archive`,
      templateRecordSchema,
      {
        method: 'POST',
        version: selected.version,
        csrf: true,
        body: { archived: selected.state === 'active' },
      },
    );
    if (!record) return;
    setArchiveOpen(false);
    setNotice(
      record.state === 'archived' ? t('archiveSuccess') : t('restoreSuccess'),
    );
    choose(record);
    collection.refresh();
  }

  async function applyTemplate() {
    if (!selected || !canWrite) return;
    if (request.current) return;
    if (
      !applyIntent.current ||
      applyIntent.current.templateId !== selected.id ||
      applyIntent.current.version !== selected.version
    ) {
      applyIntent.current = {
        templateId: selected.id,
        version: selected.version,
        key: newIdempotencyKey(),
      };
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFormError(null);
    try {
      const result = await api.request(
        `/projects/${encodeURIComponent(projectId)}/templates/${encodeURIComponent(selected.id)}/apply`,
        templateApplyResultSchema,
        {
          method: 'POST',
          version: selected.version,
          csrf: true,
          idempotencyKey: applyIntent.current.key,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      applyIntent.current = null;
      setApplyOpen(false);
      setApplyResult(result);
      if (selected.kind === 'project') {
        onOpenProject(result.project_id);
      } else {
        setNotice(t('applySuccessTask', { count: result.tasks.length }));
      }
      collection.refresh();
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted) {
        const code = errorCode(failure);
        setFormError(code === 'conflict_stale_version' ? 'stale' : code);
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="task-section templates-panel"
      data-testid="templates-section"
    >
      <div>
        <h2>{t('title')}</h2>
        <p className="templates-hint">{t('subtitle')}</p>
      </div>
      <div className="templates-toolbar">
        {canWrite && (
          <button
            className="button button-primary"
            type="button"
            data-testid="templates-capture-project"
            onClick={() => {
              setCaptureOpen((value) => !value);
              setNotice(null);
              setFormError(null);
            }}
          >
            <FolderPlus size={18} aria-hidden="true" />
            {t('captureProject')}
          </button>
        )}
        {canWrite && (
          <button
            className="button button-secondary"
            type="button"
            data-testid="templates-import-open"
            onClick={() => {
              importRead.current += 1;
              setImportOpen((value) => !value);
              setFileError(null);
              setImportDocument(null);
            }}
          >
            <FileUp size={18} aria-hidden="true" />
            {t('importTitle')}
          </button>
        )}
        <button
          className="button button-secondary"
          type="button"
          data-testid="templates-archived-toggle"
          aria-pressed={showArchived}
          onClick={() => setShowArchived((value) => !value)}
        >
          {showArchived ? t('showActive') : t('showArchived')}
        </button>
      </div>
      {!canWrite && <Notice tone="info">{t('readOnly')}</Notice>}
      {notice && (
        <Notice tone="success" testId="templates-notice">
          {notice}
        </Notice>
      )}
      {formError && (
        <ErrorNotice
          code={formError === 'stale' ? 'conflict_stale_version' : formError}
          onRetry={() => setSelectedReload((value) => value + 1)}
          testId="templates-error"
        />
      )}
      {captureOpen && (
        <form
          className="templates-form"
          onSubmit={(event) => void captureProject(event)}
        >
          <h3>{t('captureProjectTitle')}</h3>
          <p className="templates-hint">{t('captureProjectHint')}</p>
          <label className="form-field">
            <span>{t('name')}</span>
            <input
              data-testid="template-capture-project-name"
              value={captureName}
              onChange={(event) => setCaptureName(event.target.value)}
            />
            <small className="field-help">{t('nameHint')}</small>
          </label>
          <label className="form-field">
            <span>{t('description')}</span>
            <textarea
              data-testid="template-capture-project-description"
              value={captureDescription}
              onChange={(event) => setCaptureDescription(event.target.value)}
            />
            <small className="field-help">{t('descriptionHint')}</small>
          </label>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="submit"
              data-testid="template-capture-project-submit"
              disabled={busy || projectStatus === 'archived'}
            >
              {busy ? t('saving') : t('submitCapture')}
            </button>
            <button
              className="button button-secondary"
              type="button"
              data-testid="template-capture-project-cancel"
              onClick={() => setCaptureOpen(false)}
            >
              {t('cancel')}
            </button>
          </div>
        </form>
      )}
      {importOpen && (
        <form
          className="templates-form"
          onSubmit={(event) => void importTemplate(event)}
        >
          <h3>{t('importTitle')}</h3>
          <p className="templates-hint">{t('importHint')}</p>
          <label className="form-field">
            <span>{t('importFile')}</span>
            <input
              data-testid="template-import-file"
              type="file"
              accept="application/json,.json"
              onChange={(event) => void loadImportFile(event)}
            />
          </label>
          {fileError && <Notice tone="error">{t(fileError)}</Notice>}
          {importDocument && (
            <div
              className="templates-preview"
              data-testid="template-import-preview"
            >
              <p>{t('importPreview')}</p>
              <TemplateTree document={importDocument} />
            </div>
          )}
          <p className="templates-hint">{t('importWarning')}</p>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="submit"
              data-testid="template-import-submit"
              disabled={!importDocument || busy}
            >
              {busy ? t('saving') : t('importSubmit')}
            </button>
            <button
              className="button button-secondary"
              type="button"
              data-testid="template-import-cancel"
              onClick={() => {
                importRead.current += 1;
                setImportOpen(false);
                setImportDocument(null);
                setFileError(null);
              }}
            >
              {t('cancel')}
            </button>
          </div>
        </form>
      )}
      {collection.error && (
        <ErrorNotice code={collection.error} onRetry={collection.retry} />
      )}
      {collection.loading && <Spinner />}
      {!collection.loading &&
        !collection.error &&
        collection.items.length === 0 && (
          <p className="templates-hint" data-testid="templates-empty">
            {t('empty')}
          </p>
        )}
      {collection.items.length > 0 && (
        <ul className="templates-list" data-testid="templates-list">
          {collection.items.map((item) => (
            <li key={item.id}>
              <button
                className="template-list-button"
                type="button"
                data-testid={`template-row-${item.id}`}
                aria-current={selectedId === item.id}
                onClick={() => choose(item)}
              >
                <strong>{item.name}</strong>
                <span className="template-list-meta">
                  {item.kind === 'task' ? t('kindTask') : t('kindProject')} ·{' '}
                  {item.state === 'archived'
                    ? t('stateArchived')
                    : t('stateActive')}{' '}
                  · {t('version', { version: item.version })}
                </span>
                {item.description && (
                  <span className="template-list-meta">{item.description}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {collection.nextCursor && (
        <button
          className="button button-secondary"
          type="button"
          data-testid="templates-load-more"
          onClick={collection.more}
          disabled={collection.busy}
        >
          {collection.busy ? t('loading') : t('loadMore')}
        </button>
      )}
      {detailError && (
        <ErrorNotice
          code={detailError}
          onRetry={() => setSelectedReload((value) => value + 1)}
        />
      )}
      {selected && (
        <section className="templates-preview" data-testid="template-preview">
          <div className="templates-actions">
            <div>
              <h3>{selected.name}</h3>
              <p className="templates-hint">
                {selected.kind === 'task' ? t('kindTask') : t('kindProject')} ·{' '}
                {selected.state === 'archived'
                  ? t('stateArchived')
                  : t('stateActive')}{' '}
                · {t('version', { version: selected.version })}
              </p>
            </div>
          </div>
          <TemplateTree document={selected.payload} />
          <div className="templates-actions">
            {canWrite && (
              <button
                className="button button-secondary"
                type="button"
                data-testid="template-edit-open"
                onClick={() => {
                  setEditName(selected.name);
                  setEditDescription(selected.description);
                  setEditOpen(true);
                  setApplyOpen(false);
                }}
              >
                <Pencil size={18} aria-hidden="true" />
                {t('edit')}
              </button>
            )}
            <button
              className="button button-secondary"
              type="button"
              data-testid="template-export"
              onClick={() => void exportTemplate()}
              disabled={busy}
            >
              <Download size={18} aria-hidden="true" />
              {t('export')}
            </button>
            {canWrite &&
              selected.state === 'active' &&
              (selected.kind !== 'project' || workspaceRole === 'owner') && (
                <button
                  className="button button-primary"
                  type="button"
                  data-testid="template-apply"
                  onClick={() => {
                    setApplyOpen(true);
                    setEditOpen(false);
                    setApplyResult(null);
                  }}
                >
                  <Sparkles size={18} aria-hidden="true" />
                  {t('apply')}
                </button>
              )}
            {canWrite && (
              <button
                className="button button-secondary"
                type="button"
                data-testid={
                  selected.state === 'archived'
                    ? 'template-restore'
                    : 'template-archive'
                }
                onClick={() => {
                  setArchiveOpen(true);
                  setApplyOpen(false);
                  setEditOpen(false);
                }}
              >
                {selected.state === 'archived' ? (
                  <RotateCcw size={18} aria-hidden="true" />
                ) : (
                  <Trash2 size={18} aria-hidden="true" />
                )}
                {selected.state === 'archived' ? t('restore') : t('archive')}
              </button>
            )}
            <button
              className="button button-secondary"
              type="button"
              data-testid="template-close"
              onClick={() => {
                setSelectedId(null);
                setSelected(null);
                setApplyOpen(false);
                setArchiveOpen(false);
                setEditOpen(false);
                setApplyResult(null);
              }}
            >
              {t('close')}
            </button>
          </div>
          {selected.kind === 'project' && workspaceRole !== 'owner' && (
            <p className="templates-hint">{t('cloneOnlyOwner')}</p>
          )}
          <p className="templates-hint">{t('exportHint')}</p>
          {editOpen && (
            <form
              className="templates-form"
              onSubmit={(event) => void saveMetadata(event)}
            >
              <h4>{t('editTitle')}</h4>
              <label className="form-field">
                <span>{t('name')}</span>
                <input
                  data-testid="template-edit-name"
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                />
              </label>
              <label className="form-field">
                <span>{t('description')}</span>
                <textarea
                  data-testid="template-edit-description"
                  value={editDescription}
                  onChange={(event) => setEditDescription(event.target.value)}
                />
              </label>
              <div className="form-actions">
                <button
                  className="button button-primary"
                  type="submit"
                  data-testid="template-edit-save"
                  disabled={busy || editName.trim().length === 0}
                >
                  {busy ? t('saving') : t('save')}
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  data-testid="template-edit-cancel"
                  onClick={() => setEditOpen(false)}
                >
                  {t('cancel')}
                </button>
              </div>
            </form>
          )}
          {archiveOpen && (
            <div
              className="templates-form"
              data-testid="template-archive-confirm"
            >
              <p>
                {selected.state === 'archived'
                  ? t('restoreConfirm')
                  : t('archiveConfirm')}
              </p>
              <div className="form-actions">
                <button
                  className="button button-danger"
                  type="button"
                  data-testid="template-archive-submit"
                  onClick={() => void toggleArchive()}
                  disabled={busy}
                >
                  {busy
                    ? t('archiving')
                    : selected.state === 'archived'
                      ? t('restore')
                      : t('archive')}
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  data-testid="template-archive-cancel"
                  onClick={() => setArchiveOpen(false)}
                >
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}
          {applyOpen && (
            <div
              className="templates-form"
              data-testid="template-apply-confirm"
            >
              <h4>{t('applyTitle')}</h4>
              <p>
                {selected.kind === 'project'
                  ? t('applyProject')
                  : t('applyTask')}
              </p>
              <p className="templates-hint">
                {selected.kind === 'project'
                  ? t('applyConsequenceProject')
                  : t('applyConsequenceTask')}
              </p>
              {selected.kind === 'task' && (
                <p className="templates-hint">{t('unmappedWarning')}</p>
              )}
              {selected.payload.external_edges.length > 0 && (
                <Notice tone="info" testId="template-apply-external-warning">
                  {t('externalWarning')}
                </Notice>
              )}
              <div className="form-actions">
                <button
                  className="button button-primary"
                  type="button"
                  data-testid="template-apply-submit"
                  onClick={() => void applyTemplate()}
                  disabled={
                    busy ||
                    selected.state !== 'active' ||
                    (selected.kind === 'project' && workspaceRole !== 'owner')
                  }
                >
                  {busy ? t('applying') : t('applyConfirm')}
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  data-testid="template-apply-cancel"
                  onClick={() => setApplyOpen(false)}
                >
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}
          {applyResult && selected.kind === 'task' && (
            <div
              className="templates-result"
              data-testid="template-apply-result"
            >
              <Notice tone="success">
                {t('applySuccessTask', { count: applyResult.tasks.length })}
              </Notice>
              <ul>
                {applyResult.tasks.map((task) => (
                  <li key={task.key}>
                    <button
                      className="text-button"
                      type="button"
                      data-testid={`template-created-task-${task.key}`}
                      onClick={() => onOpenTask(task.task_id)}
                    >
                      {task.key} <ArrowRight size={16} aria-hidden="true" />
                      {t('openTask')}
                    </button>
                  </li>
                ))}
              </ul>
              <ApplyWarnings result={applyResult} />
            </div>
          )}
        </section>
      )}
    </section>
  );
}

export function TaskTemplateCapture({
  api,
  projectId,
  taskId,
  title,
  canCapture,
}: {
  api: ApiClient;
  projectId: string;
  taskId: string;
  title: string;
  canCapture: boolean;
}) {
  const { t } = useTranslation('templates');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(title);
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  async function capture(event: FormEvent) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const record = await api.request(
        `/projects/${encodeURIComponent(projectId)}/templates/capture-task`,
        templateRecordSchema,
        {
          method: 'POST',
          csrf: true,
          idempotencyKey: newIdempotencyKey(),
          body: {
            task_id: taskId,
            name: name.trim() || undefined,
            description: description.trim() || undefined,
          },
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;
      setOpen(false);
      setName(record.name);
      setDescription('');
      setNotice(t('taskCaptured'));
    } catch (failure) {
      if (!aborted(failure) && !controller.signal.aborted)
        setError(errorCode(failure));
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (!canCapture) return null;
  return (
    <section
      className="task-related"
      data-testid="task-template-capture-section"
    >
      <h3>{t('taskCreate')}</h3>
      {notice && (
        <Notice tone="success" testId="task-template-capture-success">
          {notice}
          <p>
            <a href={`#projects/${projectId}/templates`}>
              {t('openTemplates')}
            </a>
          </p>
        </Notice>
      )}
      {error && (
        <ErrorNotice code={error} testId="task-template-capture-error" />
      )}
      <div className="templates-actions">
        <button
          className="button button-secondary"
          type="button"
          data-testid="task-template-capture"
          onClick={() => setOpen((value) => !value)}
        >
          <FolderPlus size={18} aria-hidden="true" />
          {t('taskCreate')}
        </button>
      </div>
      {open && (
        <form
          className="templates-form"
          onSubmit={(event) => void capture(event)}
        >
          <h4>{t('taskCreateTitle')}</h4>
          <p className="templates-hint">{t('taskCreateHint')}</p>
          <label className="form-field">
            <span>{t('name')}</span>
            <input
              data-testid="task-template-capture-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="form-field">
            <span>{t('description')}</span>
            <textarea
              data-testid="task-template-capture-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="submit"
              data-testid="task-template-capture-submit"
              disabled={busy || name.trim().length === 0}
            >
              {busy ? t('saving') : t('submitCapture')}
            </button>
            <button
              className="button button-secondary"
              type="button"
              data-testid="task-template-capture-cancel"
              onClick={() => setOpen(false)}
            >
              {t('cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
