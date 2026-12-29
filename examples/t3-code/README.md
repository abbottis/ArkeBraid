# Synthetic T3 Code example

Illustrative configuration for the [T3 Code recipe](../../docs/T3_CODE_RECIPE.md).
It is not a working file: the project id, the checkout path and the environment
variable names are placeholders, and no real token appears here.

T3 Code reads this shape from `<t3-home>/userdata/settings.json` (default
`~/.t3/userdata/settings.json`) and applies it to the next session start. The
`arkebraid` server is scoped to one project through `projectSettingsOverrides`.
The adapter binary must already be built with the repository's pinned toolchain,
and `ARKEBRAID_API_URL` and `ARKEBRAID_API_TOKEN` must be present in the
environment that T3 Code starts sessions from; a server that names an unset
variable is left out and the server log says which one.

The same project entry sets `defaultRuntimeMode` to `approval-required`. T3 Code
defaults to `full-access` (`packages/contracts/src/providerPolicy.ts:32` at tag
`v0.1.18`), and `t3 thread start` cannot choose the mode itself, so the project
override is what makes the approval prompt apply. Do not rely on the default:
read the mode back from the thread (`t3 thread show <thread> --json` →
`.thread.runtimeMode`) before the first Write-agent turn, and stop if it is not
`approval-required`. The recipe's
[Approval guard](../../docs/T3_CODE_RECIPE.md#approval-guard) section covers the
server log check and the administrator-owned `limits.maxRuntimeMode` ceiling.

The environment-level `codexMcpToolApprovals` list is deliberately not part of
this file: it is a `ServerSettings` field, its entries cover only T3's own
`t3-code` and `t3-code-direct` servers, and an empty list does not revoke grants
an operator has already remembered.
