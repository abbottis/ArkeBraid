import type {
  MockModelRequest,
  MockModelResponse,
  MockModelToolCall,
} from 'eve/evals';
import { RUN_ID } from '../lib/run-id.js';

/**
 * Deterministic scripted model for the fixture. It is not a language model
 * stand-in for product behaviour: it exists so the native run exercises the
 * real connection, headers, version fencing and receipts without a provider.
 *
 * Connection tools are not top-level model tools: eve exposes them through the
 * `eve__tool` dispatcher, so every step calls `eve__tool` with the connection's
 * `<connection>__<operationId>` name. Each step reads the version the server
 * just returned, because every write must quote the current task version in
 * `If-Match`.
 */
const STEPS = [
  'getIdentity',
  'getTask',
  'claimTask',
  'saveTaskResult',
  'addTaskArtifactReference',
  'getTask',
  'submitTaskReview',
  'getTask',
  'handoffTask',
] as const;

const taskId = (): string => {
  const value = process.env.ARKEBRAID_TASK_ID;
  if (value === undefined || value.length === 0) {
    throw new Error('ARKEBRAID_TASK_ID is not set.');
  }
  return value;
};

function parseJsonText(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function findValue(node: unknown, key: string, depth: number): unknown {
  if (depth > 8 || node === null) return undefined;
  if (typeof node === 'string') {
    const parsed = parseJsonText(node);
    return parsed === undefined ? undefined : findValue(parsed, key, depth + 1);
  }
  if (typeof node !== 'object') return undefined;
  if (!Array.isArray(node) && key in node) {
    const value = (node as Record<string, unknown>)[key];
    if (value !== undefined && value !== null) return value;
  }
  for (const child of Object.values(node)) {
    const found = findValue(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Newest value for `key` across the tool results already in the prompt. */
function latest(request: MockModelRequest, key: string): unknown {
  for (let index = request.toolResults.length - 1; index >= 0; index -= 1) {
    const result = request.toolResults[index];
    if (result === undefined) continue;
    const found = findValue(result.output, key, 0);
    if (found !== undefined) return found;
  }
  return undefined;
}

function required(request: MockModelRequest, key: string): string {
  const value = latest(request, key);
  if (value === undefined) {
    throw new Error(
      `no "${key}" in the tool results so far: ${JSON.stringify(
        request.toolResults.map((result) => result.output),
      )}`,
    );
  }
  return String(value);
}

/** Newest object stored under `key` in the tool results already in the prompt. */
function objectAt(
  request: MockModelRequest,
  key: string,
): Record<string, unknown> | undefined {
  const value = latest(request, key);
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Strong quoted If-Match fence, exactly as the API requires. */
function fence(request: MockModelRequest): string {
  return `"${required(request, 'version')}"`;
}

function call(
  operation: (typeof STEPS)[number],
  input: Record<string, unknown>,
): MockModelResponse {
  const toolCall: MockModelToolCall = {
    name: 'eve__tool',
    input: { name: `arkebraid__${operation}`, input },
  };
  return { toolCalls: [toolCall] };
}

export function arkebraidScenario(
  request: MockModelRequest,
): MockModelResponse {
  const step = request.toolResults.length;
  const operation = STEPS[step];
  if (operation === undefined) {
    return {
      text: `ArkeBraid fixture run finished after ${step} tool calls.`,
    };
  }

  const id = taskId();
  switch (operation) {
    case 'getIdentity':
      return call(operation, {});
    case 'getTask':
      return call(operation, { task_id: id });
    case 'claimTask':
      return call(operation, { task_id: id, 'If-Match': fence(request) });
    case 'saveTaskResult':
      return call(operation, {
        task_id: id,
        'If-Match': fence(request),
        body: {
          generation: required(request, 'generation'),
          result:
            'Eve recipe native run: read identity and task, claimed the task, saved this result and attached an artifact reference.',
        },
      });
    case 'addTaskArtifactReference': {
      const progress = objectAt(request, 'progress');
      if (progress === undefined || typeof progress['id'] !== 'string') {
        throw new Error('the saved result did not report a progress id');
      }
      return call(operation, {
        task_id: id,
        'If-Match': fence(request),
        body: {
          // A non-GitHub artifact reference must be an https URL and the
          // contract refuses `ref` alongside it. The recorded placeholder uses
          // a reserved TLD, so nothing is fetched or resolved. Uniqueness per
          // task needs a path segment: a query string is rejected by the
          // contract's HTTPS URL normalization (search and hash must be empty).
          kind: 'document_url',
          title: 'Pinned OpenAPI document for the Eve recipe fixture',
          url: `https://example.invalid/arkebraid-eve-recipe/${RUN_ID}/openapi.json`,
          // The reference is attached to the result saved above.
          progress_id: progress['id'],
        },
      });
    }
    case 'submitTaskReview':
      return call(operation, {
        task_id: id,
        'If-Match': fence(request),
        body: {
          mode: 'claimed',
          generation: required(request, 'generation'),
          result:
            'Eve recipe native run: review submission probe, expected to be refused on a directly bound task.',
        },
      });
    case 'handoffTask':
      return call(operation, {
        task_id: id,
        'If-Match': fence(request),
        body: {
          generation: required(request, 'generation'),
          note: `Eve recipe native run ${RUN_ID}: progress saved, artifact reference attached to it, claim released for the next worker.`,
          release: true,
        },
      });
  }
}
