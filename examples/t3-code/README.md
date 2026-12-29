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
