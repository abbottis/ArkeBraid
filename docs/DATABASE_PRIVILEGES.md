# Database privilege separation

Use an existing object-owner identity for migrations and a dedicated
`arkebraid_runtime` login for the application and notification worker. The
runtime can use the schema and perform application DML. It has read access
to the migration ledger and append/read access to history tables.

The setup applies to a dedicated ArkeBraid database. A cluster administrator
can create the database with a non-superuser owner for a new installation.
For existing databases, keep the current object owner as the migration
identity. Changing ownership requires a separate maintenance operation.

Append-only history includes `answer_revisions`, `question_events`,
`task_progress`, `comments` and the three decision history tables
(`decision_revisions`, `decision_revision_links`, `decision_events`). The
runtime receives `SELECT, INSERT` on those tables only; `UPDATE`, `DELETE` and
`TRUNCATE` are neither granted nor permitted by the `reject_*_mutation()`
triggers. `decisions` itself is an operational table with normal application
DML.

1. Apply the release migrations with the object owner's connection.

   ```sh
   DATABASE_URL="$DATABASE_MIGRATION_URL" pnpm db:migrate
   ```

2. Use `psql` with a cluster administrator or a role allowed to create roles
   and manage the schema grants. Configure the connection through a
   protected service definition or `PG*` variables.

   ```sh
   psql -v ON_ERROR_STOP=1 -f scripts/provision-db-roles.sql
   ```

   The script refuses an existing runtime role with ownership, role
   memberships or administrative flags. Use `\password arkebraid_runtime`
   in psql to provision its password separately. Run the grant script after
   any upgrade that adds tables or changes the runtime's required privileges.

3. Set `DATABASE_MIGRATION_MODE=separate` for the app. Give the app and worker
   separate credentials from the migration process through the deployment's
   protected secret configuration. Keep the migration credential out of both
   runtime services.

4. Start the app after the migration and grant steps succeed. The startup
   checks the exact ledger contents before listening. The same check backs
   `/health/ready`.

The local Compose default stays `startup`. Image rollback requires a
schema-compatible release that can start using its configured migration mode.
Use the separate migration identity for database recovery and restores. See
[database and recovery](DATABASE.md).
