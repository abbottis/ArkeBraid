---
name: arkebraid-repo-check
description: >-
  Check an ArkeBraid repository checkout before continuing work, handing it
  off or preparing it for release. Use to verify revision, local changes,
  upstream divergence, branch disposition and available check evidence.
license: MIT
metadata:
  version: '1.0.0'
---

# ArkeBraid Repository Check

Identify the checkout, branch, exact commit and intended base. Inspect tracked
and untracked work, relevant linked worktrees and the configured upstream.
If comparing against GitHub is in scope, refresh remote evidence and say which
reference was compared. Check declared toolchain and repository guidance
against the requested next step.

For branch disposition, compare ancestry and then patch or tree equivalence
when a squash merge, rebase or cherry-pick makes ancestry inconclusive.
Record which references have unique work and which need inspection.
Preserve local changes and worktree branches. Use existing verification
evidence for the exact revision when it answers the question. If a check
is needed, select the narrowest documented check for the handoff.

Return the revision, actionable blockers, branch evidence and next step.
Distinguish a local result from a remote check. Repository checks use
read-only inspection and scoped verification. Merging, resetting or
deleting a branch and changing repository visibility are separate actions.
