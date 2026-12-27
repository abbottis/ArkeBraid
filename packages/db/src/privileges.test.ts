import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const provisioningSql = readFileSync(
  fileURLToPath(
    new URL('../../../scripts/provision-db-roles.sql', import.meta.url),
  ),
  'utf8',
);

const auditTables = [
  'activity_log',
  'answer_revisions',
  'comments',
  'context_snapshots',
  'context_snapshot_texts',
  'decision_events',
  'decision_revision_links',
  'decision_revisions',
  'project_context_policies',
  'question_events',
  'task_progress',
  'task_completions',
  'task_evidence',
  'task_submissions',
] as const;

const operationalTables = [
  'auth_accounts',
  'auth_rate_limits',
  'claims',
  'idempotency_records',
  'idea_labels',
  'ideas',
  'manual_blockers',
  'memberships',
  'mfa_recovery_codes',
  'mfa_totp_factors',
  'notification_channel_challenges',
  'notification_channels',
  'notification_deliveries',
  'notifications',
  'oidc_identities',
  'preferences',
  'principals',
  'project_access',
  'project_labels',
  'project_saved_views',
  'project_view_preferences',
  'projects',
  'questions',
  'sessions',
  'task_dependencies',
  'task_external_links',
  'task_labels',
  'tasks',
  'user_invitations',
  'webhook_deliveries',
  'webhook_endpoints',
  'workspaces',
] as const;

describe('provisioning SQL static contract', () => {
  it('creates a non-privileged runtime identity without a password', () => {
    expect(provisioningSql).toContain('CREATE ROLE arkebraid_runtime');
    for (const flag of [
      'NOSUPERUSER',
      'NOCREATEDB',
      'NOCREATEROLE',
      'NOBYPASSRLS',
      'NOREPLICATION',
    ]) {
      expect(provisioningSql).toContain(flag);
    }
    expect(provisioningSql).not.toMatch(/\bWITH\s+PASSWORD\b/i);
    expect(provisioningSql).not.toMatch(/\bPASSWORD\s+['"]/i);
  });

  it('grants the runtime role schema usage but not schema creation', () => {
    expect(provisioningSql).toContain(
      'REVOKE ALL PRIVILEGES ON SCHEMA public FROM arkebraid_runtime;',
    );
    expect(provisioningSql).toContain(
      'GRANT USAGE ON SCHEMA public TO arkebraid_runtime;',
    );
    expect(provisioningSql).not.toContain(
      'GRANT CREATE ON SCHEMA public TO arkebraid_runtime;',
    );
  });

  it('grants ledger read only to the runtime role', () => {
    expect(provisioningSql).toContain(
      'GRANT SELECT ON TABLE public.arkebraid_migrations TO "arkebraid_runtime";',
    );
    for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
      expect(provisioningSql).not.toContain(
        `${privilege} ON TABLE public.arkebraid_migrations TO "arkebraid_runtime"`,
      );
    }
  });

  it('grants append and read, but no audit mutation, on audit tables', () => {
    for (const table of auditTables) {
      expect(provisioningSql).toContain(
        `GRANT SELECT, INSERT ON TABLE public.${table} TO "arkebraid_runtime";`,
      );
      for (const privilege of ['UPDATE', 'DELETE', 'TRUNCATE']) {
        expect(provisioningSql).not.toContain(
          `GRANT SELECT, INSERT, ${privilege} ON TABLE public.${table}`,
        );
        expect(provisioningSql).not.toContain(
          `${privilege} ON TABLE public.${table} TO "arkebraid_runtime"`,
        );
      }
    }
  });

  it('grants normal DML without TRUNCATE on operational tables', () => {
    for (const table of operationalTables) {
      expect(provisioningSql).toContain(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.${table} TO "arkebraid_runtime";`,
      );
      expect(provisioningSql).not.toContain(
        `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.${table}`,
      );
    }
  });

  it('does not add RLS, content deletion, ownership changes or automatic schema rewrites', () => {
    expect(provisioningSql).not.toMatch(/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i);
    expect(provisioningSql).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(provisioningSql).not.toMatch(/\bDROP\s+(TABLE|SCHEMA|ROLE)\b/i);
    expect(provisioningSql).not.toMatch(/OWNER\s+TO/i);
  });
});
