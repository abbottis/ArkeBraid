import {
  searchKindSchema,
  searchQuerySchema,
  searchResponseSchema,
  type SearchResponse,
} from '@arkebraid/contracts';
import {
  asActor,
  DomainError,
  record,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { fingerprint, encode, pageInput } from './pagination.js';

function position(cursor: string | undefined, scope: string) {
  if (cursor === undefined) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url');
    const value: unknown = JSON.parse(decoded.toString('utf8'));
    if (
      decoded.toString('base64url') !== cursor ||
      !record(value) ||
      Object.keys(value).length !== 3 ||
      value.f !== scope
    )
      throw new DomainError('validation_failed');
    return { kind: searchKindSchema.parse(value.kind), id: uuid(value.id) };
  } catch {
    throw new DomainError('validation_failed');
  }
}

export function searchWorkspace(
  pool: Pool,
  actor: Actor,
  supplied: unknown,
): Promise<SearchResponse> {
  const input = pageInput(searchQuerySchema, supplied);
  return asActor(pool, actor, undefined, async (client, current, owner) => {
    const scope = fingerprint(current, current.workspaceId, 'search', input.q);
    const after = position(input.cursor, scope);
    const { rows } = await client.query<SearchResponse['items'][number]>(
      `WITH visible AS NOT MATERIALIZED (
        SELECT p.id,p.name,p.description,p.objective FROM public.projects p
        WHERE p.workspace_id=$1 AND ($3::boolean OR EXISTS (
          SELECT 1 FROM public.project_access a
          WHERE a.workspace_id=$1 AND a.project_id=p.id AND a.principal_id=$2
        ))
      ), matched AS (
        SELECT 'project' AS kind,p.id,p.id AS project_id,p.name AS project_title,p.name AS title FROM visible p
        WHERE strpos(lower(concat_ws(E'\n',p.name,p.description,p.objective)),lower($4))>0
        UNION ALL
        SELECT 'task',t.id,t.project_id,p.name,t.title FROM public.tasks t JOIN visible p ON p.id=t.project_id
        WHERE t.workspace_id=$1 AND t.trashed_at IS NULL
          AND strpos(lower(concat_ws(E'\n',t.title,t.description)),lower($4))>0
        UNION ALL
        SELECT 'question',q.id,q.project_id,p.name,left(q.text,200) FROM public.questions q JOIN visible p ON p.id=q.project_id
        LEFT JOIN public.tasks t ON t.workspace_id=q.workspace_id AND t.project_id=q.project_id AND t.id=q.task_id
        WHERE q.workspace_id=$1 AND (q.task_id IS NULL OR t.trashed_at IS NULL)
          AND strpos(lower(q.text),lower($4))>0
        UNION ALL
        SELECT 'idea',i.id,i.project_id,p.name,i.title FROM public.ideas i JOIN visible p ON p.id=i.project_id
        WHERE i.workspace_id=$1 AND i.trashed_at IS NULL
          AND strpos(lower(concat_ws(E'\n',i.title,i.description)),lower($4))>0
      ) SELECT kind,id,project_id,project_title,title FROM matched
      WHERE $5::text IS NULL OR (kind,id)>($5,$6::uuid)
      ORDER BY kind,id LIMIT $7`,
      [
        current.workspaceId,
        current.principalId,
        owner,
        input.q,
        after?.kind ?? null,
        after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return searchResponseSchema.parse({
      items,
      returned: items.length,
      next_cursor:
        rows.length > input.limit && last
          ? encode({ f: scope, kind: last.kind, id: last.id })
          : null,
    });
  });
}
