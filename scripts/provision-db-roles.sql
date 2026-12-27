-- Run with psql as a cluster administrator on the dedicated ArkeBraid database
-- after the migration identity, which owns the database and its schema objects,
-- has applied this release's migrations. Reapply the grants after upgrades.
-- Configure the runtime login credential separately using a protected method.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'arkebraid_runtime') THEN
    CREATE ROLE arkebraid_runtime
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_roles AS runtime
    WHERE runtime.rolname = 'arkebraid_runtime'
      AND (
        runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole
        OR runtime.rolbypassrls OR runtime.rolreplication OR NOT runtime.rolcanlogin
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = runtime.oid)
        OR EXISTS (SELECT 1 FROM pg_database
                   WHERE datname = current_database() AND datdba = runtime.oid)
        OR EXISTS (SELECT 1 FROM pg_namespace
                   WHERE nspname = 'public' AND nspowner = runtime.oid)
        OR EXISTS (SELECT 1 FROM pg_class AS relation
                   JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
                   WHERE namespace.nspname = 'public' AND relation.relowner = runtime.oid)
      )
  ) THEN
    RAISE EXCEPTION 'arkebraid_runtime has ownership, role membership, or unsafe attributes';
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SCHEMA public FROM arkebraid_runtime;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM arkebraid_runtime;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM arkebraid_runtime;

GRANT CONNECT ON DATABASE :"DBNAME" TO arkebraid_runtime;
GRANT USAGE ON SCHEMA public TO arkebraid_runtime;

-- Readiness verification reads the ledger only; it must never write it.
GRANT SELECT ON TABLE public.arkebraid_migrations TO "arkebraid_runtime";

-- Append-only audit tables: the runtime may insert new records and read them.
-- UPDATE, DELETE and TRUNCATE are not granted (and audit triggers reject them
-- even if a deployment later adds a grant).
GRANT SELECT, INSERT ON TABLE public.activity_log TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.answer_revisions TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.comments TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.question_events TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_progress TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.decision_events TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.decision_revision_links TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.decision_revisions TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.project_review_policies TO "arkebraid_runtime";
-- A context snapshot is an immutable, bounded record of one claim's scoped
-- selectors. The runtime may read it and insert exactly one per claim; UPDATE,
-- DELETE and TRUNCATE are rejected by an append-only trigger.
GRANT SELECT, INSERT ON TABLE public.context_snapshots TO "arkebraid_runtime";
-- The opt-in context policy and its retained text are append-only as well:
-- a policy change appends a revision and a capture appends exactly one text
-- row per claim, so the runtime needs only SELECT and INSERT.
GRANT SELECT, INSERT ON TABLE public.project_context_policies TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.context_snapshot_texts TO "arkebraid_runtime";

-- Operational tables: normal application DML without TRUNCATE or DDL.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_accounts TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.auth_rate_limits TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.claims TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE ON TABLE public.decisions TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.idempotency_records TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.idea_labels TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ideas TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.manual_blockers TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.memberships TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mfa_recovery_codes TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mfa_totp_factors TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_channel_challenges TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_channels TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_deliveries TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.oidc_identities TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.preferences TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.principals TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_access TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_labels TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_saved_views TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.project_view_preferences TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.projects TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.questions TO "arkebraid_runtime";
-- Recurrence occurrences are append-only: a real materialisation inserts the
-- verified task link once and nothing later rewrites it.
GRANT SELECT, INSERT ON TABLE public.recurrence_occurrences TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE ON TABLE public.reminder_preferences TO "arkebraid_runtime";
-- Occurrences are append-only apart from the one future atomic link: the
-- runtime may set notification_id but never rewrite the occurrence identity.
GRANT SELECT, INSERT ON TABLE public.reminder_occurrences TO "arkebraid_runtime";
GRANT UPDATE (notification_id) ON TABLE public.reminder_occurrences TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sessions TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_completions TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_dependencies TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_evidence TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_review_decisions TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_reviews TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_external_links TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_labels TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.task_review_pending TO "arkebraid_runtime";
-- A series is mutable (state, pointer and bounded cursor) but never deleted:
-- ending is a state, and its revisions are append-only configuration, so the
-- runtime may only read them and insert the next revision when an edit
-- advances the current pointer.
GRANT SELECT, INSERT ON TABLE public.task_series TO "arkebraid_runtime";
GRANT UPDATE (current_revision, state, version, next_local_date, skipped_through_local_date) ON TABLE public.task_series TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_series_revisions TO "arkebraid_runtime";
GRANT SELECT, INSERT ON TABLE public.task_submissions TO "arkebraid_runtime";
-- A template snapshot is insert-only: the runtime may read and insert, and may
-- update only the metadata, status, version, timestamp and archive columns.
-- The payload, identity, kind and project scope are never updatable.
GRANT SELECT, INSERT ON TABLE public.task_templates TO "arkebraid_runtime";
GRANT UPDATE (name, description, state, version, updated_at, archived_at, archived_by_id) ON TABLE public.task_templates TO "arkebraid_runtime";
-- A milestone is a mutable planning group but is never deleted: archiving is a
-- state, so the runtime may read and insert, and may update only the authored
-- metadata, target, version, timestamp and archive columns. Identity and scope
-- are never updatable.
GRANT SELECT, INSERT ON TABLE public.project_milestones TO "arkebraid_runtime";
GRANT UPDATE (name, description, target_date, state, version, updated_at, archived_at, archived_by_id) ON TABLE public.project_milestones TO "arkebraid_runtime";
-- A task-to-milestone link is an immutable scoped association: membership may
-- be added or cleared, never rewritten.
GRANT SELECT, INSERT, DELETE ON TABLE public.task_milestone_links TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tasks TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_invitations TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.webhook_deliveries TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.webhook_endpoints TO "arkebraid_runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.workspaces TO "arkebraid_runtime";

COMMIT;
