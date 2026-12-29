import { writeFileSync } from 'node:fs';
import { defineEval } from 'eve/evals';
import { equals, includes, satisfies } from 'eve/evals/expect';
import type { config } from './evals.config.js';

interface ConnectionResult {
  status: number;
  statusText: string;
  body?: unknown;
}

interface EvalCall {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  output: ConnectionResult;
  status: string;
}

const OPERATIONS = [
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

const bodyOf = (call: EvalCall | undefined): Record<string, unknown> => {
  const body = call?.output.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(`no JSON body recorded for ${call?.name ?? 'the call'}`);
  }
  return body as Record<string, unknown>;
};

/**
 * Native acceptance for the ArkeBraid OpenAPI recipe.
 *
 * The model is scripted, the connection is real: every call below is an
 * authenticated loopback request against the ArkeBraid API under test, so the
 * assertions read the server's own responses.
 *
 * Set EVE_EVAL_DEBUG=<path> to dump every recorded call and response.
 */
export default defineEval<typeof config>({
  async test(t) {
    const turn = await t.send(
      'Work the ArkeBraid task end to end: identify, read, claim, save, attach a reference, probe the review path and hand off.',
    );

    const calls = turn.toolCalls as unknown as EvalCall[];
    const find = (operation: string): EvalCall | undefined =>
      calls.find((call) => call.name === `arkebraid__${operation}`);
    const json = (operation: string): string =>
      JSON.stringify(
        calls.filter((call) => call.name === `arkebraid__${operation}`),
      );

    if (process.env.EVE_EVAL_DEBUG !== undefined) {
      writeFileSync(process.env.EVE_EVAL_DEBUG, JSON.stringify(calls, null, 1));
    }
    t.log(
      `recorded ${calls.length} connection calls: ${calls.map((call) => call.name).join(', ')}`,
    );

    t.check(
      calls.map((call) => call.name),
      equals(OPERATIONS.map((operation) => `arkebraid__${operation}`)),
    );

    // The identity call proves the credential resolved to the fixture principal.
    t.check(
      bodyOf(find('getIdentity')),
      satisfies(
        (body) =>
          (body['principal'] as { id?: string } | undefined)?.id ===
          process.env.ARKEBRAID_PRINCIPAL_ID,
        'the credential resolved to the scoped principal',
      ),
    );

    // Five writes, each fencing the version the server just returned. The
    // server refuses a stale or unquoted version, so quoting it is the proof
    // that the read-then-write pattern is correct.
    const fences = calls
      .map((call) => call.input['If-Match'])
      .filter((value) => value !== undefined);
    t.check(fences.length, equals(5));
    t.check(
      fences.every((value) => /^"[1-9][0-9]{0,9}"$/.test(String(value))),
      satisfies(
        (ok) => ok === true,
        'every write quotes a strong If-Match version',
      ),
    );

    const claim = find('claimTask');
    t.check(claim?.status, equals('completed'));
    t.check(
      bodyOf(claim),
      satisfies(
        (body) =>
          (body['active_claim'] as { generation?: string } | undefined)
            ?.generation !== undefined,
        'the claim reported its holder-bound generation',
      ),
    );

    const saved = bodyOf(find('saveTaskResult'));
    t.check(
      saved['progress'],
      satisfies(
        (progress) =>
          (progress as { task_id?: string } | undefined)?.task_id ===
          bodyOf(find('getTask'))['id'],
        'the saved result was persisted against the task',
      ),
    );

    // The stored reference is checked field by field, not by substring: it must
    // carry its own id, the exact recorded URL, and the progress id of the
    // result saved above.
    const reference = bodyOf(find('addTaskArtifactReference'));
    t.check(reference['kind'], equals('document_url'));
    t.check(reference['task_id'], equals(bodyOf(find('getTask'))['id']));
    t.check(
      reference['progress_id'],
      equals((saved['progress'] as { id?: string }).id),
    );
    t.check(
      reference['url'],
      satisfies(
        (url) =>
          typeof url === 'string' &&
          /^https:\/\/example\.invalid\/arkebraid-eve-recipe\/[0-9a-f-]{36}\/openapi\.json$/.test(
            url,
          ),
        'the recorded URL is the https placeholder the call sent',
      ),
    );
    t.check(
      reference['id'],
      satisfies(
        (value) => typeof value === 'string' && value.length >= 36,
        'the reference was persisted with its own id',
      ),
    );
    t.log(`persisted reference id: ${String(reference['id'])}`);

    // A directly bound task refuses the review path. The exact server decision
    // is the direct-versus-review boundary this fixture records.
    const review = find('submitTaskReview');
    t.check(review?.output.status, equals(409));
    t.check(
      bodyOf(review),
      satisfies(
        (body) =>
          (body['error'] as { code?: string } | undefined)?.code ===
          'review_not_required',
        'review submission is refused with review_not_required on a directly bound task',
      ),
    );

    const handoff = find('handoffTask');
    t.check(handoff?.output.status, equals(200));
    t.check(
      bodyOf(handoff),
      satisfies(
        (body) =>
          (body['progress'] as { id?: string } | undefined)?.id !== undefined &&
          (body['task'] as { active_claim?: unknown } | undefined)
            ?.active_claim === null,
        'the handoff recorded progress and released the claim',
      ),
    );

    // The genuine refusals stay in the record instead of being hidden.
    t.check(json('submitTaskReview'), includes('review_not_required'));

    t.log(`reply: ${turn.reply ?? '(none)'}`);
  },
});
