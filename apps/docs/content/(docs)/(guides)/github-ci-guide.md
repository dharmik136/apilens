---
title: GitHub CI/CD guide for contributors
description: What GitHub Actions checks on a pull request, how to run the same checks locally, and how releases and dependency updates work.
---

All automation runs on GitHub Actions, from the workflows in `.github/workflows/`.

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | Pull requests to `main`, `v2` and `main-sandbox`; the merge queue; pushes to `v2` and `main-sandbox` | Every check described on this page |
| `acceptance.yml` | Nightly schedule, manual | Replays a 60-hour disk-full outage through the incident detectors |
| `sdk-python-bench.yml` | Nightly schedule, manual, pull requests that change the workflow or the benchmarks | Measures the overhead of the Python SDK |
| `images.yml` | Pushes to `v2`, `v*` tags, releases, manual | Builds, signs and publishes the container images |
| `release.yml` | Pushes to `main` | Keeps the release pull requests and publishes platform releases |
| `workflow.yml` | `sdk-python-v*` tags, manual | Publishes the Python SDK to PyPI |
| `publish-java-sdk.yml` | `sdk-java-v*` tags, manual | Publishes the Java SDK to Maven Central |

GitHub runs schedules only for workflows that are on the repository's default branch.

## How `ci.yml` picks jobs

On a pull request, the `Detect changes` job compares the changed files with a list of paths per job, and only the affected jobs run. A change to `ci.yml` runs all of them. The merge queue and pushes to a branch always run everything.

`ci-passed` waits for every job and fails if a blocking job failed or was cancelled. Skipped jobs are fine. It is the only check that has to be required.

A new commit on a pull request cancels the checks still running for the previous one.

## The jobs

| Job | Runs when you change | What it checks |
|---|---|---|
| Go (build, test, lint, vuln) | Go code, `authz/`, `proto/`, `api/`, `test/`, `tools/` | `go build`, `go vet`, unit tests with the race detector, golangci-lint, govulncheck |
| Go integration tests | Same as Go | Tests tagged `integration`, against Postgres, ClickHouse, Valkey, SpiceDB and Mailpit in containers |
| SpiceDB schema | `authz/` | `zed validate` on the schema and its assertions |
| Protobuf | Same as Go | `buf` lint, format and, on pull requests, breaking changes against the base branch |
| Generated code is up to date | Same as Go | `task gen` leaves no difference |
| Web UI | `apps/ui/` | Typecheck, unit tests and build |
| Web UI browser tests | `apps/ui/` | Playwright specs in `apps/ui/e2e-fake`, against a fake identity server. Non-blocking for now: read a red shard, but it does not hold up a merge |
| Docs site | `apps/docs/`, `api/openapi/` | Typecheck and build, including the light and dark screenshot check |
| Python SDK | `packages/sdk-python/` | Tests on Python 3.10 to 3.14 |
| TypeScript SDK, Browser SDK | `packages/sdk-typescript/`, `packages/sdk-browser/` | Typecheck, tests and build |
| Java SDK | `packages/sdk-java/` | `mvn verify` |
| Release action | `packages/action-release/` | Its tests against a fake ingest |
| No built-in ingest address | Always | No file names a hosted ingest, and no doc, SDK README or the release action names a hosted dashboard or API |
| Printed SDK install commands | `apps/ui/`, `packages/sdk-typescript/`, `packages/sdk-java/` | Runs the Node.js and Java install commands the dashboard prints, in clean containers |
| Helm chart | `deploy/helm/` | `helm lint`, `helm template` and `ct lint` |
| One-step installer | `deploy/compose/`, `deploy/docker/`, `deploy/install.sh` | shellcheck, then a real install and a re-run |
| End-to-end | Go code, `apps/ui/`, `deploy/compose/`, `test/e2e/` | Starts the self-host stack, then runs the Go suite in `test/e2e` and the Playwright specs in `apps/ui/e2e` |
| Security | Always | osv-scanner on every lockfile; zizmor and actionlint when `.github/` changes |

## Run the checks locally

You need the tools from `mise.toml`, [Task](https://taskfile.dev) and Docker. `CONTRIBUTING.md` in the repository covers the setup.

```bash
task lint               # Go, protobuf, UI typecheck, SpiceDB schema
task test               # Go unit tests
task test:integration   # Go integration tests (Docker)
task gen                # regenerate protobuf, sqlc and OpenAPI output
```

Web UI and docs:

```bash
pnpm install
pnpm --filter ui typecheck
pnpm --filter ui test
pnpm --filter ui build
pnpm --filter docs typecheck
pnpm --filter docs build
```

Browser tests:

```bash
pnpm --filter ui exec playwright install chromium

# Against fakes; starts everything it needs
pnpm --filter ui test:e2e:fake

# Against the self-host stack
task e2e:up
APILENS_E2E_UI_URL=http://localhost:3000 pnpm --filter ui test:e2e --workers=1
task e2e:down
```

SDKs:

```bash
(cd packages/sdk-python && uv run --frozen --all-extras --with pytest pytest -q)
pnpm --filter apilens-js-sdk test
pnpm --filter apilens-browser-sdk test
(cd packages/sdk-java && mvn verify)
```

`lefthook install` adds optional Git hooks that run the fast Go and Python checks before each commit and check the commit title.

## When a check fails

1. Open the failed job from the pull request and read the log of the failed step.
2. Run the matching command from the section above.
3. Push the fix. The checks start again on their own.

| Failure | What to do |
|---|---|
| Generated code is up to date | Run `task gen` and commit the result |
| A browser test | Download the `playwright-traces` or `playwright-fake-traces-*` artifact from the run page and open it with `pnpm --filter ui exec playwright show-trace <trace.zip>` |
| End-to-end | The `Dump logs on failure` step has the logs of every container |
| osv-scanner | Update the dependency it names. A new advisory can fail a pull request that did not touch the dependency |
| Docs build, "Screenshots need a light and a dark picture" | Add the missing `-dark.png` and show the picture with `ThemeImage` |

## Dependency updates

[Renovate](https://docs.renovatebot.com) opens the update pull requests, configured in `renovate.json5`. It runs on Monday mornings, waits until a release is three days old, and groups minor and patch updates by ecosystem. Major updates get their own pull request. Dependencies of the docs site are not covered.

## Changing a workflow

- Pin every action to a full commit SHA, with the version in a comment. Renovate keeps the pins fresh.
- Start from `permissions: {}` and give each job only what it needs.
- Check out with `persist-credentials: false`.
- Add a new `ci.yml` job to the `needs` list of `ci-passed`, otherwise its failure does not block a merge.

The security job runs [zizmor](https://docs.zizmor.sh) and [actionlint](https://github.com/rhysd/actionlint) on every workflow change.

## Releases

release-please reads the [Conventional Commit](https://www.conventionalcommits.org) titles on `main` and keeps one release pull request per component: the platform, the Helm chart and each SDK. Merging the pull request creates the tag. For the platform, `release.yml` then publishes the binaries and the container images.
