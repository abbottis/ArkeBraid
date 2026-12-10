# Releases

ArkeBraid uses [Semantic Versioning](https://semver.org/) for the application,
published container images and release tags. The packages in this repository
share one version. A Git tag looks like `v0.1.0` and its matching container
tag uses the same spelling. The workflow publishes a Linux x86-64 image. Build
locally with Compose for other architectures.

## Install a published version

Use a version listed on the [GitHub Releases page](https://github.com/abbottis/ArkeBraid/releases).
Check out its Git tag so the Compose file, configuration example and documentation
match the container. Set `ARKEBRAID_IMAGE` to the image tag from the release, or
use the digest reference from its release notes for an immutable pin. For
example, after `v0.1.0` is published:

```sh
git clone --branch v0.1.0 https://github.com/abbottis/ArkeBraid.git
cd ArkeBraid
ARKEBRAID_IMAGE=ghcr.io/abbottis/arkebraid:v0.1.0 docker compose --env-file .env.example pull
ARKEBRAID_IMAGE=ghcr.io/abbottis/arkebraid:v0.1.0 docker compose --env-file .env.example up --no-build --detach --wait
```

To finish a new local installation, run the workspace seed and owner setup
commands from [Run locally](../README.md#run-locally). Keep the same environment
file for the two `docker compose exec` commands.

The example environment is for local evaluation. For a live workspace, use
the configuration, backup and migration steps in the
[operations runbook](operations-runbook.md).

## Publish a version

1. Update the version in the root and workspace package manifests together.
   Merge the change and wait for CI to pass for that commit on `main`.
2. Push a new `vMAJOR.MINOR.PATCH` tag at that commit. The release workflow
   verifies the tag, builds and smoke-tests the runtime image, pushes the
   image to GHCR and creates release notes with its digest.
3. On the first publication, verify the GHCR package is public in its package
   settings and confirm that it pulls without signing in. GitHub initially
   makes new container packages private. Check the release notes and the
   image reference before announcing the release.

Before upgrading a live workspace, back up PostgreSQL and read the release
notes. Keep the prior image reference and the matching database backup
available for recovery.
