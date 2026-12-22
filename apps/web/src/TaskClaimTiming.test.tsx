import { createI18n, type Locale } from '@arkebraid/i18n';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TaskClaimTiming,
  type TaskClaimTimingProps,
} from './TaskClaimTiming.js';

const acquiredAt = '2024-01-01T00:00:00.000Z';
const base = Date.parse(acquiredAt);

async function render(
  locale: Locale,
  overrides: Partial<TaskClaimTimingProps> = {},
  now: number = base + 3 * 60_000 + 5_000,
): Promise<string> {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const i18n = await createI18n(locale);
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskClaimTiming
        acquiredAt={acquiredAt}
        lastProgressAt={null}
        locale={locale}
        timezone="UTC"
        {...overrides}
      />
    </I18nextProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('task claim timing', () => {
  it('labels the relative ages as approximate and shows the exact zone and instant', async () => {
    const markup = await render('en');
    expect(markup).toContain('task-claim-approximate');
    expect(markup).toContain('Approximate, based on the device clock');
    expect(markup).toContain('Claim started 3 minutes ago');
    expect(markup).toContain('No saved progress yet');
    expect(markup).toContain('task-claim-timezone');
    expect(markup).toContain('Actual time zone: UTC');
    expect(markup).toContain('Started Jan 1, 2024, 12:00:00 AM');
  });

  it('renders the relative wording in German, Spanish and French', async () => {
    const de = await render('de');
    expect(de).toContain('Ungefähr, basierend auf der Geräteuhr');
    expect(de).toContain('Übernahme gestartet vor 3 Minuten');
    expect(de).toContain('Tatsächliche Zeitzone: UTC');
    expect(de).toContain('Gestartet 01.01.2024, 00:00:00');

    const es = await render('es');
    expect(es).toContain('Aproximado, según el reloj del dispositivo');
    expect(es).toContain('Asignación iniciada hace 3 minutos');
    expect(es).toContain('Zona horaria real: UTC');

    const fr = await render('fr');
    expect(fr).toContain('Approximatif, selon l’horloge de l’appareil');
    expect(fr).toContain('Prise en charge démarrée il y a 3 minutes');
    expect(fr).toContain('Fuseau horaire réel : UTC');
  });

  it('falls back to UTC in the disclosure for an invalid time zone', async () => {
    const markup = await render('en', { timezone: 'Not/AZone' });
    expect(markup).toContain('Actual time zone: UTC');
  });

  it('shows the last progress age and keeps a null progress timestamp neutral', async () => {
    const withProgress = await render(
      'en',
      { lastProgressAt: new Date(base + 120_000).toISOString() },
      base + 300_000,
    );
    expect(withProgress).toContain('Last progress 3 minutes ago');
    expect(withProgress).toContain('Last saved Jan 1, 2024, 12:02:00 AM');
    expect(withProgress).not.toContain('No saved progress yet');

    const withoutProgress = await render('en');
    expect(withoutProgress).toContain('No saved progress yet');
  });

  it('uses a neutral fallback for malformed and future timestamps', async () => {
    const malformed = await render('en', { acquiredAt: 'yesterday' });
    expect(malformed).toContain('Elapsed time unavailable');
    expect(malformed).not.toContain('Claim started');

    const future = await render('en', {
      acquiredAt: new Date(base + 600_000).toISOString(),
    });
    expect(future).toContain('Elapsed time unavailable');
    expect(future).not.toContain('Claim started');
  });

  it('rolls the relative age over minute, hour and day boundaries', async () => {
    const minute = await render('en', {}, base + 60_000);
    expect(minute).toContain('Claim started 1 minute ago');

    const hour = await render('en', {}, base + 3_600_000);
    expect(hour).toContain('Claim started 1 hour ago');

    const day = await render('en', {}, base + 86_400_000);
    expect(day).toContain('Claim started 1 day ago');
  });

  it('uses numeric elapsed wording for a full day plus minutes on both ages', async () => {
    // 2024-01-01T23:59:00Z to 2024-01-03T00:01:00Z is 24h02m: a day bucket, but
    // not the calendar-relative "yesterday".
    const now = Date.parse('2024-01-03T00:01:00.000Z');
    const started = '2024-01-01T23:59:00.000Z';
    const markup = await render(
      'en',
      { acquiredAt: started, lastProgressAt: started },
      now,
    );
    expect(markup).toContain('Claim started 1 day ago');
    expect(markup).toContain('Last progress 1 day ago');
    expect(markup).not.toContain('yesterday');
  });

  it('shows the instant-specific UTC offset inside the disclosure across a DST change', async () => {
    const now = Date.parse('2024-10-27T02:30:00.000Z');
    const summer = await render(
      'en',
      { acquiredAt: '2024-10-27T00:30:00.000Z', timezone: 'Europe/Berlin' },
      now,
    );
    expect(summer).toContain('Actual time zone: Europe/Berlin');
    expect(summer).toContain('Started Oct 27, 2024, 2:30:00 AM (UTC+02:00)');

    // The same local time occurs again an hour later in the repeated hour;
    // only the instant-specific offset distinguishes the two disclosures.
    const winter = await render(
      'en',
      { acquiredAt: '2024-10-27T01:30:00.000Z', timezone: 'Europe/Berlin' },
      now,
    );
    expect(winter).toContain('Started Oct 27, 2024, 2:30:00 AM (UTC+01:00)');
  });

  it('renders the neutral fallback for an impossible authored calendar day', async () => {
    const markup = await render('en', { acquiredAt: '2026-02-31T12:00:00Z' });
    expect(markup).toContain('Elapsed time unavailable');
    expect(markup).toContain('Exact time unavailable');
    // JavaScript would roll 2026-02-31 over to March 3; it must not be shown.
    expect(markup).not.toContain('Mar 3, 2026');
    expect(markup).not.toContain('Feb 3, 2026');
  });
});
