import { useTranslation } from 'react-i18next';
import type { TaskReadiness } from '@arkebraid/contracts';

export function TaskReadinessSummary({
  readiness,
  pendingReview = false,
}: {
  readiness: TaskReadiness;
  /** A review request is waiting, so handoff readiness is not the whole story. */
  pendingReview?: boolean;
}) {
  const { t } = useTranslation('tasks');
  return (
    <section
      className="task-readiness"
      aria-label={t('readinessTitle')}
      data-testid="task-readiness"
    >
      <h3>{t('readinessTitle')}</h3>
      {readiness.ready_for_handoff ? (
        <p className="readiness-ok" data-testid="task-readiness-status">
          {t('readinessReady')}
        </p>
      ) : (
        <>
          <p className="readiness-warn" data-testid="task-readiness-status">
            {t('readinessNeedsAttention', { mode: readiness.policy_mode })}
          </p>
          <ul className="readiness-missing-list">
            {readiness.missing.map((item) => (
              <li key={item} data-testid={`task-readiness-missing-${item}`}>
                {t(`readinessMissing_${item}`)}
              </li>
            ))}
          </ul>
        </>
      )}
      {pendingReview && (
        <p className="readiness-warn" data-testid="task-readiness-review">
          {t('reviewWaiting')}
        </p>
      )}
    </section>
  );
}
