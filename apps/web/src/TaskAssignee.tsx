import { useTranslation } from 'react-i18next';
import {
  questionRecipientListResponseSchema,
  type QuestionRecipient,
  type Task,
} from '@arkebraid/contracts';
import type { ApiClient } from './api.js';
import { ErrorNotice } from './components.js';
import type { TaskEditDraft } from './drafts.js';
import { useCollection, type ReadPage } from './ProjectCollaboration.js';

const readAssignees: ReadPage<QuestionRecipient> = async (
  api,
  path,
  signal,
) => {
  const page = await api.request(path, questionRecipientListResponseSchema, {
    signal,
  });
  return { items: page.recipients, nextCursor: page.next_cursor };
};

export function TaskAssignee({
  api,
  task,
  actorId,
  value,
  disabled,
  onChange,
}: {
  api: ApiClient;
  task: Task;
  actorId: string;
  value: TaskEditDraft;
  disabled: boolean;
  onChange: (patch: Partial<TaskEditDraft>) => void;
}) {
  const { t } = useTranslation(['tasks', 'taskPlanning']);
  // Both task assignment and addressed questions require an active project writer.
  const assignees = useCollection(
    api,
    `/projects/${task.project_id}/question-recipients`,
    readAssignees,
  );
  const foreign = task.assignee !== null && task.assignee.id !== actorId;
  const participants = assignees.items.filter((item) => item.id !== actorId);
  const selected =
    value.assigneeMode === 'participant' ? value.assigneeId : null;
  return (
    <div className="form-field">
      <label htmlFor="task-edit-assign">{t('assignee')}</label>
      <div className="select-wrap">
        <select
          id="task-edit-assign"
          data-testid="task-edit-assign"
          disabled={disabled}
          value={selected ?? value.assigneeMode}
          onChange={(event) => {
            const choice = event.target.value;
            if (
              choice === 'keep' ||
              choice === 'me' ||
              choice === 'unassigned'
            ) {
              onChange({ assigneeMode: choice });
              return;
            }
            const person = participants.find((item) => item.id === choice);
            if (person)
              onChange({
                assigneeMode: 'participant',
                assigneeId: person.id,
                assigneeLabel: person.display_name,
              });
          }}
        >
          {foreign && (
            <option value="keep">
              {t('keepAssignee', { name: task.assignee?.display_name ?? '' })}
            </option>
          )}
          <option value="me">{t('assignToMe')}</option>
          <option value="unassigned">{t('unassigned')}</option>
          {selected && !participants.some((item) => item.id === selected) && (
            <option value={selected}>{value.assigneeLabel}</option>
          )}
          {participants.map((item) => (
            <option key={item.id} value={item.id}>
              {item.display_name}
            </option>
          ))}
        </select>
      </div>
      {!disabled && assignees.error && (
        <ErrorNotice code={assignees.error} onRetry={assignees.retry} />
      )}
      {!disabled && assignees.nextCursor && (
        <button
          type="button"
          className="text-button"
          disabled={assignees.busy}
          onClick={assignees.more}
        >
          {t(assignees.busy ? 'loadingMore' : 'taskPlanning:moreAssignees')}
        </button>
      )}
    </div>
  );
}
