# Native client interoperability trials

On 2026-12-30 six native clients each completed one stage of a single synthetic
task chain on a disposable ArkeBraid `v1.0.0` deployment. The chain was bounded
and the observations below are the record for those six clients and that run
only. Install, skill discovery, reading and explicit native invocation are
separate evidence, and a missing observation is recorded as unreported.

> **One bounded chain, nothing more.** Six clients, one task, one synthetic
> fixture and one sequence of operator-assisted reassignments. Different
> clients needed different retries and reported different durations, so this is
> not matched repeated evidence and not comparative performance, cost or
> productivity data. Everything outside the recorded scope stays open. See
> [Open evaluations](#open-evaluations).

## Environment and method

| Item        | Value                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ArkeBraid   | tag [`v1.0.0`](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0), commit `e2c687e064ce7ff533ca1dc134b6814a4200c1a9`, published image digest `sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e` |
| Host        | Disposable Linux x86-64 venue, one deployment for the whole chain                                                                                                                                                              |
| Toolchain   | Node `26.13.1` and pnpm `10.34.9`, which built the local stdio adapter of the same release in the `core` profile                                                                                                               |
| Skills      | All nine canonical skill directories installed per client                                                                                                                                                                      |
| Credentials | One short-lived named Worker credential per client with scoped Write and pull on one synthetic project                                                                                                                         |
| API control | A separate control observed own-project `200` and unrelated-project `404` for each client outside the timed sessions                                                                                                           |
| Date        | 2026-12-30, in the order Muse, Claude, Vibe, Grok, OpenCode, Antigravity                                                                                                                                                       |

Method as actually executed:

- Each client used its own short-lived named Worker credential on one shared
  synthetic task that carried one named acceptance stage per client. The
  operator explicitly reassigned the idle released work between consecutive
  participants, not after every stage by assumption.
- Every stage saved a result and released a structured handoff that freed the
  claim. An independent database readback confirmed six released generations
  and five exact cross-harness acknowledgements of the previous persisted
  handoff on the same task, each with a fresh generation for a different
  principal.
- The fixture is a synthetic function that trims, collapses whitespace,
  lowercases and preserves punctuation across six channel entry points in one
  source file. The task record describes the fixture and its acceptance
  criteria, while the source file itself lives in the checked-out repository.
  Each stage targeted its own named test, and the final check reran the same
  six tests without weakening them. The baseline Python tests failed and the
  unchanged combined suite passed all six.
- Muse's shell test and Git commit were operator-assisted, not native shell
  successes. Claude independently validated that test result and the exact
  commit before it claimed.
- Durations and token or cache buckets are as reported by each client. They
  exclude setup and reassignment and are reported individually, never summed.

## Results at a glance

| Client                 | Version                        | Reported model             | Native duration                         | Stage outcome                                                             |
| ---------------------- | ------------------------------ | -------------------------- | --------------------------------------- | ------------------------------------------------------------------------- |
| Muse Code              | 1.5.5, build 1.5.5-R11585.1    | `muse-spark-1.3`           | 200 s first attempt, 91 s resume        | Read, claim, edit and released receipt, verified by Claude                |
| Claude Code            | 2.1.358                        | `claude-sonnet-5-5`        | 48 s                                    | Read, validated Muse, edited, tested, committed and released              |
| Mistral Vibe           | 3.2.10                         | `mistral-5-0-flash`        | 101 s                                   | Read, acknowledged Claude, edited, tested and released                    |
| Grok Build             | 2.0.31 unified, public 1.0.122 | `grok-4.7`                 | 76 s                                    | Read, acknowledged Vibe, edited, tested, committed and released           |
| OpenCode               | 2.7.0                          | `opencode/crux-alpha-free` | 172.2 s first event span, 52.9 s resume | Read, acknowledged Grok, edited, tested, saved, released on a second turn |
| Google Antigravity CLI | 1.6.6                          | `gemini-4-neon`            | 123 s                                   | Read, acknowledged OpenCode, edited, tested, committed and released       |

The optional supplemental receiver at the end of the chain is reported
separately and is not one of the six target clients. See
[Optional supplemental receiver](#optional-supplemental-receiver).

## Muse Code

- **Version and model.** `1.5.5`, build `1.5.5-R11585.1`, reported model
  `muse-spark-1.3`.
- **Duration.** 200 s for the first attempt and 91 s for the resume.
- **Discovery and scope.** The native project skill listing found the nine
  directories under the project `.agents/skills` root. The scoped read, claim
  and the synthetic email edit were observed. The client's MCP registration
  syntax was not reported.
- **Approvals.** 0 interactive approval prompts observed.
- **Interventions.** The shell test and commit commands failed before execution
  with a sandbox address-configuration error (`RTM_NEWADDR: Operation not
permitted`). A transient SSH forwarding failure interrupted save and handoff.
  The operator restored the tunnel, ran `test_email` independently and committed
  the Muse edit. Muse then resumed its own generation natively, saved progress
  with the operator attribution and released a structured receipt in that same
  generation.
- **Independent proof.** The following Claude run verified the Muse receipt, the
  email test and the exact Git commit before claiming.
- **Measured gaps.** Native shell execution and a native commit were not shown,
  while the same-generation saved progress and releasing handoff were native.
  The first attempt timed out with no final usage event.
- **Usage as reported.** Resume: 607,419 input tokens including 527,511 cached,
  and 2,797 output tokens.

## Muse Code restricted shell control

A separate restricted control ran on 2026-12-30 on a fresh detached disposable
clone of the green synthetic tree. It is not part of the published six-client
outcomes, times or model and usage data. The control used Muse Code `1.5.5`
(`1.5.5-R11585.1`) with the same `muse-spark-1.3` model, zero MCP servers, the
built-in bash tool, on-request approvals and a managed shell started with
`--sandbox-network` restricted. It requested the literal command
`python3 -m unittest -v test_labels.LabelsTest.test_email`. The native policy
allowed one bash attempt, and the bundled helper stopped before Python started
with `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`. No test
result was produced, the CLI exited 1 after 9 seconds and the clone stayed
clean.

Stock bubblewrap `0.11.1` passed separate operator namespace controls on the
same host, and it was never substituted for the client. AppArmor's active
unprivileged user namespace restriction and a path-specific profile could
contribute, but no matching kernel denial was found and no cause is proved.
Vendor `.git` protection is a separate concern and was not exercised here. See
the [Muse Code permissions](https://dev.meta.ai/docs/muse-code/permissions)
guide for the vendor boundary. The safe split stays the published one: native
Muse edit, operator test and commit, native same-generation result and
releasing receipt.

## Claude Code

- **Version and model.** `2.1.358`, reported model `claude-sonnet-5-5`.
- **Duration.** 48 s.
- **Discovery and scope.** All nine skills were listed and `Skill(arkebraid)`
  was invoked. The historical `.mcp.json` registration syntax was not
  re-observed in this run. The run read the scoped project and task, validated
  the Muse email test and the exact Git commit before claiming with its
  receipt, edited the web entry point, passed `test_web`, committed, saved
  progress and released a structured handoff.
- **Approvals.** Scoped native permission rules, 0 interactive approval prompts
  and 2 denied tool attempts.
- **Interventions.** The first 5 s run used an expired Claude login and did not
  invoke the skill. The operator renewed the login and reassigned the released
  task.
- **Independent proof.** The following Vibe run acknowledged the persisted
  Claude handoff with a fresh generation.
- **Measured gaps.** One model and one permission rule set were exercised. No
  hosted configuration was used.
- **Usage as reported.** 30 input tokens, 28,880 cache creation input tokens,
  457,613 cache-read input tokens and 3,812 output tokens.

## Mistral Vibe

- **Version and model.** `3.2.10`, reported model `mistral-5-0-flash`.
- **Duration.** 101 s.
- **Discovery and scope.** Native scoped read was observed, and the exact Claude
  receipt was acknowledged before the mobile edit, `test_mobile`, commit,
  progress and structured release. The skill discovery root and the MCP
  registration syntax were not reported.
- **Approvals.** 0 interactive prompts and 2 headless Bash approval denials
  under the scoped policy.
- **Interventions.** Two initialization attempts of 14 s and 6 s failed at
  authentication. The operator renewed the login and the isolated profile used
  the refreshed native credential store. The CLI then returned `turn_limit`
  after successfully handing off. Independent readback and the Git test
  established the partial-run boundary.
- **Independent proof.** The following Grok run acknowledged the persisted Vibe
  handoff.
- **Measured gaps.** Authentication renewal required operator action and the
  turn ended after handoff rather than inside a single clean turn.
- **Usage as reported.** 637,708 input tokens including 604,672 cached, and
  10,309 output tokens.

## Grok Build

- **Version and model.** `2.0.31` unified, public `1.0.122`, reported model
  `grok-4.7`.
- **Duration.** 76 s.
- **Discovery and scope.** An isolated native inspect listed the nine project
  skills, and the stdio catalogue connected after the synthetic working
  directory was trusted. The final run used precise native allow rules,
  verified and acknowledged the Vibe receipt, fixed the export entry point,
  passed `test_export`, committed, saved progress and released a structured
  receipt.
- **Approvals.** 0 interactive approvals in headless mode.
- **Interventions.** Earlier headless attempts were blocked by permission for
  `get_me` at 39 s, `list_ready_tasks` at 28 s and a compound shell command at
  30 s. The recorded final run is the one that used precise native allow rules.
- **Independent proof.** The following OpenCode run acknowledged the persisted
  Grok handoff.
- **Measured gaps.** Three earlier attempts were lost to permission handling.
  One model and one headless policy were exercised.
- **Usage as reported.** 44,019 input tokens, 706,944 cache-read input tokens
  and 6,269 output tokens.

## OpenCode

- **Version and model.** `2.7.0`, reported model `opencode/crux-alpha-free`.
- **Duration.** 172.2 s for the first event span and 52.9 s for the resume.
- **Discovery and scope.** The cold standalone list reproduced the existing
  empty-registry result described in
  [OpenCode 2.7.0 cold-location diagnostic](#opencode-270-cold-location-diagnostic).
  With the service warmed on the same loopback service and the same project
  directory, OpenCode invoked its native `arkebraid` skill, read scope, verified
  and acknowledged the Grok receipt, fixed the catalog entry point, passed
  `test_catalog`, committed and saved the result. The first run reached its time
  limit before release. A second native turn on the same claim saved a
  structured releasing handoff and confirmed no active claim.
- **Approvals.** 0 interactive approvals observed with narrow local permissions.
- **Interventions.** The first run hit its time limit after the commit and before
  release, so a second native turn on the same claim completed the handoff.
- **Independent proof.** The following Antigravity run acknowledged the
  persisted OpenCode catalog receipt.
- **Measured gaps.** One model, one local profile and the exercised path below.
- **Usage as reported.** First span: 30,659 input tokens, 315,264 cache-read
  input tokens and 2,056 output tokens. Resume: 13,447 input tokens, 25,000
  cache-read input tokens and 863 output tokens.

## Google Antigravity CLI

- **Version and model.** `1.6.6`, reported model `gemini-4-neon` from native
  generated-step metadata.
- **Duration.** 123 s.
- **Discovery and scope.** The nine release skills were installed under the
  project `.agents/skills` root, the native run read the `arkebraid` skill and
  discovered the stdio tools. The MCP registration syntax was not reported. The
  run read the scoped task, verified and acknowledged the OpenCode catalog
  receipt, fixed the search entry point, passed `test_search`, committed, saved
  progress and released a structured receipt.
- **Approvals.** 0 interactive approvals observed with the scoped configuration.
- **Interventions.** The first 3 s run was blocked by expired authentication.
  The owner reauthenticated and the isolated profile used the refreshed native
  credential files. The print turn timed out after the effects above and
  reported partial output. Independent API and database readback confirmed the
  released receipt.
- **Independent proof.** The optional supplemental receiver below verified the
  Antigravity receipt through independent API and PostgreSQL readback, and both
  confirmed the task done at version 32 with no active claim.
- **Measured gaps.** The timed-out print turn left only partial output, and the
  run needed a fresh authentication.
- **Usage as reported.** 62,689 input tokens, 9,835 output tokens, 445,439
  cache-read input tokens and 5,757 thinking tokens.

## Handoff chain, persistence and tests

- The six released generations persisted on one task, and independent database
  readback recorded six structured releasing receipts.
- Exactly five cross-harness acknowledgements occurred inside the chain, each
  of the previous persisted handoff on the same task and each with a fresh
  generation for a different principal: Claude acknowledged Muse, Vibe
  acknowledged Claude, Grok acknowledged Vibe, OpenCode acknowledged Grok and
  Antigravity acknowledged OpenCode.
- Between consecutive participants the operator explicitly reassigned the idle
  released work to the next principal. No client resumed another client's live
  claim.
- The synthetic baseline Python tests failed before the chain, each stage passed
  its own named test, and the final unchanged run of all six tests passed:
  `test_email`, `test_web`, `test_mobile`, `test_export`, `test_catalog` and
  `test_search`.
- Muse's `test_email` and the Muse Git commit were run by the operator, and
  Claude independently validated both before claiming.
- The optional receiver's completed claim and exact acknowledgement were
  confirmed independently through API and PostgreSQL readback, and they join to
  Antigravity's released, structured receipt on the same task. That sixth
  acknowledgement stays distinct from the five intra-six acknowledgements above.

## OpenCode 2.7.0 cold-location diagnostic

The cold standalone failure is a local client startup-ordering issue, not an
ArkeBraid endpoint fault. The evidence is:

- The V2 configuration was visible to `debug config` on every run.
- Each fresh `mcp list --standalone` could print `No MCP servers configured`
  even though the configuration was present.
- On one authenticated loopback service and one exact project directory, the
  observed trace showed `mcp list` change from empty to `arkebraid pending`
  after `debug agents` and to `arkebraid connected` after initialization. That
  ordering was observed, not a guaranteed workaround. The capture shows the
  `initialize` and `tools/list` exchanges.
- A control project whose configuration contained only a disabled local server
  returned HTTP 200 with an empty backend list on a cold list, and returned the
  disabled record on the same service and location after five seconds. The
  control configuration was
  `{"mcp":{"servers":{"disabled-control":{"type":"local","command":["/bin/false"],"disabled":true}}}}`,
  so no MCP process existed and no ArkeBraid endpoint was involved.
- That localizes the failure to OpenCode's registry-read and registration
  ordering, which is consistent with
  [upstream issue 54192](https://github.com/anomalyco/opencode/issues/54192).
  The shipped handler calls `servers()` without a configuration readiness
  barrier, see the
  [v2.7.0 handler](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/server/src/handlers/mcp.ts)
  and the
  [v2.7.0 registration plugin](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/config/plugin/mcp.ts).

This is an observation about one client version, not a confirmed upstream fix
and not a requirement to change ArkeBraid. See the
[OpenCode 2.7.0 changelog](https://opencode.ai/changelog/v2.7.0) for the release
the observation is bound to.

Limitations of the exercised OpenCode path:

- The workflow used `protocol: "legacy"` and `codemode: false` so that the
  direct ArkeBraid tools were reachable, plus a deny-by-default rule set that
  allowed only the scoped native skill, MCP, file and shell actions.
- The release's default explore execution and the change to direct web fetching
  were outside the exercised path. No custom explore, web fetch or Code Mode
  script was run.
- The newer `opencode_api` action remained denied.
- The cold reproduction used the ordinary V2 server registration and occurred
  before model tool permission evaluation.

## Optional supplemental receiver

Codex CLI `0.180.0` was the optional receiver only, not one of the six target
clients. In one native 41-second turn with scoped pre-approval for the isolated
`start_task` and `complete_task` tools, its distinct named identity verified the
Antigravity receipt and the exact synthetic test tree, ran the unchanged six
tests successfully, acknowledged the Antigravity handoff in a fresh claim and
completed the same task. Independent API and PostgreSQL readback confirmed the
completed claim, the exact acknowledgement and the task done at version 32 with
no active claim, alongside the six structured releasing receipts. The
acknowledgement joins to Antigravity's released, structured receipt on the same
task and stays distinct from the five intra-six acknowledgements. This is the
supplemental sixth acknowledgement, and it is not a sixth database-confirmed
acknowledgement inside the chain. The existing Codex row in
[AGENT_COMPATIBILITY.md](AGENT_COMPATIBILITY.md#client-setup-and-evidence)
remains unchanged.

## Reproducing the fixture

The method is reproducible without any private material:

1. Start a disposable Linux x86-64 host and deploy the published ArkeBraid
   image from the release above, then build the local stdio adapter from the
   same release with the pinned Node and pnpm.
2. Create one synthetic project with one shared synthetic task. The task
   describes the fixture and its acceptance criteria. Put the fixture source
   file in the checked-out repository, not in the task record.
3. Create one short-lived named Worker credential per client with scoped Write
   and pull on that project, and record the credential identifier only in the
   private run record.
4. Install the nine canonical skill directories at each client's documented
   discovery root and register the local stdio adapter with the protected token.
5. For each client in turn, run a scoped read, a claim, the targeted edit, the
   targeted test, a commit, saved progress and a structured releasing handoff.
   Use the client's normal approval settings and record every prompt, denial and
   retry.
6. Reassign the released task to the next principal through the normal UI or API
   and require the next client to acknowledge the persisted handoff with a fresh
   generation.
7. Rerun the complete fixture suite unchanged after the last stage and confirm
   the result through independent API and database readback.
8. Reproduce the cold-location check separately with a control project that
   contains only the disabled local server shown above. Record the cold empty
   list, the pending and connected transitions you actually observe and the
   disabled record after five seconds. Treat `debug agents` as part of the
   observed trace, not as a fix.
9. Report versions, reported models, durations, usage categories, approvals,
   interventions and measured gaps exactly as observed, and mark anything not
   observed as unreported.

The fixture itself stays synthetic. Record no real content, no real host, no
tokens, no trial checkout identifiers and no raw internal identifiers in the
report.

## Open evaluations

- The remaining native and interoperability evaluations stay open. Six clients
  and one chain do not establish general support for any client, and no client
  is claimed beyond its recorded scope.
- The comparative benchmark evaluation stays open. A single bounded chain with
  different retries and times is not matched repeated evidence, so no
  comparative performance, cost or productivity conclusion is drawn.
- The OpenCode ordering observation is a local diagnostic. Upstream
  confirmation, a fix and any ArkeBraid response remain unverified.
