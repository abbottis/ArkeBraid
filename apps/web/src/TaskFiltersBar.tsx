import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  Task,
  TaskLabelSummary,
  TaskTriageBucket,
} from '@arkebraid/contracts';
import { lifecycleKey } from './TaskHierarchy.js';

export interface TaskFiltersBarProps {
  surfaceControlRef?: RefObject<HTMLSelectElement | null>;
  surface: 'list' | 'board';
  boardSort: 'manual' | 'priority';
  lifecycle: '' | Task['lifecycle'];
  assignee: '' | 'mine' | 'unassigned';
  trashed: boolean;
  mode: 'tree' | 'flat';
  labelId: string;
  triage: '' | TaskTriageBucket;
  labels: readonly TaskLabelSummary[];
  onSurfaceChange: (surface: 'list' | 'board') => void;
  onBoardSortChange: (sort: 'manual' | 'priority') => void;
  onLifecycleChange: (lifecycle: '' | Task['lifecycle']) => void;
  onAssigneeChange: (assignee: '' | 'mine' | 'unassigned') => void;
  onTrashedChange: (trashed: boolean) => void;
  onModeChange: (mode: 'tree' | 'flat') => void;
  onLabelChange: (labelId: string) => void;
  onTriageChange: (triage: '' | TaskTriageBucket) => void;
}

export function TaskFiltersBar({
  surfaceControlRef,
  surface,
  boardSort,
  lifecycle,
  assignee,
  trashed,
  mode,
  labelId,
  triage,
  labels,
  onSurfaceChange,
  onBoardSortChange,
  onLifecycleChange,
  onAssigneeChange,
  onTrashedChange,
  onModeChange,
  onLabelChange,
  onTriageChange,
}: TaskFiltersBarProps) {
  const { t } = useTranslation(['tasks', 'taskPlanning', 'taskMovement']);
  return (
    <div className="task-filters">
      <div className="control-field">
        <label htmlFor="task-surface">{t('taskMovement:view')}</label>
        <div className="select-wrap">
          <select
            ref={surfaceControlRef}
            id="task-surface"
            data-testid="task-surface"
            value={surface}
            onChange={(event) =>
              onSurfaceChange(event.target.value === 'board' ? 'board' : 'list')
            }
          >
            <option value="list">{t('taskMovement:list')}</option>
            <option value="board">{t('taskMovement:board')}</option>
          </select>
        </div>
      </div>
      {surface === 'board' ? (
        <div className="control-field">
          <label htmlFor="kanban-sort">{t('taskMovement:sort')}</label>
          <div className="select-wrap">
            <select
              id="kanban-sort"
              data-testid="kanban-sort"
              value={boardSort}
              onChange={(event) =>
                onBoardSortChange(
                  event.target.value === 'priority' ? 'priority' : 'manual',
                )
              }
            >
              <option value="manual">{t('taskMovement:manual')}</option>
              <option value="priority">{t('taskMovement:priority')}</option>
            </select>
          </div>
        </div>
      ) : (
        <>
          <div className="control-field">
            <label htmlFor="task-lifecycle-filter">
              {t('filterLifecycle')}
            </label>
            <div className="select-wrap">
              <select
                id="task-lifecycle-filter"
                data-testid="task-lifecycle-filter"
                value={lifecycle}
                onChange={(event) =>
                  onLifecycleChange(
                    event.target.value as '' | Task['lifecycle'],
                  )
                }
              >
                <option value="">{t('filterAll')}</option>
                {Object.entries(lifecycleKey).map(([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="control-field">
            <label htmlFor="task-assignee-filter">{t('filterAssignee')}</label>
            <div className="select-wrap">
              <select
                id="task-assignee-filter"
                data-testid="task-assignee-filter"
                value={assignee}
                onChange={(event) =>
                  onAssigneeChange(
                    event.target.value as '' | 'mine' | 'unassigned',
                  )
                }
              >
                <option value="">{t('filterAll')}</option>
                <option value="mine">{t('filterMine')}</option>
                <option value="unassigned">{t('filterUnassigned')}</option>
              </select>
            </div>
          </div>
          <div className="control-field">
            <label htmlFor="task-trash-filter">{t('trashTitle')}</label>
            <div className="select-wrap">
              <select
                id="task-trash-filter"
                data-testid="task-trash-filter"
                value={trashed ? 'true' : 'false'}
                onChange={(event) =>
                  onTrashedChange(event.target.value === 'true')
                }
              >
                <option value="false">{t('hideTrash')}</option>
                <option value="true">{t('showTrash')}</option>
              </select>
            </div>
          </div>
          <div className="control-field">
            <label htmlFor="task-list-mode">{t('taskPlanning:view')}</label>
            <div className="select-wrap">
              <select
                id="task-list-mode"
                data-testid="task-list-mode"
                value={mode}
                onChange={(event) =>
                  onModeChange(event.target.value === 'tree' ? 'tree' : 'flat')
                }
              >
                <option value="tree">{t('taskPlanning:tree')}</option>
                <option value="flat">{t('taskPlanning:flat')}</option>
              </select>
            </div>
          </div>
        </>
      )}
      {labels.length > 0 || labelId !== '' ? (
        <div className="control-field">
          <label htmlFor="task-label-filter">
            {t('taskPlanning:filterLabel')}
          </label>
          <div className="select-wrap">
            <select
              id="task-label-filter"
              data-testid="task-label-filter"
              value={labelId}
              onChange={(event) => onLabelChange(event.target.value)}
            >
              <option value="">{t('filterAll')}</option>
              {labels.map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
      <div className="control-field">
        <label htmlFor="task-triage-filter">
          {t('taskPlanning:filterTriage')}
        </label>
        <div className="select-wrap">
          <select
            id="task-triage-filter"
            data-testid="task-triage-filter"
            value={triage}
            onChange={(event) =>
              onTriageChange(event.target.value as '' | TaskTriageBucket)
            }
          >
            <option value="">{t('filterAll')}</option>
            <option value="ready_for_handoff">
              {t('taskPlanning:triageReadyForHandoff')}
            </option>
            <option value="waiting_clarification">
              {t('taskPlanning:triageWaitingClarification')}
            </option>
            <option value="blocked">{t('taskPlanning:triageBlocked')}</option>
          </select>
        </div>
      </div>
    </div>
  );
}
