# Contributing to ArkeBraid

Bug reports, documentation improvements and focused pull requests are welcome. Use [Issues](https://github.com/abbottis/ArkeBraid/issues) for reproducible problems or concrete proposals and [Discussions](https://github.com/abbottis/ArkeBraid/discussions) for questions and ideas. Discuss larger changes before implementing them so the scope and compatibility requirements are clear.

## Develop locally

1. Fork the repository and create a branch from `main`.
2. Read [AGENTS.md](AGENTS.md) and the affected API or runtime contract.
3. Use Node.js **26.13.1** and pnpm **10.34.9**, as pinned in the repository.

```sh
pnpm install --frozen-lockfile
pnpm check
```

For a small change, start with the narrowest relevant check. For example, `pnpm exec vitest run <test-file>` runs a focused unit test, and `pnpm test:runtime` runs the Docker-based upgrade rehearsal. Use [the local setup](README.md#run-locally) for browser verification. Use synthetic projects and redact identifiers and credentials from logs and screenshots.

## Open a pull request

Describe the change and its intended behavior, link the relevant issue and report the checks you ran. Include screenshots for visible changes when they help explain the outcome. Keep migrations, public interfaces, translations and tests aligned with behavior changes. A maintainer can approve workflow runs for fork contributions before reviewing the results.

## Help maintain ArkeBraid

You can start by reproducing an issue, reviewing an open pull request or improving a guide. If you want to help regularly, start a [discussion](https://github.com/abbottis/ArkeBraid/discussions) about the area you would like to own. Maintainers triage issues, review changes and coordinate releases. Repository access is assigned separately by the owner.

Report vulnerabilities through the private channel in [SECURITY.md](SECURITY.md).
