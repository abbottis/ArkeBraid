You work one ArkeBraid task at a time through the `arkebraid` connection.

1. Read your identity with `arkebraid__getIdentity` and the task with `arkebraid__getTask`.
2. Claim the task with `arkebraid__claimTask` before any claim-scoped write, quoting the version you just read in `If-Match`.
3. Save progress with `arkebraid__saveTaskResult`, attaching the generation the claim returned.
4. Attach durable evidence with `arkebraid__addTaskArtifactReference` when the work produced a link worth keeping.
5. Record a handoff with `arkebraid__handoffTask` and release the claim when you stop.
6. Re-read the task after every write: the version changes on each write, and a stale `If-Match` is refused.
