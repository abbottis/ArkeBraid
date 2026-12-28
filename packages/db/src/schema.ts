import type {
  NotificationDeliveryPayload,
  RecurrencePlanned,
  TemplateDocument,
} from '@arkebraid/contracts';
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check('workspaces_name_nonblank', sql`${table.name} ~ '[^[:space:]]'`),
  ],
);

export const principals = pgTable(
  'principals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    kind: text('kind', { enum: ['human', 'agent'] }).notNull(),
    displayName: text('display_name').notNull(),
    status: text('status', { enum: ['active', 'disabled'] })
      .default('active')
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('principals_workspace_id_id_unique').on(table.workspaceId, table.id),
    uniqueIndex('principals_workspace_agent_name_unique')
      .on(table.workspaceId, sql`lower(${table.displayName})`)
      .where(sql`${table.kind} = 'agent'`),
    check('principals_kind_valid', sql`${table.kind} in ('human', 'agent')`),
    check(
      'principals_display_name_nonblank',
      sql`${table.displayName} ~ '[^[:space:]]'`,
    ),
    check(
      'principals_status_valid',
      sql`${table.status} in ('active', 'disabled')`,
    ),
  ],
);

export const memberships = pgTable(
  'memberships',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.principalId] }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'memberships_workspace_principal_fk',
    }),
    check('memberships_role_valid', sql`${table.role} in ('owner', 'member')`),
    uniqueIndex('memberships_one_owner_per_workspace')
      .on(table.workspaceId)
      .where(sql`${table.role} = 'owner'`),
  ],
);

export const preferences = pgTable(
  'preferences',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    locale: text('locale', { enum: ['en', 'de', 'es', 'fr'] })
      .default('en')
      .notNull(),
    timezone: text('timezone').default('UTC').notNull(),
    theme: text('theme', { enum: ['system', 'light', 'dark'] })
      .default('system')
      .notNull(),
    version: integer('version').default(1).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.principalId] }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'preferences_workspace_membership_fk',
    }),
    check(
      'preferences_locale_valid',
      sql`${table.locale} in ('en', 'de', 'es', 'fr')`,
    ),
    check(
      'preferences_timezone_nonblank',
      sql`${table.timezone} ~ '[^[:space:]]'`,
    ),
    check(
      'preferences_theme_valid',
      sql`${table.theme} in ('system', 'light', 'dark')`,
    ),
    check('preferences_version_positive', sql`${table.version} > 0`),
  ],
);

/**
 * WP10 silent per-human reminder opt-in. An absent row means every kind is
 * off; the four flags are independent of the frozen preferences and of the
 * default inbox projection, and are never enabled implicitly.
 */
export const reminderPreferences = pgTable(
  'reminder_preferences',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    dueTasks: boolean('due_tasks').default(false).notNull(),
    unansweredQuestions: boolean('unanswered_questions')
      .default(false)
      .notNull(),
    reviewPending: boolean('review_pending').default(false).notNull(),
    staleProgress: boolean('stale_progress').default(false).notNull(),
    version: integer('version').default(1).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.principalId] }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'reminder_preferences_workspace_membership_fk',
    }),
    check('reminder_preferences_version_positive', sql`${table.version} > 0`),
  ],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    objective: text('objective').default('').notNull(),
    workingRules: text('working_rules').default('').notNull(),
    status: text('status', { enum: ['active', 'paused', 'archived'] })
      .default('active')
      .notNull(),
    version: integer('version').default(1).notNull(),
    nextTaskNumber: integer('next_task_number').default(1).notNull(),
    repoUrl: text('repo_url'),
    repoDefaultBranch: text('repo_default_branch'),
    repoMonorepoDir: text('repo_monorepo_dir'),
    readinessPolicy: jsonb('readiness_policy')
      .$type<{
        mode: 'advisory' | 'strict';
        require_description: boolean;
        require_acceptance_criteria: boolean;
      }>()
      .default({
        mode: 'advisory',
        require_description: true,
        require_acceptance_criteria: false,
      })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('projects_workspace_id_id_unique').on(table.workspaceId, table.id),
    index('projects_workspace_status_idx').on(table.workspaceId, table.status),
    check('projects_name_nonblank', sql`${table.name} ~ '[^[:space:]]'`),
    check(
      'projects_status_valid',
      sql`${table.status} in ('active', 'paused', 'archived')`,
    ),
    check('projects_version_positive', sql`${table.version} > 0`),
    check(
      'projects_readiness_policy_valid',
      sql`jsonb_typeof(${table.readinessPolicy}) = 'object' and ${table.readinessPolicy}->>'mode' in ('advisory', 'strict') and jsonb_typeof(${table.readinessPolicy}->'require_description') = 'boolean' and jsonb_typeof(${table.readinessPolicy}->'require_acceptance_criteria') = 'boolean'`,
    ),
    check(
      'projects_next_task_number_positive',
      sql`${table.nextTaskNumber} > 0`,
    ),
  ],
);

export const projectAccess = pgTable(
  'project_access',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    level: text('level', { enum: ['read', 'write'] }).notNull(),
    role: text('role', { enum: ['viewer', 'contributor', 'maintainer'] })
      .default('viewer')
      .notNull(),
    pullEnabled: boolean('pull_enabled').default(false).notNull(),
    preset: text('preset', { enum: ['planner', 'worker', 'reviewer'] }).default(
      sql`null`,
    ),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.principalId] }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_access_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'project_access_workspace_membership_fk',
    }),
    check(
      'project_access_level_valid',
      sql`${table.level} in ('read', 'write')`,
    ),
    check(
      'project_access_role_valid',
      sql`${table.role} in ('viewer', 'contributor', 'maintainer')`,
    ),
    check(
      'project_access_role_level_consistent',
      sql`(${table.role} = 'viewer' and ${table.level} = 'read') or (${table.role} in ('contributor', 'maintainer') and ${table.level} = 'write')`,
    ),
    check(
      'project_access_pull_requires_write',
      sql`not ${table.pullEnabled} or ${table.level} = 'write'`,
    ),
    check(
      'project_access_preset_valid',
      sql`${table.preset} is null or ${table.preset} in ('planner', 'worker', 'reviewer')`,
    ),
  ],
);

export const projectViewPreferences = pgTable(
  'project_view_preferences',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    projectId: uuid('project_id').notNull(),
    surface: text('surface', { enum: ['list', 'board'] })
      .default('list')
      .notNull(),
    listMode: text('list_mode', { enum: ['tree', 'flat'] })
      .default('tree')
      .notNull(),
    boardOrder: text('board_order', { enum: ['manual', 'priority'] })
      .default('manual')
      .notNull(),
    expandedTaskIds: uuid('expanded_task_ids')
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    version: integer('version').default(1).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.principalId, table.projectId],
      name: 'project_view_preferences_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'project_view_preferences_workspace_membership_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_view_preferences_workspace_project_fk',
    }),
    check(
      'project_view_preferences_surface_valid',
      sql`${table.surface} in ('list', 'board')`,
    ),
    check(
      'project_view_preferences_list_mode_valid',
      sql`${table.listMode} in ('tree', 'flat')`,
    ),
    check(
      'project_view_preferences_board_order_valid',
      sql`${table.boardOrder} in ('manual', 'priority')`,
    ),
    check(
      'project_view_preferences_expanded_tasks_valid',
      sql`cardinality(${table.expandedTaskIds}) <= 500 and array_position(${table.expandedTaskIds}, null) is null`,
    ),
    check(
      'project_view_preferences_version_positive',
      sql`${table.version} > 0`,
    ),
  ],
);

export const projectSavedViews = pgTable(
  'project_saved_views',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    lifecycle: text('lifecycle', {
      enum: ['open', 'in_progress', 'done', 'cancelled'],
    }),
    assignee: text('assignee', { enum: ['mine', 'unassigned'] }),
    trashed: boolean('trashed').default(false).notNull(),
    surface: text('surface', { enum: ['list', 'board'] })
      .default('list')
      .notNull(),
    listMode: text('list_mode', { enum: ['tree', 'flat'] })
      .default('tree')
      .notNull(),
    boardOrder: text('board_order', { enum: ['manual', 'priority'] })
      .default('manual')
      .notNull(),
    labelIds: uuid('label_ids')
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    triageBucket: text('triage_bucket', {
      enum: ['ready_for_handoff', 'waiting_clarification', 'blocked'],
    }),
    version: integer('version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'project_saved_views_owner',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_saved_views_project',
    }),
    check(
      'project_saved_views_name_length',
      sql`char_length(${table.name}) between 1 and 80`,
    ),
    check(
      'project_saved_views_lifecycle',
      sql`${table.lifecycle} is null or ${table.lifecycle} in ('open', 'in_progress', 'done', 'cancelled')`,
    ),
    check(
      'project_saved_views_assignee',
      sql`${table.assignee} is null or ${table.assignee} in ('mine', 'unassigned')`,
    ),
    check(
      'project_saved_views_surface',
      sql`${table.surface} in ('list', 'board')`,
    ),
    check(
      'project_saved_views_list_mode',
      sql`${table.listMode} in ('tree', 'flat')`,
    ),
    check(
      'project_saved_views_board_order',
      sql`${table.boardOrder} in ('manual', 'priority')`,
    ),
    check(
      'project_saved_views_label_ids_valid',
      sql`cardinality(${table.labelIds}) <= 20 and array_position(${table.labelIds}, null) is null`,
    ),
    check(
      'project_saved_views_triage_bucket',
      sql`${table.triageBucket} is null or ${table.triageBucket} in ('ready_for_handoff', 'waiting_clarification', 'blocked')`,
    ),
    check('project_saved_views_version_positive', sql`${table.version} > 0`),
    uniqueIndex('project_saved_views_owner_name').on(
      table.workspaceId,
      table.principalId,
      table.projectId,
      sql`lower(${table.name})`,
    ),
    index('project_saved_views_project_recency').on(
      table.workspaceId,
      table.projectId,
      table.updatedAt.desc(),
    ),
  ],
);

export const authAccounts = pgTable(
  'auth_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    kind: text('kind', { enum: ['password', 'api_token'] }).notNull(),
    login: text('login'),
    secretHash: text('secret_hash').notNull(),
    version: integer('version').default(1).notNull(),
    label: text('label').default('').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    issuedById: uuid('issued_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'auth_accounts_workspace_membership_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.issuedById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'auth_accounts_workspace_issuer_fk',
    }),
    index('auth_accounts_workspace_principal_idx').on(
      table.workspaceId,
      table.principalId,
    ),
    index('auth_accounts_principal_idx').on(table.principalId),
    uniqueIndex('auth_accounts_password_principal_unique')
      .on(table.principalId)
      .where(sql`${table.kind} = 'password'`),
    uniqueIndex('auth_accounts_password_login_unique')
      .on(sql`lower(${table.login})`)
      .where(sql`${table.kind} = 'password'`),
    uniqueIndex('auth_accounts_api_token_hash_unique')
      .on(table.secretHash)
      .where(sql`${table.kind} = 'api_token'`),
    check(
      'auth_accounts_kind_valid',
      sql`${table.kind} in ('password', 'api_token')`,
    ),
    check('auth_accounts_version_positive', sql`${table.version} > 0`),
    check(
      'auth_accounts_credential_shape',
      sql`(
        ${table.kind} = 'password'
        and ${table.login} is not null
        and ${table.login} ~ '[^[:space:]]'
        and ${table.secretHash} ~ '^[$]argon2id[$]v=19[$]m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*[$][A-Za-z0-9+/]+[$][A-Za-z0-9+/]+$'
        and ${table.expiresAt} is null
      ) or (
        ${table.kind} = 'api_token'
        and ${table.login} is null
        and ${table.expiresAt} is not null
        and ${table.secretHash} ~ '^[0-9a-f]{64}$'
      )`,
    ),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    sessionHash: text('session_hash').primaryKey(),
    workspaceId: uuid('workspace_id'),
    principalId: uuid('principal_id'),
    credentialVersion: integer('credential_version'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'sessions_workspace_membership_fk',
    }),
    index('sessions_expires_at_idx').on(table.expiresAt),
    index('sessions_principal_idx').on(table.principalId),
    check('sessions_hash_valid', sql`${table.sessionHash} ~ '^[0-9a-f]{64}$'`),
    check('sessions_data_object', sql`jsonb_typeof(${table.data}) = 'object'`),
    check(
      'sessions_identity_shape',
      sql`(
        ${table.workspaceId} is null
        and ${table.principalId} is null
        and ${table.credentialVersion} is null
      ) or (
        ${table.workspaceId} is not null
        and ${table.principalId} is not null
        and ${table.credentialVersion} is not null
        and ${table.credentialVersion} > 0
      )`,
    ),
  ],
);

export const authRateLimits = pgTable(
  'auth_rate_limits',
  {
    keyHash: text('key_hash').primaryKey(),
    hits: integer('hits').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('auth_rate_limits_expires_at_idx').on(table.expiresAt),
    check(
      'auth_rate_limits_key_hash_valid',
      sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check('auth_rate_limits_hits_positive', sql`${table.hits} > 0`),
  ],
);

export const activityLog = pgTable(
  'activity_log',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    actorId: uuid('actor_id'),
    event: text('event').notNull(),
    subjectId: uuid('subject_id'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'activity_log_workspace_actor_fk',
    }),
    index('activity_log_workspace_created_at_idx').on(
      table.workspaceId,
      table.createdAt,
    ),
    index('activity_log_workspace_project_timeline_idx').on(
      table.workspaceId,
      sql`(case when left(${table.event}, 8) = 'project_' then ${table.subjectId}::text else left(${table.metadata}->>'project_id', 37) end)`,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('activity_log_workspace_task_timeline_idx').on(
      table.workspaceId,
      sql`left(${table.metadata}->>'project_id', 37)`,
      sql`(case when left(${table.event}, 5) = 'task_' then ${table.subjectId}::text else left(${table.metadata}->>'task_id', 37) end)`,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check('activity_log_event_nonblank', sql`${table.event} ~ '[^[:space:]]'`),
    check(
      'activity_log_metadata_object',
      sql`jsonb_typeof(${table.metadata}) = 'object'`,
    ),
  ],
);

export const ideas = pgTable(
  'ideas',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    title: text('title').notNull(),
    description: text('description').default('').notNull(),
    createdById: uuid('created_by_id').notNull(),
    version: integer('version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    convertedAt: timestamp('converted_at', { withTimezone: true }),
    convertedById: uuid('converted_by_id'),
    trashedAt: timestamp('trashed_at', { withTimezone: true }),
    trashedById: uuid('trashed_by_id'),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'ideas_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'ideas_workspace_creator_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.convertedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'ideas_workspace_converter_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.trashedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'ideas_workspace_trash_actor_fk',
    }),
    unique('ideas_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    check(
      'ideas_title_valid',
      sql`char_length(${table.title}) between 1 and 200 and ${table.title} ~ '[^[:space:]]'`,
    ),
    check(
      'ideas_description_length',
      sql`char_length(${table.description}) <= 20000`,
    ),
    check('ideas_version_positive', sql`${table.version} > 0`),
    check(
      'ideas_conversion_pair',
      sql`(${table.convertedAt} is null) = (${table.convertedById} is null)`,
    ),
    check(
      'ideas_trash_pair',
      sql`(${table.trashedAt} is null) = (${table.trashedById} is null)`,
    ),
    check(
      'ideas_conversion_excludes_trash',
      sql`${table.convertedAt} is null or ${table.trashedAt} is null`,
    ),
  ],
);

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    parentId: uuid('parent_id'),
    originIdeaId: uuid('origin_idea_id'),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    description: text('description').default('').notNull(),
    acceptanceCriteria: text('acceptance_criteria').default('').notNull(),
    lifecycle: text('lifecycle', {
      enum: ['open', 'in_progress', 'done', 'cancelled'],
    })
      .default('open')
      .notNull(),
    assigneeId: uuid('assignee_id'),
    pullEnabled: boolean('pull_enabled').default(false).notNull(),
    priority: text('priority', { enum: ['low', 'normal', 'high', 'urgent'] })
      .default('normal')
      .notNull(),
    position: integer('position').notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    // WP15: an optional authored effort estimate in whole minutes. `null`
    // means unknown and is distinct from an authored zero; there is no
    // default and no backfill, so every existing task stays `null`.
    estimateMinutes: integer('estimate_minutes'),
    version: integer('version').default(1).notNull(),
    createdById: uuid('created_by_id').notNull(),
    trashedAt: timestamp('trashed_at', { withTimezone: true }),
    trashedById: uuid('trashed_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'tasks_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.parentId],
      foreignColumns: [table.workspaceId, table.projectId, table.id],
      name: 'tasks_workspace_project_parent_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.originIdeaId],
      foreignColumns: [ideas.workspaceId, ideas.projectId, ideas.id],
      name: 'tasks_workspace_project_origin_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.assigneeId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'tasks_workspace_assignee_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'tasks_workspace_creator_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.trashedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'tasks_workspace_trash_actor_fk',
    }),
    unique('tasks_project_number_unique').on(table.projectId, table.number),
    unique('tasks_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    uniqueIndex('tasks_origin_idea_unique')
      .on(table.originIdeaId)
      .where(sql`${table.originIdeaId} is not null`),
    index('tasks_project_lifecycle_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.lifecycle,
      table.position,
      table.createdAt,
      table.id,
    ),
    index('tasks_project_assignee_idx').on(
      table.workspaceId,
      table.projectId,
      table.assigneeId,
    ),
    index('tasks_project_parent_idx').on(
      table.workspaceId,
      table.projectId,
      table.parentId,
      table.trashedAt,
    ),
    check('tasks_parent_not_self', sql`${table.parentId} <> ${table.id}`),
    check('tasks_number_positive', sql`${table.number} > 0`),
    check('tasks_title_nonblank', sql`${table.title} ~ '[^[:space:]]'`),
    check(
      'tasks_lifecycle_valid',
      sql`${table.lifecycle} in ('open', 'in_progress', 'done', 'cancelled')`,
    ),
    check(
      'tasks_priority_valid',
      sql`${table.priority} in ('low', 'normal', 'high', 'urgent')`,
    ),
    check('tasks_position_nonnegative', sql`${table.position} >= 0`),
    check('tasks_version_positive', sql`${table.version} > 0`),
    check(
      'tasks_estimate_minutes_bounded',
      sql`${table.estimateMinutes} is null or (${table.estimateMinutes} >= 0 and ${table.estimateMinutes} <= 1000000)`,
    ),
    check(
      'tasks_trash_shape',
      sql`(${table.trashedAt} is null and ${table.trashedById} is null) or (${table.trashedAt} is not null and ${table.trashedById} is not null)`,
    ),
  ],
);

export const taskDependencies = pgTable(
  'task_dependencies',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    prerequisiteProjectId: uuid('prerequisite_project_id').notNull(),
    prerequisiteTaskId: uuid('prerequisite_task_id').notNull(),
    dependentTaskId: uuid('dependent_task_id').notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.dependentTaskId,
        table.prerequisiteTaskId,
      ],
      name: 'task_dependencies_pair_pk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.prerequisiteProjectId,
        table.prerequisiteTaskId,
      ],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_dependencies_prerequisite_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.dependentTaskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_dependencies_dependent_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_dependencies_creator_fk',
    }),
    index('task_dependencies_prerequisite_idx').on(
      table.workspaceId,
      table.prerequisiteProjectId,
      table.prerequisiteTaskId,
      table.dependentTaskId,
    ),
    check(
      'task_dependencies_not_self',
      sql`${table.prerequisiteTaskId} <> ${table.dependentTaskId}`,
    ),
  ],
);

export const manualBlockers = pgTable(
  'manual_blockers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    reason: text('reason').notNull(),
    setById: uuid('set_by_id').notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).defaultNow().notNull(),
    clearedById: uuid('cleared_by_id'),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'manual_blockers_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.setById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'manual_blockers_set_author_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.clearedById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'manual_blockers_clear_author_fk',
    }),
    index('manual_blockers_task_history_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.setAt,
      table.id,
    ),
    uniqueIndex('manual_blockers_one_active_per_task')
      .on(table.workspaceId, table.projectId, table.taskId)
      .where(sql`${table.clearedAt} is null`),
    check(
      'manual_blockers_reason_valid',
      sql`char_length(${table.reason}) between 1 and 1000 and ${table.reason} ~ '[^[:space:]]'`,
    ),
    check(
      'manual_blockers_clear_pair',
      sql`(${table.clearedAt} is null) = (${table.clearedById} is null)`,
    ),
  ],
);

// `claims` and `taskProgress` reference each other. The deferred getter keeps
// TypeScript from inferring a circular table type while the foreign key stays in
// Drizzle's schema metadata, so `pnpm db:generate` still diffs it.
const acknowledgedHandoffTarget = (): [
  AnyPgColumn,
  AnyPgColumn,
  AnyPgColumn,
  AnyPgColumn,
] => [
  taskProgress.workspaceId,
  taskProgress.projectId,
  taskProgress.taskId,
  taskProgress.id,
];

/**
 * WP09 slice 1: append-only project review policy revisions.
 *
 * The highest `revisionVersion` is the current policy. No row at all means
 * `direct`, which is the unchanged default. Revisions are immutable: a policy
 * change appends a new revision instead of updating history.
 */
export const projectReviewPolicies = pgTable(
  'project_review_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    mode: text('mode', { enum: ['direct', 'review'] }).notNull(),
    revisionVersion: integer('revision_version').notNull(),
    actorId: uuid('actor_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    restored: boolean('restored').default(false).notNull(),
    sourceActorId: uuid('source_actor_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  },
  (table) => [
    unique('project_review_policies_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    unique('project_review_policies_revision_unique').on(
      table.workspaceId,
      table.projectId,
      table.revisionVersion,
    ),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_review_policies_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'project_review_policies_workspace_actor_fk',
    }),
    index('project_review_policies_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.revisionVersion.desc(),
    ),
    check(
      'project_review_policies_mode_valid',
      sql`${table.mode} in ('direct', 'review')`,
    ),
    check(
      'project_review_policies_revision_positive',
      sql`${table.revisionVersion} > 0`,
    ),
    check(
      'project_review_policies_restored_shape',
      sql`${table.restored} = false or (${table.sourceActorId} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
  ],
);

/**
 * WP14: the separate, default-off per-project policy that decides whether a
 * fresh normal claim also retains the exact authored working rules and
 * acceptance criteria. No row at all is `disabled`, the unchanged default.
 * Revisions are immutable and append-only. This table is excluded from
 * interchange, so it has no restored/source columns.
 */
export const projectContextPolicies = pgTable(
  'project_context_policies',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    mode: text('mode', { enum: ['disabled', 'enabled'] }).notNull(),
    revisionVersion: integer('revision_version').notNull(),
    actorId: uuid('actor_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('project_context_policies_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    unique('project_context_policies_revision_unique').on(
      table.workspaceId,
      table.projectId,
      table.revisionVersion,
    ),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_context_policies_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'project_context_policies_workspace_actor_fk',
    }),
    index('project_context_policies_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.revisionVersion.desc(),
    ),
    check(
      'project_context_policies_mode_valid',
      sql`${table.mode} in ('disabled', 'enabled')`,
    ),
    check(
      'project_context_policies_revision_positive',
      sql`${table.revisionVersion} > 0`,
    ),
  ],
);

export const claims = pgTable(
  'claims',
  {
    generation: uuid('generation').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastProgressAt: timestamp('last_progress_at', { withTimezone: true }),
    state: text('state', {
      enum: ['active', 'released', 'completed', 'invalidated'],
    })
      .default('active')
      .notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedById: uuid('closed_by_id'),
    recoveryReason: text('recovery_reason'),
    recoveredById: uuid('recovered_by_id'),
    acknowledgedHandoffId: uuid('acknowledged_handoff_id'),
    /**
     * WP09 review pin. Absence of a pin on a previously existing claim means
     * `direct`, so the default preserves every historical claim.
     */
    reviewRequired: boolean('review_required').default(false).notNull(),
    reviewPolicyRevisionId: uuid('review_policy_revision_id'),
  },
  (table) => [
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.acknowledgedHandoffId,
      ],
      foreignColumns: acknowledgedHandoffTarget(),
      name: 'claims_acknowledged_handoff_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'claims_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'claims_workspace_principal_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.closedById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'claims_workspace_closing_principal_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.recoveredById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'claims_workspace_recovering_principal_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.reviewPolicyRevisionId,
      ],
      foreignColumns: [
        projectReviewPolicies.workspaceId,
        projectReviewPolicies.projectId,
        projectReviewPolicies.id,
      ],
      name: 'claims_workspace_project_review_policy_fk',
    }),
    unique('claims_workspace_project_task_generation_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.generation,
    ),
    uniqueIndex('claims_one_active_per_task')
      .on(table.taskId)
      .where(sql`${table.state} = 'active'`),
    check(
      'claims_state_valid',
      sql`${table.state} in ('active', 'released', 'completed', 'invalidated')`,
    ),
    check(
      'claims_closure_shape',
      sql`(
        ${table.state} = 'active'
        and ${table.closedAt} is null
        and ${table.closedById} is null
      ) or (
        ${table.state} <> 'active'
        and ${table.closedAt} is not null
        and ${table.closedById} is not null
      )`,
    ),
    check(
      'claims_recovery_shape',
      sql`(
        ${table.recoveryReason} is null
        and ${table.recoveredById} is null
      ) or (
        ${table.recoveryReason} is not null
        and ${table.recoveredById} is not null
      )`,
    ),
    check(
      'claims_recovery_reason_valid',
      sql`${table.recoveryReason} is null or (
        ${table.recoveryReason} ~ '[^[:space:]]'
        and char_length(${table.recoveryReason}) <= 1000
      )`,
    ),
    check(
      'claims_invalidation_attributed',
      sql`${table.state} <> 'invalidated' or (
        ${table.recoveryReason} is not null
        and ${table.recoveredById} is not null
      )`,
    ),
  ],
);

export const contextSnapshots = pgTable(
  'context_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    generation: uuid('generation').notNull(),
    schemaVersion: integer('schema_version').default(1).notNull(),
    authorId: uuid('author_id').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull(),
    projectVersion: integer('project_version').notNull(),
    taskVersion: integer('task_version').notNull(),
    metadata: jsonb('metadata').notNull(),
  },
  (table) => [
    // The generation link is the identity of the claim this snapshot belongs
    // to. It is also the idempotency guard: one immutable record per claim.
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.generation,
      ],
      foreignColumns: [
        claims.workspaceId,
        claims.projectId,
        claims.taskId,
        claims.generation,
      ],
      name: 'context_snapshots_workspace_project_task_generation_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'context_snapshots_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'context_snapshots_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'context_snapshots_workspace_author_fk',
    }),
    uniqueIndex('context_snapshots_generation_unique').on(table.generation),
    // Forward-only addition in 0037: the scoped identity that the retained
    // text row references, so a text row can never exist without its metadata.
    uniqueIndex('context_snapshots_scope_generation_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.generation,
    ),
    index('context_snapshots_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.capturedAt,
      table.id,
    ),
    check(
      'context_snapshots_schema_version_positive',
      sql`${table.schemaVersion} > 0`,
    ),
    check(
      'context_snapshots_project_version_positive',
      sql`${table.projectVersion} > 0`,
    ),
    check(
      'context_snapshots_task_version_positive',
      sql`${table.taskVersion} > 0`,
    ),
    check(
      'context_snapshots_metadata_object',
      sql`jsonb_typeof(${table.metadata}) = 'object'`,
    ),
    // A fixed snapshot cannot grow: the serialized metadata is byte-bounded.
    check(
      'context_snapshots_metadata_bounded',
      sql`octet_length(${table.metadata}::text) <= 16384`,
    ),
  ],
);

/**
 * WP14: the exact authored working rules and acceptance criteria retained for
 * one claim, only when the project context policy was enabled at capture time.
 * A row is either `captured` (both texts present) or an explicit `capacity`
 * marker with no text; a policy that was off writes no row at all, so absence
 * never implies content. The composite foreign key binds the row to the exact
 * immutable claim, and the byte checks enforce the per-pair and project
 * budgets independently of the application.
 */
export const contextSnapshotTexts = pgTable(
  'context_snapshot_texts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    generation: uuid('generation').notNull(),
    state: text('state', { enum: ['captured', 'capacity'] }).notNull(),
    workingRules: text('working_rules'),
    acceptanceCriteria: text('acceptance_criteria'),
    workingRulesBytes: integer('working_rules_bytes'),
    acceptanceCriteriaBytes: integer('acceptance_criteria_bytes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.generation,
      ],
      foreignColumns: [
        contextSnapshots.workspaceId,
        contextSnapshots.projectId,
        contextSnapshots.taskId,
        contextSnapshots.generation,
      ],
      name: 'context_snapshot_texts_snapshot_fk',
    }),
    uniqueIndex('context_snapshot_texts_generation_unique').on(
      table.generation,
    ),
    index('context_snapshot_texts_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.createdAt,
      table.id,
    ),
    // The capacity scan only ever counts and sums captured rows, so the
    // partial index keeps accumulating capacity markers out of that scan.
    index('context_snapshot_texts_project_captured_idx')
      .on(table.workspaceId, table.projectId)
      .where(sql`${table.state} = 'captured'`),
    check(
      'context_snapshot_texts_state_valid',
      sql`${table.state} in ('captured', 'capacity')`,
    ),
    check(
      'context_snapshot_texts_captured_shape',
      sql`(${table.state} = 'captured' and ${table.workingRules} is not null and ${table.acceptanceCriteria} is not null and ${table.workingRulesBytes} is not null and ${table.acceptanceCriteriaBytes} is not null) or (${table.state} = 'capacity' and ${table.workingRules} is null and ${table.acceptanceCriteria} is null and ${table.workingRulesBytes} is null and ${table.acceptanceCriteriaBytes} is null)`,
    ),
    check(
      'context_snapshot_texts_byte_guard',
      sql`(${table.workingRules} is null or (${table.workingRulesBytes} = octet_length(${table.workingRules}) and ${table.workingRulesBytes} >= 0 and ${table.workingRulesBytes} <= 160000)) and (${table.acceptanceCriteria} is null or (${table.acceptanceCriteriaBytes} = octet_length(${table.acceptanceCriteria}) and ${table.acceptanceCriteriaBytes} >= 0 and ${table.acceptanceCriteriaBytes} <= 160000))`,
    ),
    check(
      'context_snapshot_texts_pair_bounded',
      sql`coalesce(${table.workingRulesBytes}, 0) + coalesce(${table.acceptanceCriteriaBytes}, 0) <= 160000`,
    ),
  ],
);

export const taskCompletions = pgTable(
  'task_completions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    generation: uuid('generation'),
    authorId: uuid('author_id').notNull(),
    result: text('result').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_completions_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.generation,
      ],
      foreignColumns: [
        claims.workspaceId,
        claims.projectId,
        claims.taskId,
        claims.generation,
      ],
      name: 'task_completions_workspace_project_task_generation_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_completions_workspace_author_fk',
    }),
    unique('task_completions_generation_unique').on(table.generation),
    index('task_completions_task_latest_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'task_completions_result_bounded',
      sql`char_length(${table.result}) <= 20000`,
    ),
  ],
);

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    operation: text('operation').notNull(),
    keyHash: text('key_hash').notNull(),
    requestHash: text('request_hash').notNull(),
    projectId: uuid('project_id'),
    resourceId: uuid('resource_id').notNull(),
    responseStatus: integer('response_status').notNull(),
    response: jsonb('response').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.principalId, table.operation, table.keyHash],
    }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'idempotency_records_workspace_membership_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'idempotency_records_workspace_project_fk',
    }),
    index('idempotency_records_expires_at_idx').on(table.expiresAt),
    check(
      'idempotency_records_operation_nonblank',
      sql`${table.operation} ~ '[^[:space:]]'`,
    ),
    check(
      'idempotency_records_key_hash_valid',
      sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'idempotency_records_request_hash_valid',
      sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'idempotency_records_response_status_valid',
      sql`${table.responseStatus} in (200, 201)`,
    ),
    check(
      'idempotency_records_response_object',
      sql`jsonb_typeof(${table.response}) = 'object'`,
    ),
  ],
);

export const questions = pgTable(
  'questions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id'),
    requesterId: uuid('requester_id').notNull(),
    addresseeId: uuid('addressee_id').notNull(),
    text: text('text').notNull(),
    choices: jsonb('choices').$type<string[]>().default([]).notNull(),
    blocking: boolean('blocking').default(false).notNull(),
    state: text('state', { enum: ['open', 'answered', 'withdrawn'] })
      .default('open')
      .notNull(),
    version: integer('version').default(1).notNull(),
    answerRevision: integer('answer_revision').default(0).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'questions_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'questions_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.requesterId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'questions_workspace_requester_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.addresseeId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'questions_workspace_addressee_fk',
    }),
    unique('questions_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    unique('questions_workspace_project_task_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.id,
    ),
    index('questions_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('questions_addressee_state_idx').on(
      table.workspaceId,
      table.projectId,
      table.addresseeId,
      table.state,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('questions_task_blocker_idx')
      .on(table.workspaceId, table.projectId, table.taskId)
      .where(sql`${table.blocking} and ${table.state} = 'open'`),
    check(
      'questions_text_valid',
      sql`${table.text} ~ '[^[:space:]]' and char_length(${table.text}) <= 20000`,
    ),
    check(
      'questions_choices_valid',
      sql`public.question_choices_valid(${table.choices})`,
    ),
    check(
      'questions_blocking_task_required',
      sql`not ${table.blocking} or ${table.taskId} is not null`,
    ),
    check(
      'questions_state_valid',
      sql`${table.state} in ('open', 'answered', 'withdrawn')`,
    ),
    check(
      'questions_versions_valid',
      sql`${table.version} > 0 and ${table.answerRevision} >= 0 and ${table.answerRevision} < ${table.version}`,
    ),
    check(
      'questions_answered_revision_required',
      sql`${table.state} <> 'answered' or ${table.answerRevision} > 0`,
    ),
  ],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id'),
    questionId: uuid('question_id'),
    authorId: uuid('author_id').notNull(),
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'comments_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.questionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'comments_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'comments_workspace_author_fk',
    }),
    index('comments_task_order_idx')
      .on(
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.createdAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.taskId} is not null`),
    index('comments_question_order_idx')
      .on(
        table.workspaceId,
        table.projectId,
        table.questionId,
        table.createdAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.questionId} is not null`),
    check(
      'comments_target_shape',
      sql`(${table.taskId} is null) <> (${table.questionId} is null)`,
    ),
    check(
      'comments_text_valid',
      sql`${table.text} ~ '[^[:space:]]' and char_length(${table.text}) <= 20000`,
    ),
  ],
);

export const answerRevisions = pgTable(
  'answer_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    questionId: uuid('question_id').notNull(),
    revision: integer('revision').notNull(),
    questionVersion: integer('question_version').notNull(),
    authorId: uuid('author_id').notNull(),
    answer: text('answer').default('').notNull(),
    choice: integer('choice'),
    choiceText: text('choice_text'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.questionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'answer_revisions_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'answer_revisions_workspace_author_fk',
    }),
    unique('answer_revisions_question_revision_unique').on(
      table.questionId,
      table.revision,
    ),
    unique('answer_revisions_question_version_unique').on(
      table.questionId,
      table.questionVersion,
    ),
    index('answer_revisions_question_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.questionId,
      table.revision,
    ),
    check(
      'answer_revisions_versions_valid',
      sql`${table.revision} > 0 and ${table.questionVersion} > ${table.revision}`,
    ),
    check(
      'answer_revisions_answer_bounded',
      sql`char_length(${table.answer}) <= 20000`,
    ),
    check(
      'answer_revisions_choice_shape',
      sql`(
      ${table.choice} is null and ${table.choiceText} is null and ${table.answer} ~ '[^[:space:]]'
    ) or (
      ${table.choice} is not null and ${table.choice} >= 0 and ${table.choice} < 20 and ${table.choiceText} is not null
      and ${table.choiceText} ~ '[^[:space:]]' and char_length(${table.choiceText}) <= 200
    )`,
    ),
  ],
);

export const questionEvents = pgTable(
  'question_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    questionId: uuid('question_id').notNull(),
    questionVersion: integer('question_version').notNull(),
    event: text('event', {
      enum: [
        'created',
        'answered',
        'revised',
        'withdrawn',
        'reopened',
        'reassigned',
      ],
    }).notNull(),
    authorId: uuid('author_id').notNull(),
    reason: text('reason').default('').notNull(),
    state: text('state', { enum: ['open', 'answered', 'withdrawn'] }).notNull(),
    addresseeId: uuid('addressee_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.questionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'question_events_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'question_events_workspace_author_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.addresseeId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'question_events_workspace_addressee_fk',
    }),
    unique('question_events_question_version_unique').on(
      table.questionId,
      table.questionVersion,
    ),
    index('question_events_question_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.questionId,
      table.questionVersion,
    ),
    check(
      'question_events_version_positive',
      sql`${table.questionVersion} > 0`,
    ),
    check(
      'question_events_state_valid',
      sql`${table.state} in ('open', 'answered', 'withdrawn')`,
    ),
    check(
      'question_events_reason_bounded',
      sql`char_length(${table.reason}) <= 1000`,
    ),
    check(
      'question_events_shape',
      sql`(
      ${table.event} = 'created' and ${table.questionVersion} = 1 and ${table.state} = 'open' and ${table.reason} = ''
    ) or (
      ${table.event} in ('answered', 'revised') and ${table.state} = 'answered' and ${table.reason} = ''
    ) or (
      ${table.event} = 'withdrawn' and ${table.state} = 'withdrawn' and ${table.reason} ~ '[^[:space:]]'
    ) or (
      ${table.event} = 'reopened' and ${table.state} = 'open' and ${table.reason} ~ '[^[:space:]]'
    ) or (
      ${table.event} = 'reassigned' and ${table.reason} ~ '[^[:space:]]'
    )`,
    ),
  ],
);

export const taskProgress = pgTable(
  'task_progress',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    generation: uuid('generation').notNull(),
    authorId: uuid('author_id').notNull(),
    kind: text('kind', { enum: ['result', 'handoff'] }).notNull(),
    note: text('note').default('').notNull(),
    handoffReceipt: jsonb('handoff_receipt').$type<{
      summary: string;
      open_items: string[];
      blockers: string[];
      suggested_next_actor_id: string | null;
    } | null>(),
    questionId: uuid('question_id'),
    released: boolean('released').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.generation,
      ],
      foreignColumns: [
        claims.workspaceId,
        claims.projectId,
        claims.taskId,
        claims.generation,
      ],
      name: 'task_progress_workspace_project_task_generation_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'task_progress_workspace_author_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.questionId,
      ],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.taskId,
        questions.id,
      ],
      name: 'task_progress_workspace_project_task_question_fk',
    }),
    index('task_progress_task_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    unique('task_progress_workspace_project_task_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.id,
    ),
    check(
      'task_progress_handoff_receipt_shape',
      sql`${table.handoffReceipt} is null or (${table.kind} = 'handoff' and jsonb_typeof(${table.handoffReceipt}) = 'object')`,
    ),
    check(
      'task_progress_note_bounded',
      sql`char_length(${table.note}) <= 20000`,
    ),
    check(
      'task_progress_kind_shape',
      sql`(
      ${table.kind} = 'result' and ${table.note} ~ '[^[:space:]]' and ${table.questionId} is null and not ${table.released}
    ) or (
      ${table.kind} = 'handoff' and (${table.note} ~ '[^[:space:]]' or ${table.questionId} is not null or ${table.handoffReceipt} is not null)
    )`,
    ),
  ],
);

export const notificationChannels = pgTable(
  'notification_channels',
  {
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    channel: text('channel', { enum: ['email', 'telegram'] }).notNull(),
    enabled: boolean('enabled').default(false).notNull(),
    version: integer('version').default(1).notNull(),
    destination: text('destination'),
    bindingId: uuid('binding_id'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.principalId, table.channel],
    }),
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'notification_channels_workspace_member_fk',
    }),
    check(
      'notification_channels_channel_valid',
      sql`${table.channel} in ('email', 'telegram')`,
    ),
    check('notification_channels_version_positive', sql`${table.version} > 0`),
    check(
      'notification_channels_binding_shape',
      sql`(
        (${table.destination} is null and ${table.bindingId} is null and ${table.verifiedAt} is null)
        or
        (
          ${table.destination} is not null and ${table.bindingId} is not null and ${table.verifiedAt} is not null
          and octet_length(${table.destination}) between 1 and 254
          and ${table.destination} !~ '[[:space:][:cntrl:]]'
          and (
            (${table.channel} = 'email' and ${table.destination} ~ '^[^@]+@[^@]+$')
            or
            (${table.channel} = 'telegram' and ${table.destination} ~ '^[1-9][0-9]{0,15}$')
          )
        )
      )`,
    ),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    questionId: uuid('question_id'),
    taskId: uuid('task_id'),
    recipientId: uuid('recipient_id').notNull(),
    // The actor is mandatory for every existing event and absent only on the
    // four reminder branches (notifications_actor_shape). A reminder is bounded
    // record provenance, not a principal: no system identity is created.
    actorId: uuid('actor_id'),
    event: text('event', {
      enum: [
        'question_created',
        'question_reopened',
        'question_reassigned',
        'question_answered',
        'task_assigned',
        'task_review_requested',
        'task_review_decided',
        // WP10 reminder events carry explicit system provenance instead of an
        // actor. They are never written by the current code path yet.
        'task_due_reminder',
        'question_unanswered_reminder',
        'task_review_pending_reminder',
        'task_progress_stale_reminder',
      ],
    }).notNull(),
    questionVersion: integer('question_version'),
    taskVersion: integer('task_version'),
    locale: text('locale', { enum: ['en', 'de', 'es', 'fr'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.questionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'notifications_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'notifications_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.questionId,
      ],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.taskId,
        questions.id,
      ],
      name: 'notifications_workspace_project_task_question_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.recipientId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'notifications_workspace_recipient_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'notifications_workspace_actor_fk',
    }),
    unique('notifications_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    // The legacy source uniqueness stays exact for every existing event; the
    // reminder events are excluded so one occurrence per local date can repeat
    // across days without rewriting the existing source identity.
    uniqueIndex('notifications_source_recipient_unique')
      .on(
        table.questionId,
        table.questionVersion,
        table.event,
        table.recipientId,
      )
      .where(
        sql`${table.event} not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')`,
      ),
    uniqueIndex('notifications_task_source_recipient_unique')
      .on(table.taskId, table.taskVersion, table.event, table.recipientId)
      .where(
        sql`${table.event} not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')`,
      ),
    // A reminder occurrence may point at a notification only for its own
    // recipient, so the composite link also pins the recipient.
    uniqueIndex('notifications_workspace_project_recipient_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.recipientId,
      table.id,
    ),
    index('notifications_recipient_order_idx').on(
      table.workspaceId,
      table.recipientId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'notifications_event_source_shape',
      sql`(
        (
          ${table.event} in ('question_created', 'question_reopened', 'question_reassigned', 'question_answered')
          and ${table.questionId} is not null and ${table.questionVersion} is not null and ${table.questionVersion} > 0
          and ${table.taskVersion} is null
        )
        or
        (
          ${table.event} in ('task_assigned', 'task_review_requested', 'task_review_decided')
          and ${table.taskId} is not null and ${table.taskVersion} is not null and ${table.taskVersion} > 0
          and ${table.questionId} is null and ${table.questionVersion} is null
        )
        or
        (
          ${table.event} in ('task_due_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and ${table.taskId} is not null and ${table.taskVersion} is not null and ${table.taskVersion} > 0
          and ${table.questionId} is null and ${table.questionVersion} is null
        )
        or
        (
          ${table.event} = 'question_unanswered_reminder'
          and ${table.questionId} is not null and ${table.questionVersion} is not null and ${table.questionVersion} > 0
          and ${table.taskVersion} is null
        )
      )`,
    ),
    check(
      'notifications_locale_valid',
      sql`${table.locale} in ('en', 'de', 'es', 'fr')`,
    ),
    check(
      'notifications_not_self',
      sql`${table.actorId} is null or ${table.recipientId} <> ${table.actorId}`,
    ),
    // The actor is absent exactly for the four reminder events; every other
    // event keeps the existing mandatory, membership-backed actor.
    check(
      'notifications_actor_shape',
      sql`(
        (
          ${table.event} in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and ${table.actorId} is null
        )
        or
        (
          ${table.event} not in ('task_due_reminder', 'question_unanswered_reminder', 'task_review_pending_reminder', 'task_progress_stale_reminder')
          and ${table.actorId} is not null
        )
      )`,
    ),
  ],
);

export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    notificationId: uuid('notification_id').notNull(),
    channel: text('channel', { enum: ['email', 'telegram'] }).notNull(),
    bindingId: uuid('binding_id'),
    state: text('state', {
      enum: ['pending', 'processing', 'sent', 'failed', 'dead_letter'],
    })
      .default('pending')
      .notNull(),
    locale: text('locale', { enum: ['en', 'de', 'es', 'fr'] }).notNull(),
    templateVersion: integer('template_version').default(1).notNull(),
    // Snapshot captured at creation; retries render this exact value.
    payload: jsonb('payload').$type<NotificationDeliveryPayload>(),
    attempts: integer('attempts').default(0).notNull(),
    leaseToken: uuid('lease_token'),
    leaseOwner: varchar('lease_owner', { length: 64 }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastErrorCode: varchar('last_error_code', { length: 64 }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.notificationId],
      foreignColumns: [
        notifications.workspaceId,
        notifications.projectId,
        notifications.id,
      ],
      name: 'notification_deliveries_workspace_project_notification_fk',
    }),
    unique('notification_deliveries_notification_channel_unique').on(
      table.notificationId,
      table.channel,
    ),
    index('notification_deliveries_pending_idx').on(
      table.workspaceId,
      table.state,
      table.createdAt,
      table.id,
    ),
    index('notification_deliveries_claim_idx').on(
      table.state,
      table.nextAttemptAt,
      table.createdAt,
      table.id,
    ),
    check(
      'notification_deliveries_channel_valid',
      sql`${table.channel} in ('email', 'telegram')`,
    ),
    check(
      'notification_deliveries_state_valid',
      sql`${table.state} in ('pending', 'processing', 'sent', 'failed', 'dead_letter')`,
    ),
    check(
      'notification_deliveries_locale_valid',
      sql`${table.locale} in ('en', 'de', 'es', 'fr')`,
    ),
    check(
      'notification_deliveries_template_version_positive',
      sql`${table.templateVersion} > 0`,
    ),
    check(
      'notification_deliveries_attempts_bounded',
      sql`${table.attempts} between 0 and 255`,
    ),
    check(
      'notification_deliveries_lease_shape',
      sql`(
        ${table.state} = 'processing'
        and ${table.leaseToken} is not null
        and ${table.leaseOwner} is not null
        and ${table.leaseUntil} is not null
      ) or (
        ${table.state} <> 'processing'
        and ${table.leaseToken} is null
        and ${table.leaseOwner} is null
        and ${table.leaseUntil} is null
      )`,
    ),
    check(
      'notification_deliveries_sent_shape',
      sql`(
        ${table.state} = 'sent' and ${table.sentAt} is not null
      ) or (
        ${table.state} <> 'sent' and ${table.sentAt} is null
      )`,
    ),
  ],
);

export const projectLabels = pgTable(
  'project_labels',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    color: text('color', {
      enum: [
        'slate',
        'blue',
        'teal',
        'green',
        'amber',
        'orange',
        'red',
        'purple',
      ],
    })
      .default('slate')
      .notNull(),
    description: text('description').default('').notNull(),
    version: integer('version').default(1).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_labels_workspace_project_fk',
    }),
    unique('project_labels_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    uniqueIndex('project_labels_project_name_unique').on(
      table.workspaceId,
      table.projectId,
      sql`lower(${table.name})`,
    ),
    index('project_labels_project_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.name,
      table.id,
    ),
    check(
      'project_labels_name_valid',
      sql`char_length(${table.name}) between 1 and 40 and ${table.name} ~ '[^[:space:]]'`,
    ),
    check(
      'project_labels_color_valid',
      sql`${table.color} in ('slate', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'purple')`,
    ),
    check(
      'project_labels_description_length',
      sql`char_length(${table.description}) <= 200`,
    ),
    check('project_labels_version_positive', sql`${table.version} > 0`),
  ],
);

export const taskLabels = pgTable(
  'task_labels',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    labelId: uuid('label_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.labelId,
      ],
      name: 'task_labels_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_labels_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.labelId],
      foreignColumns: [
        projectLabels.workspaceId,
        projectLabels.projectId,
        projectLabels.id,
      ],
      name: 'task_labels_label_fk',
    }),
    index('task_labels_label_idx').on(
      table.workspaceId,
      table.projectId,
      table.labelId,
      table.taskId,
    ),
  ],
);

export const ideaLabels = pgTable(
  'idea_labels',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ideaId: uuid('idea_id').notNull(),
    labelId: uuid('label_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.ideaId,
        table.labelId,
      ],
      name: 'idea_labels_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.ideaId],
      foreignColumns: [ideas.workspaceId, ideas.projectId, ideas.id],
      name: 'idea_labels_idea_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.labelId],
      foreignColumns: [
        projectLabels.workspaceId,
        projectLabels.projectId,
        projectLabels.id,
      ],
      name: 'idea_labels_label_fk',
    }),
    index('idea_labels_label_idx').on(
      table.workspaceId,
      table.projectId,
      table.labelId,
      table.ideaId,
    ),
  ],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id'),
    name: text('name').notNull(),
    url: text('url').notNull(),
    secretCiphertext: text('secret_ciphertext').notNull(),
    secretPrefix: varchar('secret_prefix', { length: 16 }).notNull(),
    previousSecretCiphertext: text('previous_secret_ciphertext'),
    previousSecretExpiresAt: timestamp('previous_secret_expires_at', {
      withTimezone: true,
    }),
    eventTypes: text('event_types').array().notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    version: integer('version').default(1).notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'webhook_endpoints_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'webhook_endpoints_workspace_creator_fk',
    }),
    unique('webhook_endpoints_workspace_id_unique').on(
      table.workspaceId,
      table.id,
    ),
    index('webhook_endpoints_workspace_project_idx').on(
      table.workspaceId,
      table.projectId,
      table.enabled,
    ),
    check(
      'webhook_endpoints_name_valid',
      sql`char_length(${table.name}) between 1 and 100 and ${table.name} ~ '[^[:space:]]'`,
    ),
    check(
      'webhook_endpoints_url_valid',
      sql`char_length(${table.url}) between 10 and 2048 and ${table.url} ~ '^https://[^[:space:]/@]+(/.*)?$'`,
    ),
    check(
      'webhook_endpoints_events_nonempty',
      sql`cardinality(${table.eventTypes}) between 1 and 32 and array_position(${table.eventTypes}, null) is null`,
    ),
    check('webhook_endpoints_version_positive', sql`${table.version} > 0`),
    check(
      'webhook_endpoints_prev_secret_pair',
      sql`(${table.previousSecretCiphertext} is null) = (${table.previousSecretExpiresAt} is null)`,
    ),
  ],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id'),
    endpointId: uuid('endpoint_id').notNull(),
    eventId: uuid('event_id').notNull(),
    eventType: text('event_type').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    state: text('state', {
      enum: ['pending', 'processing', 'sent', 'failed', 'dead_letter'],
    })
      .default('pending')
      .notNull(),
    attempts: integer('attempts').default(0).notNull(),
    leaseToken: uuid('lease_token'),
    leaseOwner: varchar('lease_owner', { length: 64 }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    lastHttpStatus: integer('last_http_status'),
    lastErrorCode: varchar('last_error_code', { length: 64 }),
    lastErrorMessage: varchar('last_error_message', { length: 500 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.endpointId],
      foreignColumns: [webhookEndpoints.workspaceId, webhookEndpoints.id],
      name: 'webhook_deliveries_workspace_endpoint_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'webhook_deliveries_workspace_project_fk',
    }),
    index('webhook_deliveries_claim_idx').on(
      table.state,
      table.nextAttemptAt,
      table.createdAt,
      table.id,
    ),
    index('webhook_deliveries_endpoint_order_idx').on(
      table.workspaceId,
      table.endpointId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'webhook_deliveries_state_valid',
      sql`${table.state} in ('pending', 'processing', 'sent', 'failed', 'dead_letter')`,
    ),
    check(
      'webhook_deliveries_payload_object',
      sql`jsonb_typeof(${table.payload}) = 'object'`,
    ),
    check(
      'webhook_deliveries_attempts_bounded',
      sql`${table.attempts} between 0 and 255`,
    ),
    check(
      'webhook_deliveries_lease_shape',
      sql`(
        ${table.state} = 'processing'
        and ${table.leaseToken} is not null
        and ${table.leaseOwner} is not null
        and ${table.leaseUntil} is not null
      ) or (
        ${table.state} <> 'processing'
        and ${table.leaseToken} is null
        and ${table.leaseOwner} is null
        and ${table.leaseUntil} is null
      )`,
    ),
    check(
      'webhook_deliveries_sent_shape',
      sql`(
        ${table.state} = 'sent' and ${table.sentAt} is not null
      ) or (
        ${table.state} <> 'sent' and ${table.sentAt} is null
      )`,
    ),
  ],
);

export const taskExternalLinks = pgTable(
  'task_external_links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    progressId: uuid('progress_id'),
    provider: text('provider', { enum: ['github', 'https'] })
      .default('github')
      .notNull(),
    kind: text('kind', {
      enum: [
        'pull_request',
        'commit',
        'ci_run',
        'document_url',
        'report_url',
        'generic_reference',
      ],
    }).notNull(),
    // GitHub references keep the legacy non-null repository identity. The
    // generic HTTPS projections store no repository columns.
    repoOwner: text('repo_owner'),
    repoName: text('repo_name'),
    externalRef: text('external_ref'),
    url: text('url').notNull(),
    title: text('title').default('').notNull(),
    label: text('label'),
    source: text('source').default('user').notNull(),
    revision: text('revision'),
    commit: text('commit'),
    version: text('version'),
    cachedState: text('cached_state', {
      enum: ['open', 'draft', 'merged', 'closed'],
    }),
    cachedSyncedAt: timestamp('cached_synced_at', { withTimezone: true }),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_external_links_task_fk',
    }),
    foreignKey({
      columns: [table.progressId],
      foreignColumns: [taskProgress.id],
      name: 'task_external_links_progress_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_external_links_creator_fk',
    }),
    uniqueIndex('task_external_links_unique_ref').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.provider,
      table.kind,
      table.repoOwner,
      table.repoName,
      table.externalRef,
    ),
    // Nullable repository columns make the legacy unique index unusable for
    // HTTPS references; a narrow partial index guards those duplicates by URL.
    uniqueIndex('task_external_links_https_unique_ref')
      .on(
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.kind,
        table.url,
      )
      .where(sql`${table.provider} = 'https'`),
    index('task_external_links_task_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'task_external_links_provider_valid',
      sql`${table.provider} in ('github', 'https')`,
    ),
    check(
      'task_external_links_kind_valid',
      sql`${table.kind} in ('pull_request', 'commit', 'ci_run', 'document_url', 'report_url', 'generic_reference')`,
    ),
    // Legacy GitHub rows keep their original non-null repository identity;
    // only the GitHub projection requires it.
    check(
      'task_external_links_repo_nonblank',
      sql`(${table.provider} <> 'github') or (char_length(${table.repoOwner}) between 1 and 100 and char_length(${table.repoName}) between 1 and 100)`,
    ),
    check(
      'task_external_links_ref_nonblank',
      sql`(${table.provider} <> 'github') or char_length(${table.externalRef}) between 1 and 64`,
    ),
    check(
      'task_external_links_url_valid',
      sql`char_length(${table.url}) between 18 and 2048 and ((${table.provider} <> 'github') or ${table.url} ~ '^https://github\\.com/')`,
    ),
    check(
      'task_external_links_url_https',
      sql`${table.provider} = 'github' or ${table.url} ~ '^https://'`,
    ),
    check(
      'task_external_links_url_no_credentials',
      sql`${table.provider} = 'github' or ${table.url} !~ '://[^/]*@'`,
    ),
    check(
      'task_external_links_url_generic_plain',
      sql`${table.provider} = 'github' or ${table.url} !~ '[?#]'`,
    ),
    // Provider and kind must describe the same physical representation.
    check(
      'task_external_links_provider_kind_valid',
      sql`(${table.provider} = 'github' and ${table.kind} in ('pull_request', 'commit', 'ci_run')) or (${table.provider} = 'https' and ${table.kind} in ('document_url', 'report_url', 'generic_reference'))`,
    ),
    // HTTPS projections carry no repository subtype; GitHub rows keep it.
    check(
      'task_external_links_https_subtype_plain',
      sql`${table.provider} <> 'https' or (${table.repoOwner} is null and ${table.repoName} is null and ${table.externalRef} is null)`,
    ),
    // CI-run references are canonical positive decimal text; reject zero or
    // leading-zero aliases. Legacy GitHub PR/commit ref text is untouched.
    check(
      'task_external_links_ci_run_ref_digits',
      sql`${table.provider} <> 'github' or ${table.kind} <> 'ci_run' or (${table.externalRef} ~ '^[1-9][0-9]{0,63}$')`,
    ),
    check(
      'task_external_links_title_bounded',
      sql`char_length(${table.title}) <= 300`,
    ),
    check(
      'task_external_links_label_bounded',
      sql`${table.label} is null or char_length(${table.label}) between 1 and 120`,
    ),
    check(
      'task_external_links_source_bounded',
      sql`char_length(${table.source}) between 1 and 64`,
    ),
    check(
      'task_external_links_revision_bounded',
      sql`${table.revision} is null or char_length(${table.revision}) between 1 and 64`,
    ),
    check(
      'task_external_links_commit_shape',
      sql`${table.commit} is null or ${table.commit} ~ '^[0-9a-f]{7,40}$'`,
    ),
    check(
      'task_external_links_version_bounded',
      sql`${table.version} is null or char_length(${table.version}) between 1 and 64`,
    ),
    check(
      'task_external_links_cached_state_valid',
      sql`${table.cachedState} is null or ${table.cachedState} in ('open', 'draft', 'merged', 'closed')`,
    ),
  ],
);

// WP08 slice 1: immutable submission and evidence core.
//
// `task_submissions` is a minimal, independent, append-only snapshot of a task
// result captured before completion for WP09. It never replaces or mutates
// `task_completions`; completion keeps its own semantics.
export const taskSubmissions = pgTable(
  'task_submissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    taskVersion: integer('task_version').notNull(),
    submitterId: uuid('submitter_id').notNull(),
    criterionRef: text('criterion_ref').notNull(),
    criterionVersion: text('criterion_version').notNull(),
    criterionDigest: text('criterion_digest').notNull(),
    criterionText: text('criterion_text').default('').notNull(),
    criteriaMissing: boolean('criteria_missing').default(false).notNull(),
    result: text('result').default('').notNull(),
    /**
     * True when this row arrived through a V4 project restore. A restored
     * submission is preserved historical data; the local importing actor is
     * recorded separately by the `project_imported` audit event.
     */
    restored: boolean('restored').default(false).notNull(),
    sourceAuthorId: uuid('source_author_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_submissions_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.submitterId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_submissions_workspace_submitter_fk',
    }),
    unique('task_submissions_workspace_project_task_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.id,
    ),
    index('task_submissions_task_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.createdAt,
      table.id,
    ),
    check(
      'task_submissions_task_version_positive',
      sql`${table.taskVersion} > 0`,
    ),
    check(
      'task_submissions_criterion_ref_bounded',
      sql`char_length(${table.criterionRef}) between 1 and 120`,
    ),
    check(
      'task_submissions_criterion_version_bounded',
      sql`char_length(${table.criterionVersion}) between 1 and 64`,
    ),
    check(
      'task_submissions_criterion_digest_shape',
      sql`${table.criterionDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'task_submissions_criterion_text_bounded',
      sql`char_length(${table.criterionText}) <= 20000`,
    ),
    check(
      'task_submissions_result_bounded',
      sql`char_length(${table.result}) <= 20000`,
    ),
    check(
      'task_submissions_restored_shape',
      sql`${table.restored} = false or (${table.sourceAuthorId} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
  ],
);

// `task_evidence` is append-only evidence about a task. `self_report` rows
// carry an immutable artifact identity/source snapshot and optional progress
// plus submission linkage; `verified` rows are local attestations that bind an
// immutable evidence row and another principal's submission. `external_observation`
// is reserved for the next slice and is never derived from imported or cached
// GitHub fields. There is deliberately no foreign key to the deletable
// `task_external_links` table: the snapshot is captured inline so reference
// edits and deletions cannot orphan or mutate evidence history.
export const taskEvidence = pgTable(
  'task_evidence',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    provenance: text('provenance').notNull(),
    artifactId: uuid('artifact_id'),
    authorId: uuid('author_id'),
    subjectId: uuid('subject_id'),
    evidenceId: uuid('evidence_id'),
    submissionId: uuid('submission_id'),
    progressId: uuid('progress_id'),
    taskVersion: integer('task_version').notNull(),
    artifactProvider: text('artifact_provider'),
    artifactKind: text('artifact_kind'),
    artifactRepoOwner: text('artifact_repo_owner'),
    artifactRepoName: text('artifact_repo_name'),
    artifactExternalRef: text('artifact_external_ref'),
    artifactUrl: text('artifact_url'),
    artifactRevision: text('artifact_revision'),
    artifactCommit: text('artifact_commit'),
    artifactObservedCommit: text('artifact_observed_commit'),
    artifactObservedState: text('artifact_observed_state'),
    criterionRef: text('criterion_ref'),
    criterionVersion: text('criterion_version'),
    criterionDigest: text('criterion_digest'),
    criterionText: text('criterion_text'),
    criteriaMissing: boolean('criteria_missing'),
    verdict: text('verdict').notNull(),
    /**
     * True when this row arrived through a V4 project restore. Restored rows
     * preserve their source attribution and are never live local authority.
     */
    restored: boolean('restored').default(false).notNull(),
    sourceProvenance: text('source_provenance'),
    sourceAuthorId: uuid('source_author_id'),
    sourceSubjectId: uuid('source_subject_id'),
    sourceArtifactId: uuid('source_artifact_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_evidence_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_evidence_workspace_author_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.subjectId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_evidence_workspace_subject_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.submissionId,
      ],
      foreignColumns: [
        taskSubmissions.workspaceId,
        taskSubmissions.projectId,
        taskSubmissions.taskId,
        taskSubmissions.id,
      ],
      name: 'task_evidence_submission_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.progressId,
      ],
      foreignColumns: [
        taskProgress.workspaceId,
        taskProgress.projectId,
        taskProgress.taskId,
        taskProgress.id,
      ],
      name: 'task_evidence_progress_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.evidenceId,
      ],
      foreignColumns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.id,
      ],
      name: 'task_evidence_evidence_fk',
    }),
    unique('task_evidence_workspace_project_task_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.id,
    ),
    index('task_evidence_task_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.createdAt,
      table.id,
    ),
    check(
      'task_evidence_provenance_valid',
      sql`${table.provenance} in ('self_report', 'external_observation', 'verified', 'restored_verified')`,
    ),
    check(
      'task_evidence_source_provenance_valid',
      sql`${table.sourceProvenance} is null or ${table.sourceProvenance} in ('self_report', 'external_observation', 'verified')`,
    ),
    check(
      'task_evidence_restored_shape',
      sql`${table.restored} = false or (${table.sourceProvenance} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
    check(
      'task_evidence_restored_verified_shape',
      sql`${table.provenance} <> 'restored_verified' or (${table.restored} and ${table.sourceProvenance} = 'verified' and ${table.sourceSubjectId} is not null and ${table.evidenceId} is not null and ${table.submissionId} is not null and ${table.artifactId} is null and ${table.sourceArtifactId} is null and ${table.artifactProvider} is null and ${table.subjectId} is null and ${table.criterionRef} is not null and ${table.criterionVersion} is not null and ${table.criterionDigest} is not null and ${table.criterionText} is not null and ${table.criteriaMissing} is not null)`,
    ),
    check(
      'task_evidence_local_verified_shape',
      sql`${table.provenance} <> 'verified' or ${table.restored} = false`,
    ),
    check(
      'task_evidence_verdict_valid',
      sql`${table.verdict} in ('satisfied', 'not_satisfied', 'unknown')`,
    ),
    check('task_evidence_task_version_positive', sql`${table.taskVersion} > 0`),
    check(
      'task_evidence_author_shape',
      sql`${table.provenance} = 'restored_verified' or ${table.authorId} is not null`,
    ),
    check(
      'task_evidence_self_report_shape',
      sql`${table.provenance} <> 'self_report' or (${table.artifactId} is not null and ${table.artifactProvider} is not null and ${table.criterionRef} is not null and ${table.criterionVersion} is not null and ${table.criterionDigest} is not null and ${table.criterionText} is not null and ${table.criteriaMissing} is not null and ${table.evidenceId} is null)`,
    ),
    check(
      'task_evidence_observation_shape',
      sql`${table.provenance} <> 'external_observation' or (${table.artifactId} is not null and ${table.artifactProvider} is not null)`,
    ),
    check(
      'task_evidence_verified_shape',
      sql`${table.provenance} <> 'verified' or (${table.artifactId} is null and ${table.artifactProvider} is null and ${table.evidenceId} is not null and ${table.submissionId} is not null and ${table.subjectId} is not null and ${table.authorId} is not null and ${table.authorId} <> ${table.subjectId} and ${table.criterionRef} is not null and ${table.criterionVersion} is not null and ${table.criterionDigest} is not null and ${table.criterionText} is not null and ${table.criteriaMissing} is not null)`,
    ),
    check(
      'task_evidence_criterion_ref_bounded',
      sql`${table.criterionRef} is null or char_length(${table.criterionRef}) between 1 and 120`,
    ),
    check(
      'task_evidence_criterion_version_bounded',
      sql`${table.criterionVersion} is null or char_length(${table.criterionVersion}) between 1 and 64`,
    ),
    check(
      'task_evidence_criterion_digest_shape',
      sql`${table.criterionDigest} is null or ${table.criterionDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'task_evidence_criterion_text_bounded',
      sql`${table.criterionText} is null or char_length(${table.criterionText}) <= 20000`,
    ),
    check(
      'task_evidence_artifact_shape',
      sql`(${table.artifactProvider} is null and ${table.artifactKind} is null and ${table.artifactUrl} is null) or (${table.artifactProvider} is not null and ${table.artifactKind} is not null and ${table.artifactUrl} is not null)`,
    ),
    check(
      'task_evidence_artifact_provider_kind_valid',
      sql`${table.artifactProvider} is null or (${table.artifactProvider} = 'github' and ${table.artifactKind} in ('pull_request', 'commit', 'ci_run')) or (${table.artifactProvider} = 'https' and ${table.artifactKind} in ('document_url', 'report_url', 'generic_reference'))`,
    ),
    check(
      'task_evidence_artifact_repo_nonblank',
      sql`${table.artifactProvider} <> 'github' or (char_length(${table.artifactRepoOwner}) between 1 and 100 and char_length(${table.artifactRepoName}) between 1 and 100)`,
    ),
    check(
      'task_evidence_artifact_ref_nonblank',
      sql`${table.artifactProvider} <> 'github' or char_length(${table.artifactExternalRef}) between 1 and 64`,
    ),
    check(
      'task_evidence_artifact_url_valid',
      sql`${table.artifactUrl} is null or (char_length(${table.artifactUrl}) between 18 and 2048 and ${table.artifactUrl} ~ '^https://' and ${table.artifactUrl} !~ '://[^/]*@' and ((${table.artifactProvider} = 'github' and ${table.artifactUrl} ~ '^https://github\\.com/') or (${table.artifactProvider} = 'https' and ${table.artifactUrl} !~ '^https://github\\.com/' and ${table.artifactUrl} !~ '[?#]')))`,
    ),
    check(
      'task_evidence_artifact_https_subtype_plain',
      sql`${table.artifactProvider} <> 'https' or (${table.artifactRepoOwner} is null and ${table.artifactRepoName} is null and ${table.artifactExternalRef} is null and ${table.artifactCommit} is null and ${table.artifactObservedCommit} is null)`,
    ),
    check(
      'task_evidence_artifact_revision_bounded',
      sql`${table.artifactRevision} is null or char_length(${table.artifactRevision}) between 1 and 64`,
    ),
    check(
      'task_evidence_artifact_commit_shape',
      sql`${table.artifactCommit} is null or ${table.artifactCommit} ~ '^[0-9a-f]{7,40}$'`,
    ),
    check(
      'task_evidence_artifact_observed_commit_shape',
      sql`${table.artifactObservedCommit} is null or (${table.artifactProvider} = 'github' and ${table.artifactObservedCommit} ~ '^[0-9a-f]{40}$')`,
    ),
    check(
      'task_evidence_artifact_observed_state_valid',
      sql`${table.artifactObservedState} is null or ${table.artifactObservedState} in ('open', 'draft', 'merged', 'closed')`,
    ),
  ],
);

export const userInvitations = pgTable(
  'user_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    login: text('login').notNull(),
    displayName: text('display_name').notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedById: uuid('invited_by_id').notNull(),
    projectId: uuid('project_id'),
    projectRole: text('project_role', {
      enum: ['viewer', 'contributor', 'maintainer'],
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedPrincipalId: uuid('accepted_principal_id'),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.invitedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'user_invitations_workspace_inviter_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'user_invitations_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.acceptedPrincipalId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'user_invitations_workspace_accepted_principal_fk',
    }),
    uniqueIndex('user_invitations_token_hash_unique').on(table.tokenHash),
    uniqueIndex('user_invitations_open_login_unique')
      .on(table.workspaceId, sql`lower(${table.login})`)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    check(
      'user_invitations_login_valid',
      sql`char_length(${table.login}) between 1 and 128 and ${table.login} ~ '[^[:space:]]'`,
    ),
    check(
      'user_invitations_display_name_valid',
      sql`char_length(${table.displayName}) between 1 and 200 and ${table.displayName} ~ '[^[:space:]]'`,
    ),
    check(
      'user_invitations_token_hash_valid',
      sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'user_invitations_project_role_pair',
      sql`(${table.projectId} is null) = (${table.projectRole} is null)`,
    ),
    check(
      'user_invitations_project_role_valid',
      sql`${table.projectRole} is null or ${table.projectRole} in ('viewer', 'contributor', 'maintainer')`,
    ),
    check(
      'user_invitations_accept_revoke_exclusive',
      sql`${table.acceptedAt} is null or ${table.revokedAt} is null`,
    ),
  ],
);

export const notificationChannelChallenges = pgTable(
  'notification_channel_challenges',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    channel: text('channel', { enum: ['email', 'telegram'] }).notNull(),
    destination: text('destination').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').default(0).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'notification_channel_challenges_workspace_member_fk',
    }),
    uniqueIndex('notification_channel_challenges_open_unique')
      .on(table.workspaceId, table.principalId, table.channel)
      .where(sql`${table.consumedAt} is null`),
    check(
      'notification_channel_challenges_channel_valid',
      sql`${table.channel} in ('email', 'telegram')`,
    ),
    check(
      'notification_channel_challenges_code_hash_valid',
      sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'notification_channel_challenges_attempts_nonnegative',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export const mfaTotpFactors = pgTable(
  'mfa_totp_factors',
  {
    principalId: uuid('principal_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    secretCiphertext: text('secret_ciphertext').notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    lastUsedStep: integer('last_used_step'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'mfa_totp_factors_workspace_membership_fk',
    }),
    check(
      'mfa_totp_factors_secret_ciphertext_nonblank',
      sql`${table.secretCiphertext} ~ '[^[:space:]]'`,
    ),
    check(
      'mfa_totp_factors_last_used_step_nonnegative',
      sql`${table.lastUsedStep} is null or ${table.lastUsedStep} >= 0`,
    ),
  ],
);

export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'mfa_recovery_codes_workspace_membership_fk',
    }),
    uniqueIndex('mfa_recovery_codes_principal_hash_unique').on(
      table.principalId,
      table.codeHash,
    ),
    check(
      'mfa_recovery_codes_code_hash_valid',
      sql`${table.codeHash} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

export const oidcIdentities = pgTable(
  'oidc_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    principalId: uuid('principal_id').notNull(),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.principalId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'oidc_identities_workspace_membership_fk',
    }),
    uniqueIndex('oidc_identities_issuer_subject_unique').on(
      table.issuer,
      table.subject,
    ),
    uniqueIndex('oidc_identities_principal_issuer_unique').on(
      table.workspaceId,
      table.principalId,
      table.issuer,
    ),
    check(
      'oidc_identities_issuer_valid',
      sql`${table.issuer} ~ '^https://' and char_length(${table.issuer}) <= 500`,
    ),
    check(
      'oidc_identities_subject_valid',
      sql`${table.subject} ~ '[^[:space:]]' and char_length(${table.subject}) <= 255`,
    ),
  ],
);

export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    revision: integer('revision').default(1).notNull(),
    state: text('state', {
      enum: ['proposed', 'accepted', 'rejected', 'superseded'],
    })
      .default('proposed')
      .notNull(),
    title: text('title').notNull(),
    body: text('body').default('').notNull(),
    originKind: text('origin_kind', {
      enum: ['prose', 'question', 'answer'],
    })
      .default('prose')
      .notNull(),
    originQuestionId: uuid('origin_question_id'),
    originAnswerRevision: integer('origin_answer_revision'),
    predecessorId: uuid('predecessor_id'),
    successorId: uuid('successor_id'),
    version: integer('version').default(1).notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique('decisions_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'decisions_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'decisions_workspace_creator_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.successorId],
      foreignColumns: [table.workspaceId, table.projectId, table.id],
      name: 'decisions_workspace_project_successor_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.predecessorId],
      foreignColumns: [table.workspaceId, table.projectId, table.id],
      name: 'decisions_workspace_project_predecessor_fk',
    }),
    index('decisions_project_state_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.state,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex('decisions_workspace_project_successor_unique')
      .on(table.workspaceId, table.projectId, table.successorId)
      .where(sql`${table.successorId} is not null`),
    uniqueIndex('decisions_workspace_project_predecessor_unique')
      .on(table.workspaceId, table.projectId, table.predecessorId)
      .where(sql`${table.predecessorId} is not null`),
    check(
      'decisions_state_valid',
      sql`${table.state} in ('proposed','accepted','rejected','superseded')`,
    ),
    check(
      'decisions_revision_version_positive',
      sql`${table.revision} > 0 and ${table.version} > 0`,
    ),
    check(
      'decisions_superseded_successor_shape',
      sql`(${table.state} = 'superseded') = (${table.successorId} is not null)`,
    ),
    check(
      'decisions_no_self_reference',
      sql`${table.successorId} is null or ${table.successorId} <> ${table.id}`,
    ),
    check(
      'decisions_predecessor_shape',
      sql`${table.predecessorId} is null or (${table.state} = 'accepted' or ${table.state} = 'superseded')`,
    ),
    check(
      'decisions_title_bounded',
      sql`${table.title} ~ '[^[:space:]]' and char_length(${table.title}) <= 400`,
    ),
    check('decisions_body_bounded', sql`char_length(${table.body}) <= 20000`),
    check(
      'decisions_origin_shape',
      sql`(
        ${table.originKind} = 'prose' and ${table.originQuestionId} is null and ${table.originAnswerRevision} is null
      ) or (
        ${table.originKind} = 'question' and ${table.originQuestionId} is not null and ${table.originAnswerRevision} is null
      ) or (
        ${table.originKind} = 'answer' and ${table.originQuestionId} is not null
        and ${table.originAnswerRevision} is not null and ${table.originAnswerRevision} > 0
      )`,
    ),
  ],
);

export const decisionRevisions = pgTable(
  'decision_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    decisionId: uuid('decision_id').notNull(),
    revision: integer('revision').notNull(),
    title: text('title').notNull(),
    body: text('body').default('').notNull(),
    originKind: text('origin_kind', {
      enum: ['prose', 'question', 'answer'],
    })
      .default('prose')
      .notNull(),
    originQuestionId: uuid('origin_question_id'),
    originAnswerRevision: integer('origin_answer_revision'),
    authorId: uuid('author_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.decisionId],
      foreignColumns: [
        decisions.workspaceId,
        decisions.projectId,
        decisions.id,
      ],
      name: 'decision_revisions_workspace_project_decision_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.authorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'decision_revisions_workspace_author_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.originQuestionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'decision_revisions_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [table.originQuestionId, table.originAnswerRevision],
      foreignColumns: [answerRevisions.questionId, answerRevisions.revision],
      name: 'decision_revisions_origin_answer_fk',
    }),
    unique('decision_revisions_workspace_project_decision_revision_unique').on(
      table.workspaceId,
      table.projectId,
      table.decisionId,
      table.revision,
    ),
    index('decision_revisions_decision_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.decisionId,
      table.revision,
    ),
    check('decision_revisions_revision_positive', sql`${table.revision} > 0`),
    check(
      'decision_revisions_title_bounded',
      sql`${table.title} ~ '[^[:space:]]' and char_length(${table.title}) <= 400`,
    ),
    check(
      'decision_revisions_body_bounded',
      sql`char_length(${table.body}) <= 20000`,
    ),
    check(
      'decision_revisions_origin_shape',
      sql`(
        ${table.originKind} = 'prose' and ${table.originQuestionId} is null and ${table.originAnswerRevision} is null
      ) or (
        ${table.originKind} = 'question' and ${table.originQuestionId} is not null and ${table.originAnswerRevision} is null
      ) or (
        ${table.originKind} = 'answer' and ${table.originQuestionId} is not null
        and ${table.originAnswerRevision} is not null and ${table.originAnswerRevision} > 0
      )`,
    ),
  ],
);

export const decisionRevisionLinks = pgTable(
  'decision_revision_links',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    decisionId: uuid('decision_id').notNull(),
    revision: integer('revision').notNull(),
    taskId: uuid('task_id').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.decisionId, table.revision, table.taskId],
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.decisionId,
        table.revision,
      ],
      foreignColumns: [
        decisionRevisions.workspaceId,
        decisionRevisions.projectId,
        decisionRevisions.decisionId,
        decisionRevisions.revision,
      ],
      name: 'decision_revision_links_revision_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'decision_revision_links_task_fk',
    }),
    check(
      'decision_revision_links_revision_positive',
      sql`${table.revision} > 0`,
    ),
  ],
);

export const decisionEvents = pgTable(
  'decision_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    decisionId: uuid('decision_id').notNull(),
    event: text('event', {
      enum: [
        'proposed',
        'revised',
        'accepted',
        'rejected',
        'superseded',
        'restored',
      ],
    }).notNull(),
    revision: integer('revision').notNull(),
    state: text('state', {
      enum: ['proposed', 'accepted', 'rejected', 'superseded'],
    }).notNull(),
    actorId: uuid('actor_id').notNull(),
    reason: text('reason').default('').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.decisionId],
      foreignColumns: [
        decisions.workspaceId,
        decisions.projectId,
        decisions.id,
      ],
      name: 'decision_events_workspace_project_decision_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.actorId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'decision_events_workspace_actor_fk',
    }),
    index('decision_events_decision_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.decisionId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check('decision_events_revision_positive', sql`${table.revision} > 0`),
    check(
      'decision_events_state_valid',
      sql`${table.state} in ('proposed','accepted','rejected','superseded')`,
    ),
    check(
      'decision_events_reason_bounded',
      sql`char_length(${table.reason}) <= 1000`,
    ),
    check(
      'decision_events_metadata_object',
      sql`jsonb_typeof(${table.metadata}) = 'object'`,
    ),
  ],
);

/**
 * WP09 slice 1: immutable review requests.
 *
 * One request is appended per explicit review submission and is bound to the
 * exact immutable WP08 submission, the task version it observed, the criterion
 * identity and the claim generation that produced it. `expectedTaskVersion` is
 * the task version after the submission transition and is stored separately
 * from the input version. `generation` is null only for a non-claimable
 * grouping submission.
 */
export const taskReviews = pgTable(
  'task_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    submissionId: uuid('submission_id').notNull(),
    /** The frozen completion mode the submission reused. */
    mode: text('mode', { enum: ['claimed', 'quick', 'grouping'] }).notNull(),
    requestVersion: integer('request_version').notNull(),
    taskVersion: integer('task_version').notNull(),
    expectedTaskVersion: integer('expected_task_version').notNull(),
    criterionRef: text('criterion_ref').notNull(),
    criterionVersion: text('criterion_version').notNull(),
    criterionDigest: text('criterion_digest').notNull(),
    criterionText: text('criterion_text').default('').notNull(),
    criteriaMissing: boolean('criteria_missing').default(false).notNull(),
    generation: uuid('generation'),
    requestedById: uuid('requested_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    restored: boolean('restored').default(false).notNull(),
    sourceRequestedById: uuid('source_requested_by_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  },
  (table) => [
    unique('task_reviews_workspace_project_task_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.id,
    ),
    unique('task_reviews_submission_unique').on(
      table.workspaceId,
      table.projectId,
      table.submissionId,
    ),
    unique('task_reviews_request_version_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.requestVersion,
    ),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_reviews_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.submissionId,
      ],
      foreignColumns: [
        taskSubmissions.workspaceId,
        taskSubmissions.projectId,
        taskSubmissions.taskId,
        taskSubmissions.id,
      ],
      name: 'task_reviews_submission_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.requestedById],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_reviews_workspace_requester_fk',
    }),
    index('task_reviews_task_order_idx').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
      table.requestVersion.desc(),
    ),
    check('task_reviews_task_version_positive', sql`${table.taskVersion} > 0`),
    check(
      'task_reviews_expected_task_version_positive',
      sql`${table.expectedTaskVersion} > 0`,
    ),
    check(
      'task_reviews_request_version_positive',
      sql`${table.requestVersion} > 0`,
    ),
    check(
      'task_reviews_mode_valid',
      sql`${table.mode} in ('claimed', 'quick', 'grouping')`,
    ),
    check(
      'task_reviews_generation_shape',
      sql`(${table.mode} = 'grouping' and ${table.generation} is null) or (${table.mode} <> 'grouping' and ${table.generation} is not null)`,
    ),
    check(
      'task_reviews_criterion_ref_valid',
      sql`${table.criterionRef} = 'acceptance_criteria'`,
    ),
    check(
      'task_reviews_criterion_version_bounded',
      sql`char_length(${table.criterionVersion}) between 1 and 64`,
    ),
    check(
      'task_reviews_criterion_digest_shape',
      sql`${table.criterionDigest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'task_reviews_criterion_text_bounded',
      sql`char_length(${table.criterionText}) <= 20000`,
    ),
    check(
      'task_reviews_restored_shape',
      sql`${table.restored} = false or (${table.sourceRequestedById} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
  ],
);

/**
 * At most one immutable decision per review request. The reviewer is the
 * original authenticated principal; a same-principal decision is refused by the
 * domain command and by the `reviewer <> submitter` check below.
 */
export const taskReviewDecisions = pgTable(
  'task_review_decisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    requestId: uuid('request_id').notNull(),
    decision: text('decision', {
      enum: ['accepted', 'changes_requested'],
    }).notNull(),
    reviewerId: uuid('reviewer_id').notNull(),
    reason: text('reason').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    restored: boolean('restored').default(false).notNull(),
    sourceReviewerId: uuid('source_reviewer_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  },
  (table) => [
    unique('task_review_decisions_request_unique').on(table.requestId),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.requestId,
      ],
      foreignColumns: [
        taskReviews.workspaceId,
        taskReviews.projectId,
        taskReviews.taskId,
        taskReviews.id,
      ],
      name: 'task_review_decisions_request_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.reviewerId],
      foreignColumns: [principals.workspaceId, principals.id],
      name: 'task_review_decisions_workspace_reviewer_fk',
    }),
    check(
      'task_review_decisions_kind_valid',
      sql`${table.decision} in ('accepted', 'changes_requested')`,
    ),
    check(
      'task_review_decisions_reason_bounded',
      sql`char_length(${table.reason}) <= 1000`,
    ),
    check(
      'task_review_decisions_change_reason_nonblank',
      sql`${table.decision} <> 'changes_requested' or ${table.reason} ~ '[^[:space:]]'`,
    ),
    check(
      'task_review_decisions_restored_shape',
      sql`${table.restored} = false or (${table.sourceReviewerId} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
  ],
);

/**
 * Mutable current-state pointer: exactly one pending review per task, enforced
 * by the primary key and the unique request id. It is not history; the
 * append-only request and decision rows are.
 */
export const taskReviewPending = pgTable(
  'task_review_pending',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    requestId: uuid('request_id').notNull(),
    expectedTaskVersion: integer('expected_task_version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      name: 'task_review_pending_task_pk',
    }),
    unique('task_review_pending_request_unique').on(table.requestId),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.requestId,
      ],
      foreignColumns: [
        taskReviews.workspaceId,
        taskReviews.projectId,
        taskReviews.taskId,
        taskReviews.id,
      ],
      name: 'task_review_pending_request_fk',
    }),
    check(
      'task_review_pending_expected_task_version_positive',
      sql`${table.expectedTaskVersion} > 0`,
    ),
  ],
);

/**
 * WP10 bounded reminder occurrence identity. One row is the durable proof that
 * a given recipient was already reminded for one exact subject on one local
 * date, so a restart, a second worker or a repeated pass can never repeat it.
 * The typed links pin the exact source for later scope rechecks and keep the
 * provenance explicit without copying any authored body.
 */
const reminderKinds = [
  'due_tasks',
  'unanswered_questions',
  'review_pending',
  'stale_progress',
] as const;

export const reminderOccurrences = pgTable(
  'reminder_occurrences',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    recipientId: uuid('recipient_id').notNull(),
    kind: text('kind', { enum: reminderKinds }).notNull(),
    // Exactly the kind's subject: task id, question id, review request id or
    // claim generation. Uniform and non-null so it can anchor the identity.
    subjectId: uuid('subject_id').notNull(),
    taskId: uuid('task_id'),
    questionId: uuid('question_id'),
    reviewRequestId: uuid('review_request_id'),
    claimGeneration: uuid('claim_generation'),
    // Observed source version when the occurrence was emitted; a claim's
    // generation is its identity instead, so it is null for stale progress.
    sourceVersion: integer('source_version'),
    localDate: date('local_date', { mode: 'string' }).notNull(),
    notificationId: uuid('notification_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.recipientId,
        table.kind,
        table.subjectId,
        table.localDate,
      ],
      name: 'reminder_occurrences_identity_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'reminder_occurrences_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.recipientId],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'reminder_occurrences_workspace_recipient_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'reminder_occurrences_workspace_project_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.questionId],
      foreignColumns: [
        questions.workspaceId,
        questions.projectId,
        questions.id,
      ],
      name: 'reminder_occurrences_workspace_project_question_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.reviewRequestId,
      ],
      foreignColumns: [
        taskReviews.workspaceId,
        taskReviews.projectId,
        taskReviews.taskId,
        taskReviews.id,
      ],
      name: 'reminder_occurrences_workspace_project_task_review_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.taskId,
        table.claimGeneration,
      ],
      foreignColumns: [
        claims.workspaceId,
        claims.projectId,
        claims.taskId,
        claims.generation,
      ],
      name: 'reminder_occurrences_workspace_project_task_claim_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.recipientId,
        table.notificationId,
      ],
      foreignColumns: [
        notifications.workspaceId,
        notifications.projectId,
        notifications.recipientId,
        notifications.id,
      ],
      name: 'reminder_occurrences_workspace_project_recipient_notification_fk',
    }),
    // One delivered notification can prove at most one occurrence, so a
    // non-null link can never be shared by two occurrences.
    uniqueIndex('reminder_occurrences_notification_unique')
      .on(table.notificationId)
      .where(sql`${table.notificationId} is not null`),
    index('reminder_occurrences_recipient_date_idx').on(
      table.workspaceId,
      table.recipientId,
      table.localDate,
      table.kind,
    ),
    check(
      'reminder_occurrences_kind_valid',
      sql`${table.kind} in ('due_tasks', 'unanswered_questions', 'review_pending', 'stale_progress')`,
    ),
    // The uniform subject is exactly the kind's typed subject.
    check(
      'reminder_occurrences_subject_shape',
      sql`(
        (${table.kind} = 'due_tasks' and ${table.subjectId} = ${table.taskId})
        or (${table.kind} = 'unanswered_questions' and ${table.subjectId} = ${table.questionId})
        or (${table.kind} = 'review_pending' and ${table.subjectId} = ${table.reviewRequestId})
        or (${table.kind} = 'stale_progress' and ${table.subjectId} = ${table.claimGeneration})
      )`,
    ),
    // Exactly the links the kind needs; a question occurrence never carries a
    // task (the task is derived from the referenced question at the scoped
    // recheck), and the other kinds never carry a question.
    check(
      'reminder_occurrences_link_shape',
      sql`(
        (
          ${table.kind} = 'due_tasks'
          and ${table.taskId} is not null and ${table.questionId} is null
          and ${table.reviewRequestId} is null and ${table.claimGeneration} is null
        )
        or
        (
          ${table.kind} = 'unanswered_questions'
          and ${table.questionId} is not null and ${table.taskId} is null
          and ${table.reviewRequestId} is null and ${table.claimGeneration} is null
        )
        or
        (
          ${table.kind} = 'review_pending'
          and ${table.taskId} is not null and ${table.reviewRequestId} is not null
          and ${table.questionId} is null and ${table.claimGeneration} is null
        )
        or
        (
          ${table.kind} = 'stale_progress'
          and ${table.taskId} is not null and ${table.claimGeneration} is not null
          and ${table.questionId} is null and ${table.reviewRequestId} is null
        )
      )`,
    ),
    // A stale claim is identified by its generation; every other kind pins the
    // observed positive source version.
    check(
      'reminder_occurrences_version_shape',
      sql`(
        (${table.kind} = 'stale_progress' and ${table.sourceVersion} is null)
        or
        (${table.kind} <> 'stale_progress' and ${table.sourceVersion} is not null and ${table.sourceVersion} > 0)
      )`,
    ),
  ],
);

export const taskSeriesRevisions = pgTable(
  'task_series_revisions',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    seriesId: uuid('series_id').notNull(),
    // The immutable configuration revision number. A later edit appends the
    // next revision and advances the series pointer; it never rewrites this row.
    templateRevision: integer('template_revision').notNull(),
    cadence: text('cadence', {
      enum: ['daily', 'weekly', 'monthly'],
    }).notNull(),
    interval: integer('interval').notNull(),
    weekday: integer('weekday'),
    monthDay: integer('month_day'),
    startLocalDate: date('start_local_date', { mode: 'string' }).notNull(),
    // Inclusive: the occurrence on this exact local date is still due.
    endLocalDate: date('end_local_date', { mode: 'string' }),
    timezone: text('timezone').notNull(),
    dueDateOffsetDays: integer('due_date_offset_days').notNull(),
    planned: jsonb('planned').$type<RecurrencePlanned>().notNull(),
    // The genuine human authoriser for this revision. Metadata only: no stored
    // credential, no activity and no standing authority beyond this scope.
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    // True when this revision arrived through a V6 project restore. The local
    // importer is recorded in `created_by_id`; the original source author and
    // instant stay in the `source_*` pair so a second-hop export names the
    // true origin rather than the latest bundle.
    restored: boolean('restored').default(false).notNull(),
    sourceCreatedById: uuid('source_created_by_id'),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.seriesId,
        table.templateRevision,
      ],
      name: 'task_series_revisions_identity_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.seriesId],
      // Resolved lazily so the append-only revision can reference the series
      // while the series pointer references this table without a circular
      // definition; the staged insert keeps both constraints satisfiable.
      get foreignColumns(): [AnyPgColumn, AnyPgColumn, AnyPgColumn] {
        return [taskSeries.workspaceId, taskSeries.projectId, taskSeries.id];
      },
      name: 'task_series_revisions_series_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'task_series_revisions_authorizer_fk',
    }),
    check(
      'task_series_revisions_cadence_valid',
      sql`${table.cadence} in ('daily', 'weekly', 'monthly')`,
    ),
    check(
      'task_series_revisions_interval_bounded',
      sql`${table.interval} between 1 and 365`,
    ),
    check(
      'task_series_revisions_revision_positive',
      sql`${table.templateRevision} > 0`,
    ),
    check(
      'task_series_revisions_due_offset_bounded',
      sql`${table.dueDateOffsetDays} between 0 and 3650`,
    ),
    check(
      'task_series_revisions_weekday_range',
      sql`${table.weekday} is null or (${table.weekday} >= 1 and ${table.weekday} <= 7)`,
    ),
    check(
      'task_series_revisions_month_day_range',
      sql`${table.monthDay} is null or (${table.monthDay} >= 1 and ${table.monthDay} <= 31)`,
    ),
    check(
      'task_series_revisions_end_not_before_start',
      sql`${table.endLocalDate} is null or ${table.endLocalDate} >= ${table.startLocalDate}`,
    ),
    check(
      'task_series_revisions_cadence_shape',
      sql`(
        (${table.cadence} = 'daily' and ${table.weekday} is null and ${table.monthDay} is null)
        or
        (${table.cadence} = 'weekly' and ${table.weekday} is not null and ${table.monthDay} is null)
        or
        (${table.cadence} = 'monthly' and ${table.monthDay} is not null and ${table.weekday} is null)
      )`,
    ),
    check(
      'task_series_revisions_dates_in_supported_range',
      sql`(
        ${table.startLocalDate} between '0001-01-01' and '9999-12-31'
        and (${table.endLocalDate} is null or ${table.endLocalDate} between '0001-01-01' and '9999-12-31')
      )`,
    ),
    check(
      'task_series_revisions_restored_shape',
      sql`${table.restored} = false or (${table.sourceCreatedById} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
  ],
);

export const taskSeries = pgTable(
  'task_series',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    state: text('state', { enum: ['active', 'paused', 'ended'] })
      .default('active')
      .notNull(),
    // Optimistic concurrency for the mutable series row (state transitions).
    version: integer('version').default(1).notNull(),
    // The current configuration revision. Nullable only so a series and its
    // first revision can be staged inside one transaction: insert the series
    // with no pointer, insert the revision, then advance the pointer. The
    // composite foreign key is skipped while the pointer is null, so no
    // circular insert is required.
    currentRevision: integer('current_revision'),
    // The next unresolved occurrence, or null when there is no next slot (the
    // series ended, or the next occurrence would leave the supported calendar).
    nextLocalDate: date('next_local_date', { mode: 'string' }),
    // Compact watermark: the last occurrence local date a bounded pass skipped.
    // Older missed dates are never revisited and never stored as occurrence rows.
    skippedThroughLocalDate: date('skipped_through_local_date', {
      mode: 'string',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    // True when this series arrived through a V6 project restore. The source
    // lifecycle and creation instant stay in the `source_*` pair, distinct
    // from the parked local state and the local import transaction.
    restored: boolean('restored').default(false).notNull(),
    sourceState: text('source_state', { enum: ['active', 'paused', 'ended'] }),
    sourceCreatedAt: timestamp('source_created_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
      name: 'task_series_workspace_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'task_series_workspace_project_fk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.id,
        table.currentRevision,
      ],
      foreignColumns: [
        taskSeriesRevisions.workspaceId,
        taskSeriesRevisions.projectId,
        taskSeriesRevisions.seriesId,
        taskSeriesRevisions.templateRevision,
      ],
      name: 'task_series_current_revision_fk',
    }),
    unique('task_series_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    index('task_series_workspace_project_state_idx').on(
      table.workspaceId,
      table.projectId,
      table.state,
      table.nextLocalDate,
    ),
    check(
      'task_series_state_valid',
      sql`${table.state} in ('active', 'paused', 'ended')`,
    ),
    check('task_series_version_positive', sql`${table.version} > 0`),
    check(
      'task_series_current_revision_positive',
      sql`${table.currentRevision} is null or ${table.currentRevision} > 0`,
    ),
    check(
      'task_series_dates_in_supported_range',
      sql`(
        (${table.nextLocalDate} is null or ${table.nextLocalDate} between '0001-01-01' and '9999-12-31')
        and (${table.skippedThroughLocalDate} is null or ${table.skippedThroughLocalDate} between '0001-01-01' and '9999-12-31')
      )`,
    ),
    check(
      'task_series_skipped_through_before_next',
      sql`${table.skippedThroughLocalDate} is null or ${table.nextLocalDate} is null or ${table.skippedThroughLocalDate} < ${table.nextLocalDate}`,
    ),
    check(
      'task_series_restored_shape',
      sql`${table.restored} = false or (${table.sourceState} is not null and ${table.sourceCreatedAt} is not null)`,
    ),
    check(
      'task_series_source_state_valid',
      sql`${table.sourceState} is null or ${table.sourceState} in ('active', 'paused', 'ended')`,
    ),
  ],
);

export const recurrenceOccurrences = pgTable(
  'recurrence_occurrences',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    seriesId: uuid('series_id').notNull(),
    localDate: date('local_date', { mode: 'string' }).notNull(),
    // The exact immutable configuration revision the emitted task was created
    // under. A later series edit never rewrites this link.
    seriesRevision: integer('series_revision').notNull(),
    // A real materialisation only. Missed dates are never rows.
    taskId: uuid('task_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.seriesId, table.localDate],
      name: 'recurrence_occurrences_identity_pk',
    }),
    foreignKey({
      columns: [
        table.workspaceId,
        table.projectId,
        table.seriesId,
        table.seriesRevision,
      ],
      foreignColumns: [
        taskSeriesRevisions.workspaceId,
        taskSeriesRevisions.projectId,
        taskSeriesRevisions.seriesId,
        taskSeriesRevisions.templateRevision,
      ],
      name: 'recurrence_occurrences_revision_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'recurrence_occurrences_task_fk',
    }),
    // One emitted task proves at most one occurrence, across every series in
    // its actual workspace and project.
    unique('recurrence_occurrences_task_unique').on(
      table.workspaceId,
      table.projectId,
      table.taskId,
    ),
    check(
      'recurrence_occurrences_revision_positive',
      sql`${table.seriesRevision} > 0`,
    ),
    check(
      'recurrence_occurrences_date_in_supported_range',
      sql`${table.localDate} between '0001-01-01' and '9999-12-31'`,
    ),
  ],
);

/**
 * One project-scoped, immutable portable template snapshot.
 *
 * `payload` is the validated `arkebraid.template` v1 document (no identifiers,
 * history or authority) and is written once. The row's own id ties the snapshot
 * to that fixed payload; `payload_format`/`payload_version` are checked against
 * the payload itself so a later read can never reinterpret it. Only the
 * metadata columns (`name`, `description`, `state`, `version`, `updated_at` and
 * the archive pair) may change through the runtime's column-scoped UPDATE
 * grant; identity, scope, kind and the snapshot are insert-only.
 *
 * `created_by_id`/`archived_by_id` are local workspace memberships: attribution
 * inside this database, never data carried by the portable document.
 */
export const taskTemplates = pgTable(
  'task_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    kind: text('kind', { enum: ['task', 'project'] }).notNull(),
    state: text('state', { enum: ['active', 'archived'] })
      .default('active')
      .notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    payloadFormat: text('payload_format')
      .default('arkebraid.template')
      .notNull(),
    payloadVersion: integer('payload_version').default(1).notNull(),
    payload: jsonb('payload').$type<TemplateDocument>().notNull(),
    // Optimistic concurrency for the mutable metadata/archive row only.
    version: integer('version').default(1).notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedById: uuid('archived_by_id'),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
      name: 'task_templates_workspace_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'task_templates_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'task_templates_creator_membership_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.archivedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'task_templates_archiver_membership_fk',
    }),
    unique('task_templates_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    // Keyset pagination for an ordered project template list.
    index('task_templates_workspace_project_keyset_idx').on(
      table.workspaceId,
      table.projectId,
      table.state,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'task_templates_kind_valid',
      sql`${table.kind} in ('task', 'project')`,
    ),
    check(
      'task_templates_state_valid',
      sql`${table.state} in ('active', 'archived')`,
    ),
    check('task_templates_version_positive', sql`${table.version} > 0`),
    // Authored limits are code-point counts in the application contract; the
    // database only backstops them with encoding-independent byte bounds
    // (4 UTF-8 bytes per code point) so a SQL_ASCII database still accepts
    // every valid Unicode name.
    check(
      'task_templates_name_bounded',
      sql`octet_length(${table.name}) between 1 and 800`,
    ),
    check(
      'task_templates_description_bounded',
      sql`octet_length(${table.description}) between 0 and 8000`,
    ),
    check(
      'task_templates_payload_format_fixed',
      sql`${table.payloadFormat} = 'arkebraid.template'`,
    ),
    check(
      'task_templates_payload_version_fixed',
      sql`${table.payloadVersion} = 1`,
    ),
    check(
      'task_templates_payload_object',
      sql`jsonb_typeof(${table.payload}) = 'object'`,
    ),
    // Typed JSON discriminators: a missing key, JSON null, or a stringified
    // number must fail rather than pass through a NULL CHECK result.
    check(
      'task_templates_payload_format_ties',
      sql`${table.payload}->'format' is not distinct from to_jsonb(${table.payloadFormat})`,
    ),
    check(
      'task_templates_payload_version_ties',
      sql`${table.payload}->'schema_version' is not distinct from to_jsonb(${table.payloadVersion})`,
    ),
    check(
      'task_templates_payload_kind_ties',
      sql`${table.payload}->'kind' is not distinct from to_jsonb(${table.kind})`,
    ),
    check(
      'task_templates_archived_shape',
      sql`(${table.state} = 'active' and ${table.archivedAt} is null and ${table.archivedById} is null)
        or (${table.state} = 'archived' and ${table.archivedAt} is not null and ${table.archivedById} is not null)`,
    ),
  ],
);

// WP13: an optional project-scoped authored planning group with a nullable
// date-only target. It is pure grouping: it has no lifecycle, claim,
// readiness, dependency or review role, and it never changes task state.
// Identity and scope are immutable; only the authored metadata, target and
// archive pair advance the optimistic version.
export const projectMilestones = pgTable(
  'project_milestones',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    targetDate: date('target_date', { mode: 'string' }),
    state: text('state', { enum: ['active', 'archived'] })
      .default('active')
      .notNull(),
    // Optimistic concurrency for the mutable metadata/target/archive row only.
    version: integer('version').default(1).notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    archivedById: uuid('archived_by_id'),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId],
      foreignColumns: [workspaces.id],
      name: 'project_milestones_workspace_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
      name: 'project_milestones_workspace_project_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'project_milestones_creator_membership_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.archivedById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'project_milestones_archiver_membership_fk',
    }),
    unique('project_milestones_workspace_project_id_unique').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    // Keyset pagination for an ordered project milestone list.
    index('project_milestones_workspace_project_keyset_idx').on(
      table.workspaceId,
      table.projectId,
      table.state,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check(
      'project_milestones_state_valid',
      sql`${table.state} in ('active', 'archived')`,
    ),
    check('project_milestones_version_positive', sql`${table.version} > 0`),
    // Authored limits are code-point counts in the application contract; the
    // database only backstops them with encoding-independent byte bounds
    // (4 UTF-8 bytes per code point) so a SQL_ASCII database still accepts
    // every valid Unicode name.
    check(
      'project_milestones_name_bounded',
      sql`octet_length(${table.name}) between 1 and 800`,
    ),
    check(
      'project_milestones_description_bounded',
      sql`octet_length(${table.description}) between 0 and 8000`,
    ),
    // A target is an authored calendar day: no year zero, no BC, no
    // infinity, and never beyond 9999-12-31. PostgreSQL DATE has no year
    // zero, so the lower bound also rejects proleptic/BC values.
    check(
      'project_milestones_target_date_range',
      sql`${table.targetDate} is null or (${table.targetDate} >= date '0001-01-01' and ${table.targetDate} <= date '9999-12-31')`,
    ),
    check(
      'project_milestones_archived_shape',
      sql`(${table.state} = 'active' and ${table.archivedAt} is null and ${table.archivedById} is null)
        or (${table.state} = 'archived' and ${table.archivedAt} is not null and ${table.archivedById} is not null)`,
    ),
  ],
);

// WP13: one optional task-to-milestone link in a separate table. The
// composite scope foreign keys tie the link to a task and a milestone in the
// same workspace and project, so a link can never span projects or
// workspaces. The primary key is the task, which enforces at most one
// assignment; clearing membership deletes this row while the milestone's own
// identity and archive history are retained. Existing tasks keep their shape:
// no milestone column or wire field is added to tasks.
export const taskMilestoneLinks = pgTable(
  'task_milestone_links',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    milestoneId: uuid('milestone_id').notNull(),
    createdById: uuid('created_by_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      name: 'task_milestone_links_task_pk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.milestoneId],
      foreignColumns: [
        projectMilestones.workspaceId,
        projectMilestones.projectId,
        projectMilestones.id,
      ],
      name: 'task_milestone_links_milestone_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.projectId, table.taskId],
      foreignColumns: [tasks.workspaceId, tasks.projectId, tasks.id],
      name: 'task_milestone_links_task_fk',
    }),
    foreignKey({
      columns: [table.workspaceId, table.createdById],
      foreignColumns: [memberships.workspaceId, memberships.principalId],
      name: 'task_milestone_links_creator_membership_fk',
    }),
    // Reverse lookup for a milestone's assigned tasks.
    index('task_milestone_links_project_milestone_idx').on(
      table.workspaceId,
      table.projectId,
      table.milestoneId,
      table.taskId,
    ),
  ],
);
