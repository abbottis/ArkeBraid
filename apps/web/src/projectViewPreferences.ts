import {
  defaultProjectViewPreferences,
  MAX_EXPANDED_TASK_IDS,
  projectViewPreferencesResponseSchema,
  type ProjectViewPreferences,
  type ProjectViewPreferencesPatch,
} from '@arkebraid/contracts';
import { aborted, ApiFailure, type ApiClient } from './api.js';

export type ProjectViewEdit = Partial<
  Pick<ProjectViewPreferences, 'surface' | 'list_mode' | 'board_order'>
> & { expanded?: Readonly<Record<string, boolean>> };

type Status =
  | 'loading'
  | 'ready'
  | 'saving'
  | 'saved'
  | 'load-failed'
  | 'save-failed'
  | 'conflict';

export interface ProjectViewSaveState {
  status: Status;
  limitReached: boolean;
}

export const initialProjectViewSave: ProjectViewSaveState = {
  status: 'loading',
  limitReached: false,
};

function combine(older: ProjectViewEdit, newer: ProjectViewEdit) {
  return {
    ...older,
    ...newer,
    expanded: { ...older.expanded, ...newer.expanded },
  };
}

function applyEdit(
  base: ProjectViewPreferences,
  { expanded, ...fields }: ProjectViewEdit,
): ProjectViewPreferences {
  if (!expanded) return { ...base, ...fields };
  const ids = new Set(base.expanded_task_ids);
  for (const [id, open] of Object.entries(expanded)) {
    if (open) ids.add(id);
    else ids.delete(id);
  }
  return { ...base, ...fields, expanded_task_ids: [...ids] };
}

function changes(
  base: ProjectViewPreferences,
  proposed: ProjectViewPreferences,
): ProjectViewPreferencesPatch {
  const patch: ProjectViewPreferencesPatch = {};
  if (proposed.surface !== base.surface) patch.surface = proposed.surface;
  if (proposed.list_mode !== base.list_mode)
    patch.list_mode = proposed.list_mode;
  if (proposed.board_order !== base.board_order)
    patch.board_order = proposed.board_order;
  const previousIds = new Set(base.expanded_task_ids);
  if (
    proposed.expanded_task_ids.length !== previousIds.size ||
    proposed.expanded_task_ids.some((id) => !previousIds.has(id))
  ) {
    patch.expanded_task_ids = proposed.expanded_task_ids;
  }
  return patch;
}

/** One editor per project survives route changes within the active session. */
export class ProjectViewEditor {
  private base: ProjectViewPreferences | null = null;
  private pending: ProjectViewEdit = {};
  private sending: ProjectViewEdit = {};
  private saveState = initialProjectViewSave;
  private request: AbortController | null = null;
  private disposed = false;

  constructor(
    private readonly api: ApiClient,
    private readonly path: string,
    private readonly onChange: (
      preferences: ProjectViewPreferences,
      state: ProjectViewSaveState,
    ) => void,
  ) {}

  start(): void {
    void this.load('initial');
  }

  dispose(): void {
    this.disposed = true;
    this.request?.abort();
  }

  edit(edit: ProjectViewEdit): void {
    const pending = combine(this.pending, edit);
    const projected = this.project(pending);
    if (
      projected.expanded_task_ids.length > MAX_EXPANDED_TASK_IDS &&
      projected.expanded_task_ids.length >
        this.project().expanded_task_ids.length
    ) {
      this.publish(this.saveState.status, true);
      return;
    }
    this.pending = pending;
    this.publish(this.saveState.status);
    if (['ready', 'saved'].includes(this.saveState.status)) void this.flush();
  }

  retry(): void {
    if (this.request || this.disposed) return;
    if (this.saveState.status === 'conflict') void this.flush();
    if (['load-failed', 'save-failed'].includes(this.saveState.status))
      void this.load('retry');
  }

  useSaved(): void {
    if (this.saveState.status !== 'conflict' || this.request) return;
    this.pending = {};
    this.publish('ready');
  }

  private project(pending = this.pending): ProjectViewPreferences {
    return applyEdit(
      this.base ?? defaultProjectViewPreferences,
      combine(this.sending, pending),
    );
  }

  private publish(
    status: Status,
    limitReached = this.project().expanded_task_ids.length >
      MAX_EXPANDED_TASK_IDS,
  ): void {
    if (this.disposed) return;
    this.saveState = { status, limitReached };
    this.onChange(this.project(), this.saveState);
  }

  private async load(reason: 'initial' | 'retry' | 'conflict'): Promise<void> {
    const previous = this.base;
    const request = new AbortController();
    this.request = request;
    let conflict = reason === 'conflict';
    if (reason !== 'initial') this.publish('saving');
    try {
      const { preferences } = await this.api.request(
        this.path,
        projectViewPreferencesResponseSchema,
        { signal: request.signal },
      );
      if (request.signal.aborted) return;
      this.base = preferences;
      if (
        reason === 'retry' &&
        previous &&
        previous.version !== preferences.version
      ) {
        conflict = Object.keys(changes(preferences, this.project())).length > 0;
      }
      this.publish(conflict ? 'conflict' : 'ready');
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      this.publish(
        reason === 'initial' || !this.base ? 'load-failed' : 'save-failed',
      );
      return;
    } finally {
      this.request = null;
    }
    if (!conflict) await this.flush();
  }

  private async flush(): Promise<void> {
    if (this.request || this.disposed || !this.base) return;
    const projected = this.project();
    if (projected.expanded_task_ids.length > MAX_EXPANDED_TASK_IDS) {
      this.publish('conflict');
      return;
    }
    const patch = changes(this.base, projected);
    if (Object.keys(patch).length === 0) {
      if (Object.keys(this.pending).length) {
        this.pending = {};
        this.publish('saved');
      }
      return;
    }
    const request = new AbortController();
    this.request = request;
    this.sending = this.pending;
    this.pending = {};
    this.publish('saving');
    let stale = false;
    try {
      const { preferences } = await this.api.request(
        this.path,
        projectViewPreferencesResponseSchema,
        {
          method: 'PATCH',
          body: patch,
          csrf: true,
          version: this.base.version,
          signal: request.signal,
        },
      );
      if (request.signal.aborted) return;
      this.base = preferences;
      this.sending = {};
    } catch (failure) {
      if (aborted(failure) || request.signal.aborted) return;
      this.pending = combine(this.sending, this.pending);
      this.sending = {};
      stale =
        failure instanceof ApiFailure &&
        failure.code === 'conflict_stale_version';
      if (!stale) {
        this.publish('save-failed');
        return;
      }
    } finally {
      this.request = null;
    }
    if (stale) {
      // Rebase local fields and individual expansion changes without resending.
      await this.load('conflict');
    } else if (Object.keys(this.pending).length) {
      await this.flush();
    } else {
      this.publish('saved');
    }
  }
}
