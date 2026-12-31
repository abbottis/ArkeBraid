# Releases

ArkeBraid uses [Semantic Versioning](https://semver.org/) for the application,
published container images and release tags. The packages in this repository
share one version. A Git tag looks like `v0.1.0` and its matching container
tag uses the same spelling. The workflow publishes a Linux x86-64 image. Build
locally with Compose for other architectures.

## Install a published version

Use a version listed on the [GitHub Releases page](https://github.com/abbottis/ArkeBraid/releases).
The [latest entry](https://github.com/abbottis/ArkeBraid/releases/latest) is the
current verified stable release. Check out its Git tag so the Compose file,
configuration example and documentation match the container. Set
`ARKEBRAID_IMAGE` to the image tag from the release, or use the digest reference
from its release notes for an immutable pin. The following is the dated
`v1.0.0` example, and it keeps working as a pin after any later release becomes
latest:

```sh
git clone --branch v1.0.0 https://github.com/abbottis/ArkeBraid.git
cd ArkeBraid
ARKEBRAID_IMAGE=ghcr.io/abbottis/arkebraid@sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e docker compose --env-file .env.example pull
ARKEBRAID_IMAGE=ghcr.io/abbottis/arkebraid@sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e docker compose --env-file .env.example up --no-build --detach --wait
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
available for recovery. Rollback is a restore of that backup with the prior
image reference, never an in-place down-migration, so a later forward migration
is not reversed.

## Opt-in beta prereleases and the exact stable route

The modern release path serves exactly three authorised tags of this repository:
the opt-in prerelease `v1.0.0-beta.1` and the exact stable releases `v1.0.0` and
`v1.0.1`. A single `route` decision computed before anything is built classifies
the pushed
tag as `beta`, `stable` or `legacy`, and every modern job is gated on that
decision. The channel that the finalisation job consumes is that same decision,
so an unknown channel, or a channel that disagrees with the tag, fails closed
instead of publishing with the wrong release flags. Every other stable tag keeps
the legacy path described below.

A beta is published only from a prerelease tag of the exact shape `vMAJOR.MINOR.PATCH-beta.N`, where `N` is an integer
without a leading zero, for example `v1.0.0-beta.1`. The tag must equal the
shared version in the root and every workspace manifest and the Node.js version
lockstep must hold. `scripts/check-release-version.mjs` rejects a leading zero,
any other prerelease identifier, build metadata, an invalid OCI tag, a tag that
does not match the manifest and a manifest that is not in lockstep, so an
invalid beta tag fails before the image is built.

A beta additionally binds four independent things, all of which must agree
before anything is built:

- **The trusted push event.** The event must be a `push` of the tag
  `refs/tags/v1.0.0-beta.1` and must not be a deletion, the trusted run commit
  (`GITHUB_SHA`) must equal the checked-out revision, and the pushed `after`
  object must equal either the live peeled commit of that tag or the live raw
  annotated tag object. Both accepted values are the ones the live remote
  actually reports, so a stale object from an earlier push of the same tag, a
  foreign id or another revision fails closed.
- **The live tag.** The live remote tag's peeled value must equal that same
  checked-out commit, and the pushed object must be that tag. This is re-checked
  again immediately before the first push and immediately before the prerelease
  is created.
- **The protected CI.** Exactly one completed successful `ci.yml` `push` run on
  `main` for that exact commit must exist, and its `baseline` check run (by
  GitHub Actions) must belong to that run's check suite. The ancestry check and
  the loose baseline query remain for stable tags but are not sufficient for a
  beta, because neither binds the baseline conclusion to the run that actually
  built that commit on `main`.
- **The reviewed notes.** The reviewed release notes packet for that exact tag
  must exist in this checkout at `docs/releases/v1.0.0-beta.1.md`. The workflow
  fails closed before building or pushing anything when it is absent, so an
  unreviewed beta can never reach the registry. That file is added by the
  version pull request, not by the release workflow.

The workflow reads the workflow-run and check-run listings with the scoped token
and, because the repository is public, falls back to the same unauthenticated
GitHub read when the token lacks `actions: read`; any failure fails closed. The
workflow-run API is used rather than the check-suite endpoint, which reports a
null `event` and cannot establish the branch or event.

The beta image is built exactly like the qualification candidate: one explicit
platform (`--platform linux/amd64`), no registry-side provenance or SBOM
(`--provenance=false --sbom=false`) and `--load`, so the smoke test exercises
the very image that is pushed. Because the build is single-platform and loaded,
the published manifest is a **single-platform `linux/amd64` image manifest, not
a multi-platform index**. After the push the workflow resolves the published
version tag, requires exactly that single manifest, and reads the actual
platform and the `org.opencontainers.image.revision` and
`org.opencontainers.image.version` labels back from the published image
configuration. An OCI index is rejected, and so is a child-only inventory: an
index digest or a child manifest's SPDX document is not proof of the subject.

A beta tag publishes exactly one image under its distinct versioned tag
(`ghcr.io/<owner>/<repo>:vMAJOR.MINOR.PATCH-beta.N`) and creates a GitHub
release with `gh release create <tag> --verify-tag --generate-notes --prerelease
--latest=false`, reading the reviewed notes from
`docs/releases/<tag>.md` plus the runtime digest and run metadata. The release is
therefore marked as a pre-release and never as Latest, and the workflow pushes no
mutable stable alias such as `latest`, `vMAJOR.MINOR` or `vMAJOR`. Before the
build the workflow also re-checks the tag and refuses to continue when the
versioned beta tag already resolves in the registry, so a build that ran while
the same tag was published elsewhere cannot overwrite a published beta image;
any other registry answer fails closed rather than being treated as absent.

The exact stable tags `v1.0.0` and `v1.0.1` take the same four-job modern path as
the beta, with one channel difference. Both are built and attested identically,
and their finalisation creates the release with
`gh release create <tag> --verify-tag
--generate-notes --latest=true` and no `--prerelease`, so the exact stable tag
becomes the GitHub **Latest** release only in that verified final GitHub release
step: the image build and push do not update GitHub **Latest**, and only that
final release step does. Neither is ever a prerelease. Their
reviewed notes must exist at `docs/releases/<tag>.md` (for `v1.0.1` that is
`docs/releases/v1.0.1.md`), and the finalisation gate
requires the channel computed for the tag, the digest-bound SBOM, the packaged
SPDX document and the verified provenance bundle to agree before it creates the
release.

Every other stable tag keeps the legacy path byte-for-byte: the stable `docker
build` invocation, the stable `gh release create <tag> --verify-tag
--generate-notes` command and its notes, which carry the
repository-qualified immutable reference
(`Container image: \`ghcr.io/<owner>/<repo>:<tag>\` (immutable reference:
\`ghcr.io/<owner>/<repo>@sha256:…\`)`), and the existing Latest behaviour. No
legacy stable run enters a signing, verification or release job, and the
workflow-wide permissions are unchanged.

Publication authority is deliberately narrower than both validators. The
validator accepts any well-formed `X.Y.Z` and any well-formed `X.Y.Z-beta.N` so a
future stable release or beta can be prepared, but the workflow routes the modern
path only for the exact authorised tags `v1.0.0`, `v1.0.1` and
`v1.0.0-beta.1` of this repository. Every other stable tag follows the legacy path
and any other prerelease tag fails closed before the image is built, until a
reviewed policy changes those lists.

The beta path runs as four jobs. The `publish` job keeps the existing stable
commands, permissions and Latest behaviour and adds the beta authority,
image refusal, manifest check, digest readback and hand-off. The `sign` job
holds the existing GHCR keyless signing and the GitHub SLSA provenance and SPDX
attestation authority (`id-token: write`, `attestations: write`,
`packages: write`) but builds nothing: it signs the exact digest the publish job
handed off. The read-only `verify` job holds no OIDC and no write permission and
re-checks the published boundary (tag, digest and single-platform manifest
again), verifies the keyless signature against the exact tag-workflow identity,
issuer, source ref, source commit and trigger, and then validates **both
hydrated signed DSSE bodies independently**: the SLSA provenance and the
image-derived SPDX SBOM. Each body is required to carry the exact in-toto
statement type, the exact named subject `ghcr.io/<owner>/<repo>` and the actual
published image digest, and the provenance body is additionally required to name
the release workflow path, the release tag ref, this repository, a `push` event,
the hosted runner, the matching builder identity and a resolved dependency on
the published commit. The SPDX body is validated as a real inventory of this
repository's own application: an `SPDX-2.3` document whose single `DESCRIBES`
subject is a `CONTAINER` root package with the published digest, and which
contains container, npm and deb package purls including a workspace
`@arkebraid/*` package. The job then runs negative controls that must reject a
wrong identity and a wrong subject. The `release` job holds `contents: write`
only and runs only after the verification job reported success, so signing,
verification and finalisation authority are separated and a partial failure
cannot create a release, mark the stable release Latest or move a published tag
or alias. The finalisation job additionally branches on the channel computed by
the `publish` job: the beta channel adds `--prerelease --latest=false`, the
stable channel adds `--latest=true`, and any other channel fails closed before
`gh release create` runs. Both attestations
are stored in the GitHub attestation store, so verification scopes the lookup to
the repository rather than asking the registry for a bundle.

`gh attestation verify --predicate-type` compares the DSSE `predicateType` claim
exactly. The pinned attest action emits the versioned URI
`https://spdx.dev/Document/v2.3` for an SPDX-2.3 document, so the workflow passes
that exact value; the unversioned `https://spdx.dev/Document` finds no
attestation and fails closed.

The release workflow reuses the genuinely generic pure guards from
`scripts/qualification-guards.mjs` (digest and SHA shape, single-manifest and
platform checks, the protected-main run and check checks) by import rather than
by copying them, and does not modify that workflow or its script. The
qualification-specific guards (image namespace, candidate package name) are not
reused, and nothing here broadens the qualification workflow to releases.

Record the exact digest of the published beta image in its release notes, as for
a stable release, and pin consumers to that digest. A digest from the private
candidate qualification workflow is not the digest of the eventual published
beta image: the qualification image lives in a separate private namespace and is
built, signed and attested under different conditions. Never treat a
qualification digest, signature or attestation as evidence about the published
beta image, and never copy one into a beta release. Only the digest recorded by
the release workflow for the beta tag is authoritative for that release.

This path is exercised. The tag `v1.0.0-beta.1` was pushed at the verified source
commit `d9d9307db4438653e7602d64d4c627c9ec6caf42`, and
[release workflow run 52564371309](https://github.com/abbottis/ArkeBraid/actions/runs/52564371309)
published it as the opt-in `linux/amd64` prerelease. It published exactly one
image digest, signed with a keyless Sigstore identity bound to that workflow,
repository, tag and commit, and attached SLSA build provenance and an
image-derived SPDX attestation for that same digest; a separate read-only job
with no signing authority verified the keyless signature and both attestation
bodies before the prerelease was created. The digest of record for the beta is
the one that workflow recorded in the
[release notes](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0-beta.1);
this document records only the stable digest below, never the beta's. The beta is
not marked latest and moves no stable tag or alias, so it left the GitHub
**Latest** release at `v0.3.0` until the verified stable `v1.0.0` finalisation
recorded below moved it. The path's routing, authority separation, subject
binding, manifest rejection and notes gating remain covered by the offline
assertions in `scripts/check-release-version.test.mjs`.

The exact stable tag `v1.0.0` ran on that same four-job modern path with one
channel difference: its finalisation created the release with `--latest=true`
and no `--prerelease`, so `v1.0.0` became the GitHub **Latest** release only
through that verified finalisation step, and the beta prerelease above never did.
Its reviewed notes exist at `docs/releases/v1.0.0.md`, and its finalisation gate
required the channel computed for the tag, the digest-bound SBOM, the packaged
SPDX document and the verified provenance bundle to agree before it created the
release.

The stable publication is recorded: its trusted `push` event reported an `after`
object equal to one of the two exact values the modern binding accepts — the live
peeled commit of `v1.0.0` or the live raw annotated tag object, whichever the
remote actually reported. The annotated tag object
`1ff6933b081c9a52f97ff5eced28f716a1bb971c` peels to the verified protected
`main` commit `e2c687e064ce7ff533ca1dc134b6814a4200c1a9`, and
[release workflow run 52607837775](https://github.com/abbottis/ArkeBraid/actions/runs/52607837775)
published it on 2026-12-29 as the
[GitHub release](https://github.com/abbottis/ArkeBraid/releases/tag/v1.0.0). It
published exactly one immutable `linux/amd64` image digest,
`ghcr.io/abbottis/arkebraid@sha256:b554578e62311189c9a0ee7e7229519e8489dc84aede73b9ba84d9cb821b0b6e`,
signed with a keyless Sigstore identity bound to that workflow, repository, tag
and commit, with signed SLSA build provenance and a signed image-derived SPDX
attestation for that same subject, each verified separately in a read-only job
before the release was created. The beta prerelease, the earlier stable `v0.3.0`
identity and the observed registry aliases are unchanged, the stable digest is
never copied from the beta, and a qualification digest is never the digest of
the published image.

## Image digests and provenance

A release records the immutable image digest. Pinning `ARKEBRAID_IMAGE` to that
digest selects exactly the published bytes regardless of later tag movement. A
digest is a content reference, not a supply-chain attestation: it proves which
bytes were published, not how, by whom or from which source commit they were
built.

The release workflow builds the image from the tagged commit with SHA-pinned
actions and records the source, revision and version labels. Both modern routes
— the exact stable release and the opt-in beta — publish an SBOM, an image
signature and a build provenance attestation, and each verifies both attestations
in a read-only job before the release is created (see
[Opt-in beta prereleases and the exact stable route](#opt-in-beta-prereleases-and-the-exact-stable-route)).
A legacy stable tag outside the exact authorised list keeps the older behaviour
without those attestations. The base image is
referenced by a version tag, and the packaged notices are a dependency licence
record rather than a security attestation. Treat the published image, its digest
and any provenance attestation as separate facts, and do not describe a verified
digest as verified provenance.
See the [threat model](THREAT_MODEL.md#supply-chain-a-digest-is-not-provenance).

## Candidate qualification (not a release)

`.github/workflows/qualify-oci.yml` is a separate, manually dispatched workflow
that exists to gather signing and provenance evidence for one candidate. It is
not part of publishing a version: it publishes nothing under a version tag,
creates no release and changes no repository setting. The production release
path above is unchanged. The `v0.3.0` image that was published before this
workflow existed carries no verified keyless signature under the checked
location and policy: the qualification workflow has not produced a signed and
verified candidate, and no signature attesting
`sha256:c64608b54dec5bbe49f56794129c869a18d3ef81ba20d3f41a4b25787331a475`
under the `qualify-oci.yml` identity was ever produced. Its evidence must not be
reused as signed candidate proof.

The workflow is closed by construction. `workflow_dispatch` is accepted only on
`refs/heads/main` of `abbottis/ArkeBraid`, and the required `expected_sha` input
must equal the trusted run commit exactly; it is only compared, never checked
out, passed to a command or used as a path. The commit must already carry a
successful `baseline` check for that exact SHA. The protected main run is read
from the documented workflow-run API
(`GET /repos/abbottis/ArkeBraid/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=…`),
which is required to return exactly one completed `success` run for that path,
event, branch and commit, and the `baseline` check run must belong to that run's
check suite. The check-suite endpoint is not used for this: it reports a null
`event`, so it cannot establish the event or branch by itself. A single
concurrency group serialises the destination, so at most one qualification run
can be in flight at a time.

The workflow has four deliberately separate modes. `preflight` is the read-only
default: it proves the destination invariant and the anonymous boundary and
exits without building, pushing, signing or requesting an identity token.
`replacement-preflight` is the read-only admission of one named failed attempt,
described below; it runs the real admission with the same read-only permissions
and cannot enter a writing job, so the live failed artifact and the admission can
be proven while the package role is still Read. `qualify` is the separately
authorised mode that builds, publishes, signs and verifies exactly one candidate.
`replacement` is the same writing path gated by the replacement admission. Both
writing modes require the read-only jobs to have succeeded and repeat the
destination proof themselves, so a read-only mode is never the authority for a
write.

A replacement is a single guarded recovery of one named failed attempt, not a
new kind of run and not a retry. The read-only admission proves, through the
trusted API, the prior run's identity, its canonical workflow path, its
`workflow_dispatch` event, its protected `main` branch, its exact terminal
attempt and its approved prior commit, which must be an ancestor of the new run
commit. It also reads that attempt's jobs and requires the build, smoke and
publish job to have succeeded, the signing job to have failed at exactly one
pre-sign SBOM step, both attestation steps and the read-only verifier to have
been skipped, and the prior version to still be present at its approved digest.
It then requires that no other run of this workflow is active — read from this
workflow's own runs endpoint, not a truncated all-workflows page — and that the
destination still carries exactly the approved prior version and no tag for the
current run. The approved prior artifact is never overwritten or deleted. The
writing `replacement` mode depends on that admission and re-proves the
destination before the build and again immediately before the push, but it does
not re-run the admission, because the new upload has already changed the
inventory by then.

The destination is **pre-existing and pre-verified**, never created by this
workflow. It is the private package
`ghcr.io/abbottis/arkebraid-qualification-private` under the repository owner,
created by the owner outside this repository from an inert marker artifact that
carries no source-linking label, so the package does not inherit the visibility
of the public repository and is not linked back to it. The repository is granted
package access explicitly, and there is no creation path here: a destination
that does not resolve with HTTP `200` stops the run instead of being made.

The destination is bound by two exact values supplied as guarded string
dispatch inputs — the numeric package id and the sha256 digest of the inert seed
version. The guard reads them from the trusted dispatch event payload only after
binding that payload to the canonical repository, `refs/heads/main`, the
`workflow_dispatch` event and the run commit through `expected_sha`; they are
never mapped into step environment (Actions prints step env values before a step
runs), never committed to this repository and never printed. Both writing modes
and the read-only replacement admission fail closed when either value is blank
or drifts, and a writing check additionally fails closed when the dispatch mode
does not authorise it. `preflight` is discovery only: it reports which
predicates hold and no private value, without asserting the pair, so a read-only
sighting of the destination never becomes the authority for a write.

Before anything is built or written, both sides of the identity are proven: the
known public `abbottis/arkebraid` package must resolve as a public container
package at the canonical owner (an authenticated control that shows the
repository token can reach the package API), the destination must resolve as a
private container package with the canonical owner, name and a stable numeric
id, the inert seed tag must resolve to exactly one version digest, and anonymous
access must be denied for that exact seed digest while the known public image
remains anonymously redeemable at its own immutable digest — so the denial is a
property of the private destination rather than of a broken transport. Any other
answer, including a token-service timeout, a `5xx`, a malformed successful token
or a `404`, fails closed instead of counting as a denial.

One destination means one publication. Immediately before the build and again
immediately before the push, the guard reads the destination's authenticated
version listing and fails closed if any existing version already carries a
qualification tag: the seed survives a successful write, so without this check a
second run could reuse the approved destination.

The inventory is deliberately phased, and the destination invariant is kept
separate from it. The invariant — the public transport control, the private
destination identity with its stable numeric id, the single seed version and the
anonymous boundary — is proven before the build, immediately before the push,
before signing and again by the read-only verification, because it holds before
and after the upload alike. The publication inventory is proven only where the
inventory is still in the state it describes: before the build and immediately
before the push, exactly the approved prior version may exist, and for `qualify`
no qualification tag at all; after the push and again before signing, exactly
this run's `qualify-<run>-<attempt>` version must exist at the announced
immutable digest. A renamed tag, a second qualification publication — including
two qualification tags on the same manifest — or a digest mismatch stops the run.

The post-sign read-only verification repeats that product-tag check but
tolerates the sidecar records a successful signature adds. Pinned Cosign `3.1.7`
defaults to the new bundle format and writes OCI 1.1 referrers, so a signature
can appear as an untagged version or, where the registry has no referrers API,
as a fallback index tagged `sha256-<digest>`; those are accepted only in that
final phase, only as records outside the qualification tag namespace, and only
alongside the exact product tags at their exact digests. Every earlier phase
stays strict, so a sidecar can never stand in for a missing product version.

The candidate is built once from the checked-out commit with
`docker buildx build --platform linux/amd64 --provenance=false --sbom=false` and
passes the same `scripts/smoke-compose.mjs` smoke test as a release. It is then
pushed to that private destination under a unique non-versioned
`qualify-<run>-<attempt>` tag, without the source label that would link the
package to the public repository and let it inherit repository visibility; the
exact commit is still bound by the revision label and the signed provenance.
After publication only the immutable manifest digest is used. The artifact is a
**single-platform `linux/amd64` image manifest, not a multi-platform index**, so
there is no index-to-child relation to assert and the digest is bound to exactly
one platform; the workflow refuses to continue if the registry reports an index.

After publication the same destination endpoint must resolve the package as
`visibility: private`. The registry's own manifest bytes are hashed and must
equal the candidate digest, the manifest must be a single-platform `linux/amd64`
manifest with the expected revision label, and anonymous access is checked on
both sides: the known public image must be anonymously redeemable at its exact
digest (so the transport is proven), while the qualification image must be
denied with `401` or `403`. Any other answer, including a token service
timeout, a `5xx`, a malformed successful token or a `404`, fails closed instead
of counting as a denial. The anonymous manifest request accepts the OCI index,
Docker manifest-list and image-manifest media types, because the known public
`v0.3.0` reference is an OCI index while the candidate is a single image
manifest; a narrower `Accept` header would answer `404` for the index and make
the transport proof meaningless. Any ambiguity, including an ambiguous `404` or
`500`, stops the run before signing. The registry credential is materialised
only inside the publish step, after those guards.

Signing and attestation happen in a second job that holds the OIDC and
attestation authority but does not build or verify. Syft `1.58.0` and Cosign
`3.1.7` are downloaded from their releases and verified against the SHA256
values pinned in the workflow. The image-derived SPDX document is generated from
the published digest. Syft `1.58.0` emits no `documentDescribes` field, so the
described subject is the single `DESCRIBES` relationship rather than that field:
the guard requires exactly one such relationship, a `CONTAINER` root package
whose `SHA256` checksum equals the candidate digest, a container purl, and
non-empty application and operating-system package sets, so the document is a
real image inventory and not an empty shell. The same digest is then signed
keyless and attested twice, storing the SLSA build provenance and the SPDX
document as GitHub attestations rather than OCI referrers. No image tar or
artifact is uploaded between jobs, because the repository is public and Actions
artifacts are readable by repository readers: the private image bytes stay on
the runner and in the private package.

Verification runs in a third, separate job that holds only read permissions — no
`id-token: write`, no `attestations: write` and no `packages: write` — so no
verification step can mint an identity or write anything. It re-checks the
published boundary, verifies the signature against the exact certificate
identity, OIDC issuer, workflow repository, ref, commit and trigger, and
verifies the provenance and SPDX attestations separately with `gh attestation
verify` using `oci://` image references, the exact signer workflow, source ref,
source digest, OIDC issuer and the self-hosted-runner denial. Cosign prints a
JSON **array** of signature payloads, and for an OCI bundle it rewrites each
payload into `critical.image["docker-manifest-digest"]` plus a named
`critical.identity["docker-reference"]`; because that rewrite is a static
attestation which need not re-emit `Optional.Subject` or `Optional.Issuer`, the
guard reads the array structurally and requires the candidate digest and image
reference, while the certificate itself is authenticated by the exact CLI flags
rather than by duplicated optional fields.

It then runs negative controls against that same real evidence: the same signed
image must be rejected under a different expected workflow identity, and the
same real bundle must be accepted for the real digest and then rejected for a
wrong digest claim by `cosign verify-blob-attestation --check-claims
--type slsaprovenance1`. The bundle is taken only from the already-authenticated
positive provenance verify result, which carries the hydrated bundle object; the
raw attestation listing is never used, because it answers with a temporary
signed bundle pointer instead of a bundle object and that pointer must not be
fetched, logged or stored. The accepted case runs first, so a later rejection is
attributable to the digest claim alone and never to a missing predicate, an
invalid argument or a bundle format. A negative control that fails for a
transport, timeout or resolution reason is treated as a failure of the control
itself, not as a pass.

What only a hosted run can determine: the real package visibility and anonymous
denial, the registry's exact manifest media type, the Fulcio certificate claims,
and the GitHub attestation store contents. Local checks cover the workflow and
script syntax plus the guard logic against synthetic bypass attempts; they do not
produce signing evidence.
