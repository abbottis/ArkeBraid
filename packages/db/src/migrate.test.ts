import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadMigrationManifest } from './migrate.js';

interface JournalEntry {
  idx: number;
  tag: string;
}

async function withTempDirectory(
  callback: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'arkebraid-db-test-'));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function writeManifest(
  directory: string,
  entries: readonly JournalEntry[],
  sqlByTag: Readonly<Record<string, string>>,
): Promise<void> {
  await mkdir(join(directory, 'meta'), { recursive: true });
  await writeFile(
    join(directory, 'meta', '_journal.json'),
    JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: entries.map((entry) => ({
        idx: entry.idx,
        version: '7',
        when: 1,
        tag: entry.tag,
        breakpoints: true,
      })),
    }),
  );

  for (const [tag, sql] of Object.entries(sqlByTag)) {
    await writeFile(join(directory, `${tag}.sql`), sql);
  }
}

describe('loadMigrationManifest', () => {
  it('loads a valid manifest and SHA-256 checksums the exact SQL bytes', async () => {
    await withTempDirectory(async (directory) => {
      const sql = 'CREATE TABLE "thing" (id integer);\n';
      await writeManifest(directory, [{ idx: 0, tag: '0000_test' }], {
        '0000_test': sql,
      });

      const manifest = await loadMigrationManifest(directory);
      expect(manifest.entries).toHaveLength(1);
      expect(manifest.entries[0]).toMatchObject({ idx: 0, tag: '0000_test' });
      expect(manifest.entries[0]?.checksum).toBe(
        createHash('sha256').update(sql).digest('hex'),
      );
      expect(manifest.entries[0]?.sql).toBe(sql);
    });
  });

  it('rejects an empty migration manifest', async () => {
    await withTempDirectory(async (directory) => {
      await mkdir(join(directory, 'meta'), { recursive: true });
      await writeFile(
        join(directory, 'meta', '_journal.json'),
        JSON.stringify({ version: '7', dialect: 'postgresql', entries: [] }),
      );
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /at least one migration/,
      );
    });
  });

  it('rejects an unknown journal version', async () => {
    await withTempDirectory(async (directory) => {
      await mkdir(join(directory, 'meta'), { recursive: true });
      await writeFile(
        join(directory, 'meta', '_journal.json'),
        JSON.stringify({
          version: '6',
          dialect: 'postgresql',
          entries: [
            {
              idx: 0,
              version: '6',
              when: 1,
              tag: '0000_test',
              breakpoints: true,
            },
          ],
        }),
      );
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /version must be 7/,
      );
    });
  });

  it('requires the tag numeric prefix to match the journal idx', async () => {
    await withTempDirectory(async (directory) => {
      await writeManifest(directory, [{ idx: 0, tag: '0001_test' }], {
        '0001_test': 'SELECT 1;',
      });
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /does not match journal idx/,
      );
    });
  });

  it('rejects a missing SQL file', async () => {
    await withTempDirectory(async (directory) => {
      await writeManifest(directory, [{ idx: 0, tag: '0000_missing' }], {});
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /SQL file not found/i,
      );
    });
  });

  it('rejects an extra SQL file', async () => {
    await withTempDirectory(async (directory) => {
      await writeManifest(directory, [{ idx: 0, tag: '0000_test' }], {
        '0000_test': 'SELECT 1;',
      });
      await writeFile(join(directory, '9999_extra.sql'), 'SELECT 1;');
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /unexpected SQL/,
      );
    });
  });

  it('rejects non-contiguous journal indexes', async () => {
    await withTempDirectory(async (directory) => {
      await writeManifest(directory, [{ idx: 1, tag: '0001_test' }], {
        '0001_test': 'SELECT 1;',
      });
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /contiguous/,
      );
    });
  });

  it('rejects unsafe tags', async () => {
    await withTempDirectory(async (directory) => {
      await mkdir(join(directory, 'meta'), { recursive: true });
      await writeFile(
        join(directory, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'postgresql',
          entries: [
            {
              idx: 0,
              version: '7',
              when: 1,
              tag: '../evil',
              breakpoints: true,
            },
          ],
        }),
      );
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /tag is invalid/,
      );
    });
  });

  it('rejects a non-PostgreSQL dialect', async () => {
    await withTempDirectory(async (directory) => {
      await mkdir(join(directory, 'meta'), { recursive: true });
      await writeFile(
        join(directory, 'meta', '_journal.json'),
        JSON.stringify({
          version: '7',
          dialect: 'sqlite',
          entries: [
            {
              idx: 0,
              version: '7',
              when: 1,
              tag: '0000_test',
              breakpoints: true,
            },
          ],
        }),
      );
      await writeFile(join(directory, '0000_test.sql'), 'SELECT 1;');
      await expect(loadMigrationManifest(directory)).rejects.toThrow(
        /postgresql dialect/,
      );
    });
  });

  it('loads the repository foundation manifest by default', async () => {
    const manifest = await loadMigrationManifest();
    expect(manifest.entries.map((entry) => entry.tag)).toEqual([
      '0000_foundation',
      '0001_authentication',
      '0002_audit_integrity',
      '0003_preference_versions',
      '0004_core_tasks',
      '0005_execution_claims',
      '0006_questions_handoffs',
      '0007_task_hierarchy',
      '0008_task_readiness',
      '0009_idea_inbox',
      '0010_comments_activity',
      '0011_project_view_preferences',
      '0012_inbox_notifications',
      '0013_outbox_delivery_state',
      '0014_notification_delivery_payload',
      '0015_project_saved_views',
      '0016_project_labels',
      '0017_outgoing_webhooks',
      '0018_task_external_links',
      '0019_claim_activity_and_readiness',
      '0020_handoff_receipts_and_task_activity',
      '0021_human_subusers_roles',
      '0022_user_invitations_and_subuser_notifications',
      '0023_stronger_signin',
      '0024_cross_project_dependencies',
      '0025_decision_records',
      '0026_artifact_references',
      '0027_agent_capability_presets',
      '0028_task_evidence',
      '0029_task_review_kernel',
      '0030_review_notifications',
      '0031_task_reminders',
      '0032_recurring_work',
      '0033_v6_recurrence_provenance',
      '0034_task_templates',
      '0035_milestone_planning',
      '0036_context_snapshots',
      '0037_context_policy',
      '0038_task_estimate_minutes',
    ]);
  });

  it('preserves the exact SQL bytes of every migration released before the idea inbox', async () => {
    const manifest = await loadMigrationManifest();
    expect(manifest.entries.slice(0, 9).map((entry) => entry.checksum)).toEqual(
      [
        'fd34eaaa063dd5940b4e92b6181d53033ffd3f8477b5368b3be69e83a312ae60',
        '70360a1b02bc93123c1508959974c2cc08c0a9f33d73f8b019f40c90a1e61324',
        '4e6faa94ecc214d51cee26127aa413de9a8513405aa9fc5584a8c8ae33b9950a',
        '77d06fcfe4067c2961979487fdd0cf34238165f8e4a258519ccbcc3f9ee02ce4',
        'f09b97052784b3c830c0ff84f16c2f439e743d5b170b1d2e623eb1167373bba4',
        '459c9ca7f336c836ef9754447e956d7a70c0c5d7f49dad3d81d9faa65bef32c2',
        'de9a69d39390eb771617c430a5cac406293dd0f3d65ce6f90fdbe9845d9b1cfe',
        'f9932f6044f1f59b984b9bea078932397330c317ef3a8aef7bcdecc93f6991c6',
        '65f2ad22547cdef5a6f4ed6890d6c4dcf33d4e3f2bb75656e293b4c9306115f0',
      ],
    );
  });

  it('preserves released Drizzle snapshots so future diffs extend the correct history', async () => {
    const expected = [
      '083fa0d21907daf161aa50a335e0d71b00c9d3ca3b09c485df8afb226ec97f30',
      '50f163688d75c8358f11aa7a4bf9391c4263c0ed220ba44b25f165960c196068',
      '6e666eaba7a44e067c041940a2d675ec928d2b653bca79ac97c3cf2a55fc6940',
      '1951557ebe85bdb7c3f73d80d8f56a5b146871b70988db29dcf564d9070288cf',
      'a694178517a578299c86003703ab90def57bf05cacfc2cb65a736a77183b244b',
      '906afbfe93ae891f00d287975ed9a8f03bc2de5e6bc47c3e2b528fdd4fdcf8ec',
      '7ba791f98463aaa99fed3fdef3945d4d7635515719b9b2c9f11407856e5df578',
      '4f215911507fa8fac48c1c66082e2fb1c595791d1e0b4150c8240a95b1ca4345',
      'c4270d6d398c471a7ba793684ac27661cf0700cef031f409b014d3c9bd3b85f4',
    ];
    const checksums = await Promise.all(
      expected.map(async (_checksum, idx) => {
        const snapshot = await readFile(
          new URL(
            `../migrations/meta/000${idx}_snapshot.json`,
            import.meta.url,
          ),
        );
        return createHash('sha256').update(snapshot).digest('hex');
      }),
    );
    expect(checksums).toEqual(expected);
  });

  it('keeps the new template snapshot forward-only with strict typed checks', async () => {
    const sql = await readFile(
      new URL('../migrations/0034_task_templates.sql', import.meta.url),
      'utf8',
    );
    expect(sql).toContain('CREATE TABLE "task_templates"');
    expect(sql).toContain('task_templates_workspace_project_keyset_idx');
    // Missing, JSON-null or stringified discriminators must fail, not pass a
    // NULL CHECK result.
    expect(sql).toContain('is not distinct from to_jsonb(');
    // Code-point limits are backstopped with encoding-independent byte bounds.
    expect(sql).toContain('octet_length(');
    expect(sql).not.toContain('char_length(');
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN|CONSTRAINT)/i);
    const altered = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(altered)).toEqual(new Set(['task_templates']));
  });

  it('keeps the new milestone snapshot forward-only with scoped links', async () => {
    const sql = await readFile(
      new URL('../migrations/0035_milestone_planning.sql', import.meta.url),
      'utf8',
    );
    expect(sql).toContain('CREATE TABLE "project_milestones"');
    expect(sql).toContain('CREATE TABLE "task_milestone_links"');
    expect(sql).toContain('project_milestones_workspace_project_keyset_idx');
    expect(sql).toContain('task_milestone_links_project_milestone_idx');
    // A milestone target is an authored calendar day with no year zero and
    // no value beyond 9999-12-31.
    expect(sql).toContain("date '0001-01-01'");
    expect(sql).toContain("date '9999-12-31'");
    // Code-point limits are backstopped with encoding-independent byte bounds.
    expect(sql).toContain('octet_length(');
    expect(sql).not.toContain('char_length(');
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN|CONSTRAINT)/i);
    const created = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(created)).toEqual(
      new Set(['project_milestones', 'task_milestone_links']),
    );
    const altered = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(new Set(altered)).toEqual(
      new Set(['project_milestones', 'task_milestone_links']),
    );
  });

  it('preserves all nine released journal entries before appending a migration', async () => {
    const journal = JSON.parse(
      await readFile(
        new URL('../migrations/meta/_journal.json', import.meta.url),
        'utf8',
      ),
    ) as { entries: unknown[] };
    expect(
      createHash('sha256')
        .update(JSON.stringify(journal.entries.slice(0, 9)))
        .digest('hex'),
    ).toBe('16e991b52dc81a20b4c73205fee4522884c2eb28dc73626bd1c8c6917add47d6');
  });
});
