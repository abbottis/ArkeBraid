import { useTranslation } from 'react-i18next';
import { formatUtcOffset, type Locale } from '@arkebraid/i18n';
import { formatClaimElapsed, useClaimTimingNow } from './claimTiming.js';
import { formatTaskInstant, parseTaskInstant } from './taskInstant.js';
import { validTimezone } from './preferences.js';

export interface TaskClaimTimingProps {
  acquiredAt: string;
  lastProgressAt: string | null;
  locale: Locale;
  timezone: string;
}

/**
 * Relative age of an active claim and of its last recorded progress, with the
 * exact instants and the effective time zone in a native keyboard- and
 * touch-operable disclosure.
 *
 * The relative values come from this device's clock, so they are labelled
 * approximate. Ages are observations about recorded timestamps only: they never
 * imply that a process is alive, crashed, expiring or needs intervention, and
 * they are not used to drive any request.
 */
export function TaskClaimTiming({
  acquiredAt,
  lastProgressAt,
  locale,
  timezone,
}: TaskClaimTimingProps) {
  const { t } = useTranslation('tasks');
  const now = useClaimTimingNow();
  const zone = validTimezone(timezone) ? timezone : 'UTC';
  const preferences = { locale, timezone: zone };
  const claimAge = formatClaimElapsed(acquiredAt, now, locale);
  const progressAge =
    lastProgressAt === null
      ? null
      : formatClaimElapsed(lastProgressAt, now, locale);
  // The local value alone cannot distinguish the repeated hour of a
  // daylight-saving fall-back, so each exact line also carries its own offset.
  const claimInstant = parseTaskInstant(acquiredAt);
  const progressInstant =
    lastProgressAt === null ? null : parseTaskInstant(lastProgressAt);

  return (
    <div className="task-claim-timing">
      <span
        className="task-claim-approximate"
        data-testid="task-claim-approximate"
      >
        {t('claimApproximate')}
      </span>
      <span data-testid="task-claim-age">
        {claimAge === null
          ? t('claimAgeUnavailable')
          : t('claimStartedRelative', { age: claimAge })}
      </span>
      <span data-testid="task-progress-age">
        {lastProgressAt === null
          ? t('noSavedProgress')
          : progressAge === null
            ? t('claimAgeUnavailable')
            : t('lastProgressRelative', { age: progressAge })}
      </span>
      <details className="task-claim-exact">
        <summary>{t('claimExactTimes')}</summary>
        <p data-testid="task-claim-timezone">{t('claimTimezone', { zone })}</p>
        <p data-testid="task-claim-started">
          {claimInstant === null
            ? t('claimInstantUnavailable')
            : `${t('claimStartedAt', {
                time: formatTaskInstant(acquiredAt, preferences),
              })} (${formatUtcOffset(claimInstant, zone)})`}
        </p>
        <p data-testid="task-claim-last-saved">
          {lastProgressAt === null
            ? t('noSavedProgress')
            : progressInstant === null
              ? t('claimInstantUnavailable')
              : `${t('lastSavedAt', {
                  time: formatTaskInstant(lastProgressAt, preferences),
                })} (${formatUtcOffset(progressInstant, zone)})`}
        </p>
      </details>
    </div>
  );
}
