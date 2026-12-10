import { useTranslation } from 'react-i18next';
import {
  activityListResponseSchema,
  type Activity,
} from '@arkebraid/contracts';
import { formatInstant } from '@arkebraid/i18n';
import type { ApiClient } from './api.js';
import {
  Collection,
  useCollection,
  type ReadPage,
} from './ProjectCollaboration.js';
import { validTimezone, type PreferenceDraft } from './preferences.js';

const readActivity: ReadPage<Activity> = async (api, path, signal) => {
  const result = await api.request(path, activityListResponseSchema, {
    signal,
  });
  return { items: result.activity, nextCursor: result.next_cursor };
};

export function ActivityView({
  api,
  projectId,
  draft,
  onTaskOpen,
}: {
  api: ApiClient;
  projectId: string;
  draft: PreferenceDraft;
  onTaskOpen: (id: string) => void;
}) {
  const { t } = useTranslation('collaboration');
  const collection = useCollection(
    api,
    `/projects/${projectId}/activity`,
    readActivity,
  );
  const base = `#projects/${projectId}`;
  const timezone = validTimezone(draft.timezone) ? draft.timezone : 'UTC';
  return (
    <div data-testid="activity-view">
      <Collection
        title={t('activity')}
        empty={t('activityEmpty')}
        more={t('activityMore')}
        collection={collection}
        render={(item) => (
          <article
            className="content-card question-record"
            data-testid={`activity-row-${item.id}`}
          >
            <h3>{t(`events.${item.event}`)}</h3>
            <p className="task-subtitle">
              {item.actor ? (
                <>
                  <span className="user-content">
                    {item.actor.display_name}
                  </span>
                  {' · '}
                </>
              ) : null}
              <time dateTime={item.created_at}>
                {formatInstant(item.created_at, draft.locale, timezone)}
              </time>
            </p>
            {item.subject_kind === 'task' && (
              <button
                className="button button-secondary mt-3"
                type="button"
                onClick={() => onTaskOpen(item.subject_id)}
              >
                {t('openTask')}
              </button>
            )}
            {item.subject_kind === 'question' && (
              <a
                className="button button-secondary mt-3"
                href={`${base}/questions/${item.subject_id}`}
              >
                {t('openQuestion')}
              </a>
            )}
            {item.subject_kind === 'idea' && (
              <a
                className="button button-secondary mt-3"
                href={`${base}/ideas/${item.subject_id}`}
              >
                {t('openIdea')}
              </a>
            )}
          </article>
        )}
      />
    </div>
  );
}
