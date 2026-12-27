import {
  projectContextResponseSchema,
  type ContextBlocker,
  type ContextArtifactReference,
  type ContextDecision,
  type ContextEvidence,
  type ContextHandoff,
  type ContextQuestion,
  type ContextQuery,
  type ContextReadyTask,
  type ContextReview,
  type ContextTask,
  type HandoffReceipt,
  type ProjectContext,
  type Question,
  type ReadyTask,
  type Task,
} from '@arkebraid/contracts';
import {
  actorInput,
  authorizedProject,
  fenceActor,
  project,
  readTransaction,
  uuid,
  type Actor,
  type Pool,
} from './context.js';
import { taskListIn } from './core.js';
import { listAcceptedDecisionsForContext } from './decisions.js';
import { listProjectArtifactReferencesForContext } from './artifacts.js';
import { listProjectEvidenceForContext } from './evidence.js';
import { listProjectReviewsForContext } from './reviews.js';
import { listQuestionsIn } from './questions.js';
import { cursor as cursorValue, encode, fingerprint } from './pagination.js';

const PREVIEW_LIMIT = 600;

export type {
  ContextBlocker,
  ContextArtifactReference,
  ContextHandoff,
  ContextQuestion,
  ContextReadyTask,
  ContextTask,
  ProjectContext,
  ProjectContextResponse,
} from '@arkebraid/contracts';

function previewText(text: string): { text: string; truncated: boolean } {
  const points = Array.from(text);
  const truncated = points.length > PREVIEW_LIMIT;
  return {
    text: truncated ? points.slice(0, PREVIEW_LIMIT).join('') : text,
    truncated,
  };
}

function contextTask(task: Task): ContextTask {
  const description = previewText(task.description);
  const acceptance = previewText(task.acceptance_criteria);
  return {
    ...task,
    description: description.text,
    description_truncated: description.truncated,
    acceptance_criteria: acceptance.text,
    acceptance_criteria_truncated: acceptance.truncated,
    detail: `/api/v1/tasks/${task.id}`,
  };
}

function contextReadyTask(
  task: Task & { selection_reason: ReadyTask['selection_reason'] },
): ContextReadyTask {
  return {
    ...contextTask(task),
    selection_reason: task.selection_reason,
  };
}

function contextQuestion(question: Question): ContextQuestion {
  const text = previewText(question.text);
  const answer = question.current_answer
    ? previewText(question.current_answer.answer)
    : null;
  return {
    id: question.id,
    version: question.version,
    task_id: question.task_id,
    requester: {
      id: question.requester.id,
      kind: question.requester.kind,
      display_name: question.requester.display_name,
    },
    addressee: {
      id: question.addressee.id,
      kind: question.addressee.kind,
      display_name: question.addressee.display_name,
    },
    text: text.text,
    text_truncated: text.truncated,
    blocking: question.blocking,
    state: question.state,
    answer_revision: question.answer_revision,
    current_answer:
      question.current_answer && answer
        ? {
            revision: question.current_answer.revision,
            question_version: question.current_answer.question_version,
            author_id: question.current_answer.author_id,
            answer: answer.text,
            truncated: answer.truncated,
            choice: question.current_answer.choice,
            choice_text: question.current_answer.choice_text,
            created_at: question.current_answer.created_at,
            detail: `/api/v1/questions/${question.id}`,
          }
        : null,
    detail: `/api/v1/questions/${question.id}`,
  };
}

type SectionMeta = {
  limit: number;
  returned: number;
  total?: number;
  truncated: boolean;
  next_cursor: string | null;
  continuation: { path: string; query: Record<string, string | number> } | null;
};

function forbiddenMeta(limit: number): SectionMeta {
  return {
    limit,
    returned: 0,
    truncated: false,
    next_cursor: null,
    continuation: null,
  };
}

function sectionMeta(
  limit: number,
  returned: number,
  total: number | undefined,
  nextCursor: string | null,
  continuation: SectionMeta['continuation'],
): SectionMeta {
  return {
    limit,
    returned,
    ...(total === undefined ? {} : { total }),
    truncated: nextCursor !== null || (total !== undefined && total > returned),
    next_cursor: nextCursor,
    continuation,
  };
}

interface BlockerRow {
  kind: 'open_question' | 'unsatisfied_prerequisite' | 'manual_blocker';
  task_id: string;
  task_number: number;
  task_title: string;
  task_lifecycle: Task['lifecycle'];
  task_version: number;
  question_id: string | null;
  question_version: number | null;
  answer_revision: number | null;
  question_state: string | null;
  blocking: boolean | null;
  prerequisite_task_id: string | null;
  prerequisite_number: number | null;
  prerequisite_title: string | null;
  prerequisite_lifecycle: Task['lifecycle'] | null;
  prerequisite_current_version: number | null;
  prerequisite_trashed: boolean | null;
  blocker_id: string | null;
  reason: string | null;
  set_by_id: string | null;
  set_at: Date | null;
  total: number;
}

function blockerValue(row: BlockerRow): ContextBlocker {
  const task = {
    id: row.task_id,
    number: row.task_number,
    title: row.task_title,
    lifecycle: row.task_lifecycle,
    version: row.task_version,
    detail: `/api/v1/tasks/${row.task_id}`,
  };
  if (row.kind === 'open_question') {
    return {
      kind: 'open_question',
      task,
      question: {
        id: row.question_id ?? '',
        version: row.question_version ?? 0,
        answer_revision: row.answer_revision ?? 0,
        state: 'open',
        blocking: true,
        detail: `/api/v1/questions/${row.question_id ?? ''}`,
      },
    };
  }
  if (row.kind === 'unsatisfied_prerequisite') {
    const prerequisiteTaskId = row.prerequisite_task_id ?? '';
    return {
      kind: 'unsatisfied_prerequisite',
      task,
      prerequisite: {
        task: {
          id: prerequisiteTaskId,
          number: row.prerequisite_number ?? 0,
          title: row.prerequisite_title ?? '',
          lifecycle: row.prerequisite_lifecycle ?? 'open',
          version: row.prerequisite_current_version ?? 0,
          trashed: row.prerequisite_trashed ?? false,
          detail: `/api/v1/tasks/${prerequisiteTaskId}`,
        },
        satisfied: false,
        detail: `/api/v1/tasks/${prerequisiteTaskId}`,
      },
    };
  }
  return {
    kind: 'manual_blocker',
    task,
    manual_blocker: {
      id: row.blocker_id ?? '',
      reason: row.reason ?? '',
      set_by_id: row.set_by_id ?? '',
      set_at: (row.set_at instanceof Date
        ? row.set_at
        : row.set_at
          ? new Date(row.set_at)
          : new Date(0)
      ).toISOString(),
      detail: `/api/v1/tasks/${row.task_id}`,
    },
  };
}

interface HandoffRow {
  id: string;
  task_id: string;
  generation: string;
  author_id: string;
  kind: 'handoff';
  note: string;
  question_id: string | null;
  released: boolean;
  handoff_receipt?: HandoffReceipt | null;
  created_at: Date;
  cursor_created_at: string;
  task_number: number;
  task_title: string;
  task_lifecycle: Task['lifecycle'];
  task_version: number;
}

function handoffValue(row: HandoffRow): ContextHandoff {
  const note = previewText(row.note);
  return {
    id: row.id,
    task_id: row.task_id,
    generation: row.generation,
    author_id: row.author_id,
    kind: 'handoff',
    note: note.text,
    note_truncated: note.truncated,
    question_id: row.question_id,
    released: row.released,
    handoff_receipt: row.handoff_receipt ?? null,
    created_at: row.created_at.toISOString(),
    task: {
      id: row.task_id,
      number: row.task_number,
      title: row.task_title,
      lifecycle: row.task_lifecycle,
      version: row.task_version,
      detail: `/api/v1/tasks/${row.task_id}`,
    },
  };
}

export async function getProjectContext(
  pool: Pool,
  actor: Actor,
  suppliedProjectId: string,
  query: ContextQuery,
): Promise<ProjectContext> {
  actor = actorInput(actor);
  const projectId = uuid(suppliedProjectId);
  const limit = query.limit;
  return readTransaction(pool, async (client) => {
    const asOfResult = await client.query<{ now: Date }>('SELECT now() AS now');
    const asOf = asOfResult.rows[0]?.now;
    if (!(asOf instanceof Date)) throw new Error('context as-of unavailable');
    const owner = await fenceActor(client, actor);
    const projectRow = await authorizedProject(
      client,
      actor,
      owner,
      projectId,
      'read',
    );
    const principal = await client.query<{
      kind: 'human' | 'agent';
      display_name: string;
    }>(
      `SELECT kind, display_name FROM public.principals
       WHERE workspace_id=$1 AND id=$2`,
      [actor.workspaceId, actor.principalId],
    );
    const principalRow = principal.rows[0];
    if (!principalRow) throw new Error('context principal unavailable');
    const access = owner
      ? { level: 'write' as const, pull_enabled: false }
      : await client
          .query<{
            level: 'read' | 'write';
            pull_enabled: boolean;
          }>(
            `SELECT level, pull_enabled FROM public.project_access
           WHERE workspace_id=$1 AND project_id=$2 AND principal_id=$3
           FOR SHARE`,
            [actor.workspaceId, projectId, actor.principalId],
          )
          .then((result) => result.rows[0]);
    if (!access) throw new Error('context access unavailable');

    const assignedPage = await taskListIn(
      client,
      actor,
      owner,
      projectId,
      {
        project_id: projectId,
        limit,
        trashed: false,
        assignee_id: actor.principalId,
      },
      false,
    );
    const assignedTotal = await client
      .query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.tasks
         WHERE workspace_id=$1 AND project_id=$2 AND assignee_id=$3
           AND trashed_at IS NULL`,
        [actor.workspaceId, projectId, actor.principalId],
      )
      .then((result) => result.rows[0]?.total ?? 0);

    const ready =
      access.level === 'write'
        ? await taskListIn(
            client,
            actor,
            owner,
            projectId,
            { project_id: projectId, limit },
            true,
          )
        : null;

    const addressedPage = await listQuestionsIn(
      client,
      actor,
      projectId,
      null,
      {
        limit,
        addressee_id: 'me',
      },
    );
    const requestedPage = await listQuestionsIn(
      client,
      actor,
      projectId,
      null,
      { limit, requester_id: 'me' },
    );
    const addressedTotal = await client
      .query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.questions
         WHERE workspace_id=$1 AND project_id=$2 AND addressee_id=$3`,
        [actor.workspaceId, projectId, actor.principalId],
      )
      .then((result) => result.rows[0]?.total ?? 0);
    const requestedTotal = await client
      .query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.questions
         WHERE workspace_id=$1 AND project_id=$2 AND requester_id=$3`,
        [actor.workspaceId, projectId, actor.principalId],
      )
      .then((result) => result.rows[0]?.total ?? 0);

    const handoffBound = fingerprint(
      actor,
      projectId,
      'context_handoffs',
      null,
    );
    const handoffCursor = cursorValue(
      query.handoff_cursor,
      handoffBound,
      'time',
    ) as { f: string; at: string; id: string } | null;
    const handoffLimit = limit + 1;
    const handoffResult = await client.query<HandoffRow>(
      `SELECT p.id, p.task_id, p.generation, p.author_id, p.kind, p.note,
              p.question_id, p.released, p.handoff_receipt, p.created_at,
              to_char(p.created_at AT TIME ZONE 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at,
              t.number AS task_number, t.title AS task_title,
              t.lifecycle AS task_lifecycle, t.version AS task_version
       FROM public.task_progress p
       JOIN public.tasks t
         ON t.workspace_id=p.workspace_id AND t.project_id=p.project_id
        AND t.id=p.task_id
       WHERE p.workspace_id=$1 AND p.project_id=$2 AND p.kind='handoff'
         AND ($3::timestamptz IS NULL OR (p.created_at,p.id) < ($3,$4::uuid))
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $5`,
      [
        actor.workspaceId,
        projectId,
        handoffCursor?.at ?? null,
        handoffCursor?.id ?? null,
        handoffLimit,
      ],
    );
    const handoffRows = handoffResult.rows.slice(0, limit);
    const handoffLast = handoffRows.at(-1);
    const handoffNext =
      handoffResult.rows.length > limit && handoffLast
        ? encode({
            f: handoffBound,
            at: handoffLast.cursor_created_at,
            id: handoffLast.id,
          })
        : null;
    const handoffTotal = await client
      .query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.task_progress
         WHERE workspace_id=$1 AND project_id=$2 AND kind='handoff'`,
        [actor.workspaceId, projectId],
      )
      .then((result) => result.rows[0]?.total ?? 0);

    const blockerTaskIds = await client
      .query<{ id: string }>(
        `SELECT id FROM public.tasks
         WHERE workspace_id=$1 AND project_id=$2 AND assignee_id=$3
           AND trashed_at IS NULL AND lifecycle IN ('open','in_progress')`,
        [actor.workspaceId, projectId, actor.principalId],
      )
      .then((result) => result.rows.map((row) => row.id));
    let blockerRows: BlockerRow[] = [];
    let blockerTotal = 0;
    if (blockerTaskIds.length > 0) {
      const blockerResult = await client.query<BlockerRow>(
        `SELECT kind, task_id, task_number, task_title, task_lifecycle, task_version,
                question_id, question_version, answer_revision, question_state, blocking,
                prerequisite_task_id, prerequisite_number,
                prerequisite_title, prerequisite_lifecycle, prerequisite_current_version,
                prerequisite_trashed, blocker_id, reason, set_by_id, set_at,
                (COUNT(*) OVER ())::int AS total
         FROM (
           SELECT 'open_question'::text AS kind,
                  t.id AS task_id, t.number AS task_number, t.title AS task_title,
                  t.lifecycle AS task_lifecycle, t.version AS task_version,
                  q.id AS question_id, q.version AS question_version,
                  q.answer_revision, q.state AS question_state, q.blocking,
                  NULL::uuid AS prerequisite_task_id,
                  NULL::integer AS prerequisite_number,
                  NULL::text AS prerequisite_title,
                  NULL::text AS prerequisite_lifecycle,
                  NULL::integer AS prerequisite_current_version,
                  NULL::boolean AS prerequisite_trashed,
                  NULL::uuid AS blocker_id, NULL::text AS reason,
                  NULL::uuid AS set_by_id, NULL::timestamptz AS set_at
           FROM public.tasks t
           JOIN public.questions q
             ON q.workspace_id=t.workspace_id AND q.project_id=t.project_id
            AND q.task_id=t.id
           WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id = ANY($3::uuid[])
             AND q.blocking AND q.state='open'
           UNION ALL
           SELECT 'unsatisfied_prerequisite'::text,
                  t.id, t.number, t.title, t.lifecycle, t.version,
                  NULL::uuid, NULL::integer, NULL::integer, NULL::text, NULL::boolean,
                  d.prerequisite_task_id, p.number, p.title,
                  p.lifecycle, p.version, p.trashed_at IS NOT NULL,
                  NULL::uuid, NULL::text, NULL::uuid, NULL::timestamptz
           FROM public.tasks t
           JOIN public.task_dependencies d
             ON d.workspace_id=t.workspace_id AND d.project_id=t.project_id
            AND d.dependent_task_id=t.id
           JOIN public.tasks p
             ON p.workspace_id=d.workspace_id
            AND p.project_id=d.prerequisite_project_id
            AND p.id=d.prerequisite_task_id
           WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id = ANY($3::uuid[])
             AND NOT (p.lifecycle='done' AND p.trashed_at IS NULL)
           UNION ALL
           SELECT 'manual_blocker'::text,
                  t.id, t.number, t.title, t.lifecycle, t.version,
                  NULL::uuid, NULL::integer, NULL::integer, NULL::text, NULL::boolean,
                  NULL::uuid, NULL::integer, NULL::text, NULL::text,
                  NULL::integer, NULL::boolean,
                  mb.id, mb.reason, mb.set_by_id, mb.set_at
           FROM public.tasks t
           JOIN public.manual_blockers mb
             ON mb.workspace_id=t.workspace_id AND mb.project_id=t.project_id
            AND mb.task_id=t.id
           WHERE t.workspace_id=$1 AND t.project_id=$2 AND t.id = ANY($3::uuid[])
             AND mb.cleared_at IS NULL
         ) AS b
         ORDER BY task_number ASC, kind ASC,
                  COALESCE(blocker_id, question_id, prerequisite_task_id) ASC
         LIMIT $4`,
        [actor.workspaceId, projectId, blockerTaskIds, limit + 1],
      );
      blockerRows = blockerResult.rows.slice(0, limit);
      blockerTotal = blockerResult.rows[0]?.total ?? 0;
    }

    const assignedMeta = sectionMeta(
      limit,
      assignedPage.returned,
      assignedTotal,
      assignedPage.next_cursor,
      assignedPage.next_cursor
        ? {
            path: '/api/v1/tasks',
            query: {
              project_id: projectId,
              limit: String(limit),
              assignee_id: actor.principalId,
              trashed: 'false',
              cursor: assignedPage.next_cursor,
            },
          }
        : null,
    );
    const readyMeta = ready
      ? sectionMeta(
          limit,
          ready.returned,
          undefined,
          ready.next_cursor,
          ready.next_cursor
            ? {
                path: '/api/v1/tasks/ready',
                query: {
                  project_id: projectId,
                  limit: String(limit),
                  cursor: ready.next_cursor,
                },
              }
            : null,
        )
      : forbiddenMeta(limit);
    const addressedMeta = sectionMeta(
      limit,
      addressedPage.returned,
      addressedTotal,
      addressedPage.next_cursor,
      addressedPage.next_cursor
        ? {
            path: `/api/v1/projects/${projectId}/questions`,
            query: {
              limit: String(limit),
              addressee_id: 'me',
              cursor: addressedPage.next_cursor,
            },
          }
        : null,
    );
    const requestedMeta = sectionMeta(
      limit,
      requestedPage.returned,
      requestedTotal,
      requestedPage.next_cursor,
      requestedPage.next_cursor
        ? {
            path: `/api/v1/projects/${projectId}/questions`,
            query: {
              limit: String(limit),
              requester_id: 'me',
              cursor: requestedPage.next_cursor,
            },
          }
        : null,
    );
    const handoffMeta = sectionMeta(
      limit,
      handoffRows.length,
      handoffTotal,
      handoffNext,
      handoffNext
        ? {
            path: `/api/v1/projects/${projectId}/context`,
            query: {
              limit: String(limit),
              handoff_cursor: handoffNext,
            },
          }
        : null,
    );
    const blockerMeta = sectionMeta(
      limit,
      blockerRows.length,
      blockerTotal,
      null,
      null,
    );

    const decisions =
      query.decisions === true
        ? await listAcceptedDecisionsForContext(client, actor, projectId, {
            limit,
            cursor: query.decisions_cursor,
          })
        : null;
    let decisionItems: ContextDecision[] = [];
    let decisionMeta: SectionMeta | undefined;
    if (decisions !== null) {
      const linkTaskIds = [
        ...new Set(
          decisions.decisions.flatMap((decision) =>
            decision.links.map((link) => link.task_id),
          ),
        ),
      ];
      const numbers = new Map<string, number>();
      if (linkTaskIds.length > 0) {
        const rows = await client.query<{ id: string; number: number }>(
          `SELECT id, number FROM public.tasks
           WHERE workspace_id=$1 AND project_id=$2 AND id = ANY($3::uuid[])`,
          [actor.workspaceId, projectId, linkTaskIds],
        );
        for (const row of rows.rows) numbers.set(row.id, row.number);
      }
      decisionItems = decisions.decisions.map((decision) => {
        const body = previewText(decision.body);
        return {
          id: decision.id,
          revision: decision.revision,
          state: decision.state,
          title: decision.title,
          body: body.text,
          body_truncated: body.truncated,
          origin: decision.origin,
          created_by: {
            id: decision.created_by.id,
            workspace_id: actor.workspaceId,
            kind: decision.created_by.kind,
            display_name: decision.created_by.display_name,
          },
          created_at: decision.created_at,
          // The projection declares a bounded link list; the full record stays
          // at `detail`.
          links: decision.links
            .flatMap((link) => {
              const number = numbers.get(link.task_id);
              return number === undefined
                ? []
                : [
                    {
                      task_id: link.task_id,
                      number,
                      detail: `/api/v1/tasks/${link.task_id}`,
                    },
                  ];
            })
            .slice(0, limit),
          detail: `/api/v1/projects/${projectId}/decisions/${decision.id}`,
        };
      });
      decisionMeta = sectionMeta(
        limit,
        decisions.returned,
        decisions.total,
        decisions.next_cursor,
        decisions.next_cursor
          ? {
              path: `/api/v1/projects/${projectId}/decisions`,
              query: {
                limit: String(limit),
                state: 'accepted',
                cursor: decisions.next_cursor,
              },
            }
          : null,
      );
    }

    const references =
      query.references === true
        ? await listProjectArtifactReferencesForContext(
            client,
            actor,
            projectId,
            { limit, cursor: query.references_cursor },
          )
        : null;
    let referenceItems: ContextArtifactReference[] = [];
    let referenceMeta: SectionMeta | undefined;
    if (references !== null) {
      const taskIds = [
        ...new Set(references.references.map((reference) => reference.task_id)),
      ];
      const tasks = new Map<string, { number: number; title: string }>();
      if (taskIds.length > 0) {
        const rows = await client.query<{
          id: string;
          number: number;
          title: string;
        }>(
          `SELECT id, number, title FROM public.tasks
           WHERE workspace_id=$1 AND project_id=$2 AND id = ANY($3::uuid[])`,
          [actor.workspaceId, projectId, taskIds],
        );
        for (const row of rows.rows)
          tasks.set(row.id, { number: row.number, title: row.title });
      }
      referenceItems = references.references.flatMap((reference) => {
        const task = tasks.get(reference.task_id);
        return task === undefined
          ? []
          : [
              {
                id: reference.id,
                kind: reference.kind,
                label: reference.label,
                url: reference.url,
                title: reference.title,
                task: {
                  id: reference.task_id,
                  number: task.number,
                  title: task.title,
                  detail: `/api/v1/tasks/${reference.task_id}`,
                },
                created_at: reference.created_at,
                detail: `/api/v1/tasks/${reference.task_id}/references`,
              },
            ];
      });
      referenceMeta = sectionMeta(
        limit,
        references.returned,
        undefined,
        references.next_cursor,
        references.next_cursor
          ? {
              path: `/api/v1/projects/${projectId}/references`,
              query: { limit: String(limit), cursor: references.next_cursor },
            }
          : null,
      );
    }

    const evidence =
      query.evidence === true
        ? await listProjectEvidenceForContext(client, actor, projectId, {
            limit,
            cursor: query.evidence_cursor,
          })
        : null;
    let evidenceItems: ContextEvidence[] = [];
    let evidenceMeta: SectionMeta | undefined;
    if (evidence !== null) {
      // Task number and title are joined inside the bounded page query, so the
      // LIMIT counts complete rows and a missing task cannot shorten a page
      // after pagination.
      evidenceItems = evidence.evidence.map((row) => ({
        id: row.id,
        provenance: row.provenance,
        verdict: row.verdict,
        task: {
          id: row.task_id,
          number: row.task_number,
          title: row.task_title,
          detail: `/api/v1/tasks/${row.task_id}`,
        },
        artifact: row.artifact,
        criterion_ref: row.criterion_ref,
        criterion_version: row.criterion_version,
        criterion_digest: row.criterion_digest,
        criteria_missing: row.criteria_missing,
        submission_id: row.submission_id,
        created_at: row.created_at,
        detail: `/api/v1/tasks/${row.task_id}/evidence`,
      }));
      evidenceMeta = sectionMeta(
        limit,
        evidence.returned,
        undefined,
        evidence.next_cursor,
        evidence.next_cursor
          ? {
              path: `/api/v1/projects/${projectId}/context`,
              query: {
                limit: String(limit),
                evidence: 'true',
                evidence_cursor: evidence.next_cursor,
              },
            }
          : null,
      );
    }

    const canReview = owner || projectRow.current_role === 'maintainer';
    const reviewSection =
      query.review === true
        ? canReview
          ? await listProjectReviewsForContext(client, actor, projectId, {
              limit,
              cursor: query.review_cursor,
            })
          : null
        : null;
    let reviewItems: ContextReview[] = [];
    let reviewMeta: SectionMeta | undefined;
    if (query.review === true) {
      if (reviewSection === null) {
        reviewMeta = forbiddenMeta(limit);
      } else {
        reviewItems = reviewSection.reviews.map((row) => ({
          request_id: row.request_id,
          submission_id: row.submission_id,
          task_id: row.task_id,
          task_number: row.task_number,
          task_title: row.task_title,
          mode: row.mode,
          task_version: row.task_version,
          expected_task_version: row.expected_task_version,
          criterion_ref: row.criterion_ref,
          criterion_version: row.criterion_version,
          criterion_digest: row.criterion_digest,
          criteria_missing: row.criteria_missing,
          generation: row.generation,
          requested_by_id: row.requested_by_id,
          requested_at: row.requested_at,
          detail: `/api/v1/tasks/${row.task_id}/review`,
        }));
        reviewMeta = sectionMeta(
          limit,
          reviewSection.returned,
          reviewSection.total,
          reviewSection.next_cursor,
          reviewSection.next_cursor
            ? {
                path: `/api/v1/projects/${projectId}/context`,
                query: {
                  limit: String(limit),
                  review: 'true',
                  review_cursor: reviewSection.next_cursor,
                },
              }
            : null,
        );
      }
    }

    const response = {
      identity: {
        principal: {
          id: actor.principalId,
          workspace_id: actor.workspaceId,
          kind: principalRow.kind,
          display_name: principalRow.display_name,
        },
        access: {
          level: access.level,
          pull_enabled: access.pull_enabled,
        },
      },
      project: {
        ...project(projectRow),
        detail: `/api/v1/projects/${projectId}`,
      },
      assigned_work: {
        ...assignedMeta,
        items: assignedPage.tasks.map(contextTask),
      },
      ready_work: ready
        ? {
            status: 'available' as const,
            scope: 'eligible_flat_leaf' as const,
            ...readyMeta,
            items: ready.tasks.map((task) =>
              contextReadyTask(
                task as Task & {
                  selection_reason: ReadyTask['selection_reason'];
                },
              ),
            ),
          }
        : {
            status: 'forbidden' as const,
            ...readyMeta,
            items: [],
          },
      addressed_questions: {
        ...addressedMeta,
        items: addressedPage.questions.map(contextQuestion),
      },
      requested_questions: {
        ...requestedMeta,
        items: requestedPage.questions.map(contextQuestion),
      },
      recent_handoffs: {
        ...handoffMeta,
        items: handoffRows.map(handoffValue),
      },
      prerequisites_blockers: {
        ...blockerMeta,
        items: blockerRows.map(blockerValue),
      },
      ...(decisionMeta === undefined
        ? {}
        : {
            decisions: {
              status: 'available' as const,
              scope: 'current_accepted_decisions' as const,
              ...decisionMeta,
              items: decisionItems,
            },
          }),
      ...(referenceMeta === undefined
        ? {}
        : {
            references: {
              status: 'available' as const,
              scope: 'project_artifact_references' as const,
              ...referenceMeta,
              items: referenceItems,
            },
          }),
      ...(evidenceMeta === undefined
        ? {}
        : {
            evidence: {
              status: 'available' as const,
              scope: 'project_evidence' as const,
              ...evidenceMeta,
              items: evidenceItems,
            },
          }),
      ...(reviewMeta === undefined
        ? {}
        : canReview
          ? {
              review: {
                status: 'available' as const,
                scope: 'project_pending_reviews' as const,
                ...reviewMeta,
                items: reviewItems,
              },
            }
          : {
              review: {
                status: 'forbidden' as const,
                ...reviewMeta,
                items: [],
              },
            }),
      truncation: {
        sections: [
          {
            section: 'assigned_work' as const,
            limit,
            returned: assignedMeta.returned,
            total: assignedMeta.total,
            truncated: assignedMeta.truncated,
            next_cursor: assignedMeta.next_cursor,
          },
          {
            section: 'ready_work' as const,
            limit,
            returned: readyMeta.returned,
            ...(readyMeta.total === undefined
              ? {}
              : { total: readyMeta.total }),
            truncated: readyMeta.truncated,
            next_cursor: readyMeta.next_cursor,
          },
          {
            section: 'addressed_questions' as const,
            limit,
            returned: addressedMeta.returned,
            total: addressedMeta.total,
            truncated: addressedMeta.truncated,
            next_cursor: addressedMeta.next_cursor,
          },
          {
            section: 'requested_questions' as const,
            limit,
            returned: requestedMeta.returned,
            total: requestedMeta.total,
            truncated: requestedMeta.truncated,
            next_cursor: requestedMeta.next_cursor,
          },
          {
            section: 'recent_handoffs' as const,
            limit,
            returned: handoffMeta.returned,
            total: handoffMeta.total,
            truncated: handoffMeta.truncated,
            next_cursor: handoffMeta.next_cursor,
          },
          {
            section: 'prerequisites_blockers' as const,
            limit,
            returned: blockerMeta.returned,
            total: blockerMeta.total,
            truncated: blockerMeta.truncated,
            next_cursor: blockerMeta.next_cursor,
          },
          ...(decisionMeta === undefined
            ? []
            : [
                {
                  section: 'decisions' as const,
                  limit,
                  returned: decisionMeta.returned,
                  total: decisionMeta.total,
                  truncated: decisionMeta.truncated,
                  next_cursor: decisionMeta.next_cursor,
                },
              ]),
          ...(referenceMeta === undefined
            ? []
            : [
                {
                  section: 'references' as const,
                  limit,
                  returned: referenceMeta.returned,
                  truncated: referenceMeta.truncated,
                  next_cursor: referenceMeta.next_cursor,
                },
              ]),
          ...(evidenceMeta === undefined
            ? []
            : [
                {
                  section: 'evidence' as const,
                  limit,
                  returned: evidenceMeta.returned,
                  truncated: evidenceMeta.truncated,
                  next_cursor: evidenceMeta.next_cursor,
                },
              ]),
          ...(reviewMeta === undefined
            ? []
            : [
                {
                  section: 'review' as const,
                  limit,
                  returned: reviewMeta.returned,
                  ...(reviewMeta.total === undefined
                    ? {}
                    : { total: reviewMeta.total }),
                  truncated: reviewMeta.truncated,
                  next_cursor: reviewMeta.next_cursor,
                },
              ]),
        ],
      },
      freshness: {
        as_of: asOf.toISOString(),
        mode: 'repeatable_read_snapshot',
        consistency: 'single_read_transaction',
        read_only: true,
        guarantees: [
          'All sections, counts, item versions and cursors in this response were read from one REPEATABLE READ transaction that performs no writes, with the single as-of time shown.',
          'Repeating this read without any mutation returns the same sections, counts, item versions and cursors.',
          'This read does not acknowledge notifications, mark inbox items read, resolve questions, claim work or change execution state.',
        ],
        does_not_guarantee: [
          'Concurrent commits after the as-of time are not reflected in this snapshot.',
          'This snapshot does not lock out writers; a later detail read or mutation revalidates the current version and relationships server-side.',
          'A stale item reference can resolve to a newer version, a moved or trashed record, or a conflict, so the snapshot is not a lock or a mutation precondition.',
        ],
      },
    };
    return projectContextResponseSchema.parse(response);
  });
}
