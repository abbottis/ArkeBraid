import type { PoolClient } from 'pg';
import {
  commentCreateSchema,
  commentListQuerySchema,
  commentSchema,
  commentTargetSchema,
  idempotencyKeySchema,
  type AgentAction,
  type Comment,
  type CommentListResponse,
  type CommentTarget,
} from '@arkebraid/contracts';
import {
  DomainError,
  type AccessLevel,
  type Actor,
  type Pool,
  type ProjectRow,
} from './context.js';
import {
  asTask,
  audit,
  idempotent,
  parsed,
  purgeExpired,
  taskRow,
  writable,
  type WriteResult,
} from './core.js';
import { cursor, encode, fingerprint, pageInput } from './pagination.js';
import { asQuestion } from './questions.js';

type ResolvedTarget =
  | { kind: 'task'; id: string; trashed: boolean }
  | { kind: 'question'; id: string; taskId: string | null };
type CommentRow = Omit<Comment, 'author' | 'created_at'> & {
  author_kind: Comment['author']['kind'];
  author_name: string;
  cursor_at: string;
};

const columns = `c.id,c.project_id,c.task_id,c.question_id,c.author_id,c.text,
  p.kind AS author_kind,p.display_name AS author_name,
  to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;

function comment(row: CommentRow): Comment {
  return commentSchema.parse({
    id: row.id,
    project_id: row.project_id,
    task_id: row.task_id,
    question_id: row.question_id,
    author_id: row.author_id,
    author: {
      id: row.author_id,
      kind: row.author_kind,
      display_name: row.author_name,
    },
    text: row.text,
    created_at: new Date(row.cursor_at).toISOString(),
  });
}

/** Reuse the project and target fences without applying execution rules. */
function asCommentTarget<T>(
  pool: Pool,
  actor: Actor,
  supplied: CommentTarget,
  level: AccessLevel,
  execute: (
    client: PoolClient,
    current: Actor,
    project: ProjectRow,
    target: ResolvedTarget,
  ) => Promise<T>,
): Promise<T> {
  const target = parsed(commentTargetSchema, supplied);
  // A comment is a collaboration action; the target kind fixes which one. A
  // read-level listing is a plain read.
  const action: AgentAction =
    level === 'read'
      ? 'read'
      : target.kind === 'task'
        ? 'comment.create'
        : 'question.comment';
  if (target.kind === 'task')
    return asTask(
      pool,
      actor,
      target.id,
      level,
      action,
      (client, current, project, task) =>
        execute(client, current, project, {
          kind: 'task',
          id: task.id,
          trashed: task.trashed_at !== null,
        }),
    );
  return asQuestion(
    pool,
    actor,
    target.id,
    level,
    action,
    (client, current, project, question) =>
      execute(client, current, project, {
        kind: 'question',
        id: question.id,
        taskId: question.task_id,
      }),
  );
}

export async function listComments(
  pool: Pool,
  actor: Actor,
  target: CommentTarget,
  supplied: unknown,
): Promise<CommentListResponse> {
  const input = pageInput(commentListQuerySchema, supplied);
  return asCommentTarget(
    pool,
    actor,
    target,
    'read',
    async (client, current, project, selected) => {
      const bound = fingerprint(
        current,
        project.id,
        `${selected.kind}.comments`,
        selected.id,
      );
      const position = cursor(input.cursor, bound, 'time');
      if (position !== null && !('at' in position))
        throw new DomainError('validation_failed');
      const targetColumn = selected.kind === 'task' ? 'task_id' : 'question_id';
      const result = await client.query<CommentRow>(
        `SELECT ${columns} FROM public.comments c
       JOIN public.principals p ON p.workspace_id=c.workspace_id AND p.id=c.author_id
       WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.${targetColumn}=$3
         AND ($4::timestamptz IS NULL OR (c.created_at,c.id)<($4,$5::uuid))
       ORDER BY c.created_at DESC NULLS LAST,c.id DESC NULLS LAST LIMIT $6`,
        [
          current.workspaceId,
          project.id,
          selected.id,
          position?.at ?? null,
          position?.id ?? null,
          input.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, input.limit);
      const last = rows.at(-1);
      return {
        comments: rows.map(comment),
        returned: rows.length,
        next_cursor:
          result.rows.length > input.limit && last
            ? encode({ f: bound, at: last.cursor_at, id: last.id })
            : null,
      };
    },
  );
}

export async function createComment(
  pool: Pool,
  actor: Actor,
  target: CommentTarget,
  suppliedKey: string,
  supplied: unknown,
): Promise<WriteResult<Comment>> {
  const key = parsed(idempotencyKeySchema, suppliedKey);
  const input = parsed(commentCreateSchema, supplied);
  await purgeExpired(pool);
  return asCommentTarget(
    pool,
    actor,
    target,
    'write',
    (client, current, project, selected) =>
      idempotent(
        client,
        current,
        project.id,
        'comment.create',
        key,
        {
          project_id: project.id,
          target: { kind: selected.kind, id: selected.id },
          input,
        },
        201,
        commentSchema,
        async () => {
          writable(project);
          if (selected.kind === 'task' && selected.trashed)
            throw new DomainError('task_trashed');
          if (selected.kind === 'question' && selected.taskId !== null) {
            const task = await taskRow(
              client,
              current,
              selected.taskId,
              project.id,
            );
            if (task.trashed_at !== null) throw new DomainError('task_trashed');
          }
          const result = await client.query<CommentRow>(
            `WITH inserted AS (
             INSERT INTO public.comments (workspace_id,project_id,task_id,question_id,author_id,text,created_at)
             VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()) RETURNING *
           ) SELECT ${columns} FROM inserted c
           JOIN public.principals p ON p.workspace_id=c.workspace_id AND p.id=c.author_id`,
            [
              current.workspaceId,
              project.id,
              selected.kind === 'task' ? selected.id : null,
              selected.kind === 'question' ? selected.id : null,
              current.principalId,
              input.text,
            ],
          );
          const row = result.rows[0];
          if (!row) throw new DomainError('service_unavailable');
          await audit(
            client,
            current,
            `${selected.kind}_comment_created`,
            selected.id,
            {
              project_id: project.id,
              comment_id: row.id,
              ...(selected.kind === 'question' && selected.taskId !== null
                ? { task_id: selected.taskId }
                : {}),
            },
          );
          return comment(row);
        },
      ),
  );
}
