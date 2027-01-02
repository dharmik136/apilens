# Deploying APILens

| Path | What it is |
|---|---|
| `install.sh` | One-step installer: writes `compose/.env` with new secrets and starts the Compose stack |
| `backup.sh`, `restore.sh` | Save a running Compose install into one folder, and put it back (`backup-common.sh` is their shared part) |
| `docker/Dockerfile` | One image for every role: a static Go binary on distroless, running as non-root |
| `compose/compose.yaml` | Self-hosted all-in-one: Postgres, ClickHouse, Valkey, SpiceDB, migrate, apilens (`-target=all`) and web (the dashboard, `apps/ui`) |
| `compose/compose.dev.yaml` | Datastores only, for local development (ports bound to 127.0.0.1) |
| `compose/compose.ci.yaml` + `compose/ci.env` | Override with throwaway secrets for CI end-to-end tests |
| `helm/apilens/` | Kubernetes chart: one Deployment per role, migrations as a hook Job |
| `test/` | Checks CI runs on the installer, the Compose file, backup and restore, and the chart |

## Self-host quickstart (Docker Compose)

One command does all of the below: it downloads apiLens (or uses this checkout), writes `.env` with new secrets, pulls or builds the images and waits until the stack is healthy. Re-run it to upgrade; it keeps `.env`.

```bash
curl -fsSL https://raw.githubusercontent.com/dharmik136/apilens/main-sandbox/deploy/install.sh | sh
# or, from a checkout:
./deploy/install.sh --email you@example.com   # also creates you as owner and prints a sign-in link
```

`./deploy/install.sh --help` lists the options (`--dir`, `--ref`, `--repo`, `--email`, `--org`, `--build`). By hand:

```bash
cd deploy/compose
cp .env.example .env
# Fill in every secret (or edit .env by hand; see the comments in it):
for k in POSTGRES_PASSWORD CLICKHOUSE_PASSWORD VALKEY_PASSWORD SESSION_SECRET SPICEDB_PRESHARED_KEY; do
  sed -i.bak "s|^$k=.*|$k=$(openssl rand -hex 32)|" .env
done
sed -i.bak "s|^APILENS_IDENTITY__KEY_ENCRYPTION_KEY=.*|APILENS_IDENTITY__KEY_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env && rm .env.bak
docker compose up -d --wait --build   # from source; see "Images and versions" to pull instead
```

Then open http://localhost:3000 and sign up. With the default `log` email provider nothing is sent: the sign-in code is in `docker compose logs apilens` (see [Email](#email) to deliver mail). Onboarding then creates your organization and project.

For a scripted setup, `docker compose run --rm --entrypoint /apilens apilens seed` creates a dev org, project and app and prints one JSON line with an `api_key` (scope `ingest`) and a `read_key` (scope `read`). Point an SDK at `http://<host>:8080/v1`, or an OpenTelemetry exporter at `http://<host>:8080/otlp`, with the `api_key`. Seed also makes `dev@example.com` owner of the org and prints a one-time `magic_link` to sign in as it (see [First sign-in](#first-sign-in)).

### First sign-in

A fresh install has no users and, with the default `log` email provider, sends no mail. Either sign up in the UI and copy the code from `docker compose logs apilens`, or bootstrap the first admin from the CLI, which needs no email at all. Every command prints one JSON line; `seed` and `user create|promote` are safe to re-run.

```bash
alias apilens='docker compose run --rm --entrypoint /apilens apilens'

# Dev: seed the org "dev" with owner dev@example.com, then open the printed magic_link.
apilens seed                      # -user-email=you@example.com to pick the address, -user-email= for none

# Self-host: make yourself owner of an existing organization and sign in.
apilens user create -email=you@example.com -org=acme -role=owner
apilens user magic-link -email=you@example.com

# Change the role of an existing user (default owner; owner, admin, member or viewer).
apilens user promote -email=teammate@example.com -org=acme -role=admin
```

| Command | Does |
|---|---|
| `apilens seed` | creates or reuses the dev org/project/app, issues new keys, makes `dev@example.com` (or `-user-email`) an owner and prints its `magic_link` |
| `apilens seed -with-team` | the same, plus demo members, a restricted project with direct grants, environment settings and API keys in every state (see `CONTRIBUTING.md`); re-running changes none of that data |
| `apilens user create -email -org [-role=member]` | creates the user if no account has the address (its email counts as verified) and adds it to the organization, or changes its role |
| `apilens user promote -email -org [-role=owner]` | the same for an existing user only; the last owner of an organization cannot be demoted |
| `apilens user magic-link -email` | prints a sign-in link for an existing user without sending email |

A magic link opens `APILENS_PUBLIC_URL/verify`, works once and expires after 15 minutes; printing a new one invalidates the previous one. Treat it like a password: it signs in as that user. The organization must already exist (create it in the UI or with `seed`). Membership changes are written to the outbox, so SpiceDB permissions follow, and audited as `member.added` / `member.role_changed` (`user.created` with method `operator`, and `login.requested` with method `cli` for links).

Compose refuses to start while a required secret is empty and names it. The `check-secrets` service refuses the `change-me-*` values that older copies of `.env.example` shipped; `docker compose logs check-secrets` names them.

### Published ports

The API is on 8080 and the dashboard on 3000. `APILENS_BIND_ADDR` is the host address both listen on:

- **New installs:** `.env.example` and the installer set `127.0.0.1`, so only this machine reaches them. Run your TLS proxy on it and forward to `127.0.0.1:3000` and `127.0.0.1:8080`. To try a remote install without a proxy, use a tunnel: `ssh -L 3000:localhost:3000 -L 8080:localhost:8080 <host>`.
- **`0.0.0.0`** opens both, without TLS, to every network the host is on. Docker publishes ports around host firewalls such as `ufw`. You need it (or a private address) when SDKs or a proxy on another machine, or a proxy in a container outside this Compose project, connect to these ports.
- **Existing installs:** an `.env` without the variable keeps listening on every interface, as before. Once your proxy runs on the same machine, add `APILENS_BIND_ADDR=127.0.0.1` and run `docker compose up -d`.

Postgres, ClickHouse, Valkey and SpiceDB are reachable only on the compose network.

### Services and URLs

`apilens` runs `-target=all`: every role in one process on port 8080, namely `edge` (ingest: `/v1`, `/otlp`), `query` and `api` (the dashboard API under `/api/v1`) and `identity` (`/api/v1/auth/*`). It also runs the background jobs over ClickHouse that only `all` runs today: alerts, exports, project purge and trace attribution. `web` is the dashboard; it calls `apilens` server-side over the compose network, so browsers only ever talk to port 3000 for the UI.

| Variable | Default | Used by | Meaning |
|---|---|---|---|
| `APILENS_PUBLIC_URL` | `http://localhost:3000` | `web`, `apilens` | Origin users open the dashboard at. `web` uses it for links, redirects and the session cookie (`Secure` when https); identity uses it for email links and as the default WebAuthn origin |
| `APILENS_PUBLIC_INGEST_URL` | `http://localhost:8080` | `web` | Public URL of port 8080 that SDKs send events to, used in the dashboard's setup snippets |
| `APILENS_CSP_EXTRA_HOSTS` | | `web` | Other hosts the dashboard's pages may load images and fonts from and send requests to. Everything else from other hosts is blocked by the browser ([details](../apps/ui/README.md#browser-security-headers)) |
| `APILENS_LINKS_TERMS`, `_PRIVACY`, `_HELP`, `_CONTACT` | | `web` | Your own pages, linked from the sign-in pages; an empty one is not shown. `APILENS_LINKS_DOCS` replaces the docs site. Built into the dashboard, so a change needs `docker compose up -d --build` |
| `APILENS_IDENTITY__ISSUER` | `http://localhost:8080` | `apilens`, `web` | Token issuer: the public URL of the API (port 8080). `web` sends the SSO sign-in links there and prints it in the instructions for AI agents (`APILENS_PUBLIC_API_URL`) |
| `APILENS_IDENTITY__WEBAUTHN__RP_ID` | `localhost` | `apilens` | Passkey relying party: the dashboard's registrable domain, no scheme or port |
| `SESSION_SECRET` | (required) | `web` | Encrypts the dashboard session cookie; at least 32 characters. Rotating it signs everyone out |
| `APILENS_IDENTITY__KEY_ENCRYPTION_KEY` | (required) | `apilens` | 32 random bytes, base64. Encrypts token signing keys and TOTP secrets at rest |

`web` reaches the API at `APILENS_API_URL=http://apilens:8080`, fixed in `compose.yaml`. Behind a TLS proxy on your own domains, set at least:

```bash
APILENS_PUBLIC_URL=https://apilens.example.com
APILENS_PUBLIC_INGEST_URL=https://api.apilens.example.com
APILENS_IDENTITY__ISSUER=https://api.apilens.example.com
APILENS_IDENTITY__WEBAUTHN__RP_ID=apilens.example.com
```

All identity, authorization and email settings (`APILENS_IDENTITY__*`, `APILENS_AUTHZ__*`, `APILENS_EMAIL__*`) are listed with comments in `compose/.env.example`.

### Email

APILens sends sign-in codes, invitations and security alerts by email. Configure it with `APILENS_EMAIL__*` in `.env` (maps to `email.*` in the config file):

| Variable | Default | Meaning |
|---|---|---|
| `APILENS_EMAIL__PROVIDER` | `log` | `smtp` delivers mail; `log` writes each rendered message to the apilens log and sends nothing |
| `APILENS_EMAIL__HOST` | | SMTP relay host. Required for `smtp` |
| `APILENS_EMAIL__PORT` | `587` | SMTP port |
| `APILENS_EMAIL__USERNAME` / `APILENS_EMAIL__PASSWORD` | | SMTP credentials. Leave both empty for an unauthenticated relay |
| `APILENS_EMAIL__FROM` | | Sender, e.g. `APILens <no-reply@example.com>`. Required for `smtp` |
| `APILENS_EMAIL__REPLY_TO` | | Optional Reply-To address |
| `APILENS_EMAIL__LOGO_URL` | | Hosted PNG of the lockup shown above every email; empty shows a text wordmark |
| `APILENS_EMAIL__LOGO_DARK_URL` | | Dark-mode variant of the lockup (needs `LOGO_URL`) |
| `APILENS_EMAIL__SUPPORT_EMAIL` | | Human support address; the welcome email's Reply-To and the footers' "Get help" link |
| `APILENS_EMAIL__ALERTS_FROM` | | Sender of alert and incident emails; empty uses `FROM` |
| `APILENS_EMAIL__TLS` | `starttls` | `starttls` (587), `tls` (implicit, 465) or `none` (local relays only) |
| `APILENS_EMAIL__TIMEOUT` | `10s` | Connect and send timeout |

With the default `log` provider, the `all`, `api` and `identity` roles log a warning at startup. Users cannot receive sign-in codes until you switch to `smtp`. Read the codes from `docker compose logs apilens` while testing.

Mail goes out from a background job (`email.send`) run by the `identity` role, never from the request itself. A failed send is retried 5 times with exponential backoff (30s up to 8m), and each failure is logged with its Message-ID but not the body. `apilens_email_sent_total{template,status}` counts attempts (`sent`, `failed`, `rejected`). With `tls: none`, SMTP credentials are only offered over challenge mechanisms (CRAM-MD5, SCRAM), never in clear text.

### Project access, lifecycle and retention

Limits and windows for project access, API keys, project deletion, the audit log and telemetry retention. The defaults are set in `compose.yaml` and listed in `compose/.env.example`; on Kubernetes set the same variables under `config` in the Helm values (`values.schema.json` checks their ranges).

| Variable | Config key | Default | Meaning |
|---|---|---|---|
| `APILENS_IDENTITY__SENSITIVE_ACTION_MAX_AGE` | `identity.sensitive_action_max_age` | `10m` | How old a sign-in may be for sensitive actions (delete or restore a project, rename its slug, change access, create or rotate an API key). Older sessions get `reauth_required` and sign in again |
| `APILENS_PROJECT__DELETION_GRACE` | `project.deletion_grace` | `168h` (7 days) | How long a deleted project can be restored before the purge job removes its data. `0s` purges at the next run |
| `APILENS_ACCESS__MAX_DIRECT_MEMBERS_PER_PROJECT` | `access.max_direct_members_per_project` | `500` | People who can be added to one project directly (`member_limit_reached`). `0` = no limit |
| `APILENS_INGEST__MAX_KEYS_PER_PROJECT` | `ingest.max_keys_per_project` | `50` | Active API keys per project (`key_limit_reached`). `0` = no limit |
| `APILENS_INGEST__MAX_PAYLOAD_BYTES_LIMIT` | `ingest.max_payload_bytes_limit` | `1048576` (1 MiB) | Largest body cap an app's capture policy may set; ingest stores at most this much of each request or response body. From `65536` (64 KiB, the default cap) up to `ingest.max_body_bytes` |
| `APILENS_INGEST__SPIKE__ENABLED` | `ingest.spike.enabled` | `true` | Spike protection: while a project's accepted records in a minute exceed the threshold below, its successful requests are stored as base records (no headers or bodies) and ingest answers `X-APILens-Capture: limited`. Never refuses. Needs Valkey |
| `APILENS_INGEST__SPIKE__MULTIPLIER` | `ingest.spike.multiplier` | `3` | A minute is a spike above this many times the project's average records per minute over the last 7 days. At least `1` |
| `APILENS_INGEST__SPIKE__FLOOR_PER_MINUTE` | `ingest.spike.floor_per_minute` | `1000` | A minute under this many records is never a spike. At least `1` |
| `APILENS_INGEST__RECORD_KEY_IP` | `ingest.record_key_ip` | `true` | Record the client IP of each API key's last ingest request (personal data, for access reviews). `false` stops recording and clears it on next use |
| `APILENS_INGEST__AUTH_FAILURES_PER_IP__LIMIT`, `__WINDOW` | `ingest.auth_failures_per_ip` | `60` per `1m` | Ingest calls with an invalid API key (401) allowed per client IP, a token bucket in each ingest process. Over it the IP gets `429 too_many_auth_failures` with `Retry-After` before its key is looked up. The client IP follows `identity.rate_limits.trusted_proxies`. `0` = no limit |
| `APILENS_INGEST__MAX_JSON_OBJECTS` | `ingest.max_json_objects` | `262144` | JSON objects allowed in one decompressed ingest body, counted before it is decoded, so a small compressed body cannot inflate into millions of decoded values (`413 payload_too_large`). Batches are also cut at `ingest.max_records_per_request` while they decode. `0` = no limit |
| `APILENS_INGEST__MAX_CONCURRENT_BODIES` | `ingest.max_concurrent_bodies` | `256` | Ingest calls with a body one process handles at once; more get `503` with `Retry-After` (SDKs retry). `0` = no limit |
| `APILENS_INGEST__RUM__EVENTS_PER_IP_PER_MINUTE` | `ingest.rum.events_per_ip_per_minute` | `1200` | Browser events and replay segments one client IP may send per minute (browser keys are public). A token bucket in Valkey shared by replicas; over it `429 quota_exceeded` (`ip_records_per_minute`). The client IP follows `identity.rate_limits.trusted_proxies`. Not enforced without Valkey. `0` = no limit |
| `APILENS_INGEST__RUM__KEY_EVENTS_PER_MINUTE` | `ingest.rum.key_events_per_minute` | `60000` | Rate limit of a browser key that has no `rate_limit_per_minute` of its own (`429 quota_exceeded`, `key_records_per_minute`). Not enforced without Valkey. `0` = no default |
| `APILENS_AUDIT__RETENTION` | `audit.retention` | `400` | Days audit events are kept. At least `30`, or `0` to keep them forever |
| `APILENS_RETENTION__REQUESTS` | `retention.requests` | `90` | Days requests are kept (1 to 3650) |
| `APILENS_RETENTION__LOGS` | `retention.logs` | `90` | Days logs are kept (1 to 3650) |
| `APILENS_RETENTION__SPANS` | `retention.spans` | `90` | Days spans are kept (1 to 3650) |
| `APILENS_RETENTION__ROLLUPS_1M` | `retention.rollups_1m` | `30` | Days per-minute rollups are kept (1 to 400) |
| `APILENS_RETENTION__ROLLUPS_1H` | `retention.rollups_1h` | `400` | Days per-hour rollups are kept (30 to 3650) |
| `APILENS_RETENTION__RESOURCES` | `retention.resources` | `30` | Days per-heartbeat runtime resources (CPU, memory) are kept (7 to 400) |
| `APILENS_RETENTION__RESOURCES_1H` | `retention.resources_1h` | `400` | Days hourly runtime resource rollups are kept (30 to 3650) |
| `APILENS_RETENTION__RUM_EVENTS` | `retention.rum_events` | `30` | Days browser events (page views, web vitals, fetch calls, errors) are kept (1 to 3650) |
| `APILENS_RETENTION__RUM_REPLAYS` | `retention.rum_replays` | `30` | Days session replay recordings are kept (stored only when an app turns session replay on in the browser SDK) (1 to 3650) |
| `APILENS_RETENTION__BODIES` | `retention.bodies` | `0` | Days request and response bodies, headers and their searchable fields are kept (1 to 3650); the request row stays for `retention.requests`. `0` keeps them as long as the request |

A value out of range stops APILens at start-up with a message naming the key. Retention is per install: every project shares it. `migrate` applies the `retention.*` periods to the ClickHouse table TTLs. Shortening one deletes the older data, so `migrate` refuses until you run it once with `-confirm-retention-change` (`docker compose run --rm migrate migrate -confirm-retention-change`).
Logs and spans default to 90 days since ClickHouse migration 00005; an install that sets `APILENS_RETENTION__LOGS` or `__SPANS` to the old 30 days explicitly must confirm that once.

### Query and export limits

Every dashboard read carries ClickHouse limits: it is read-only, fails instead of scanning past `max_rows_to_read` / `max_bytes_to_read` (uncompressed), stops after 15 seconds, and names its project in `log_comment`. Each query process also runs at most a fixed number of reads of one project at once; more wait for a slot. Request log exports run with their own, larger limits, one export of a project at a time per process.

| Environment variable | Config key | Default | What it does |
|---|---|---|---|
| `APILENS_QUERY__MAX_ROWS_TO_READ` | `query.max_rows_to_read` | `2000000000` | Rows one dashboard read may read |
| `APILENS_QUERY__MAX_BYTES_TO_READ` | `query.max_bytes_to_read` | `200000000000` (200 GB) | Bytes one dashboard read may read |
| `APILENS_QUERY__MAX_CONCURRENT_PER_PROJECT` | `query.max_concurrent_per_project` | `16` | Dashboard reads of one project running at once, per query process |
| `APILENS_EXPORTS__MAX_ACTIVE_PER_USER` | `exports.max_active_per_user` | `3` | Exports one user may have queued or running; more answer 429 |
| `APILENS_EXPORTS__MAX_ACTIVE_PER_PROJECT` | `exports.max_active_per_project` | `10` | Exports one project may have queued or running; more answer 429 |
| `APILENS_EXPORTS__MAX_ROWS_TO_READ` | `exports.max_rows_to_read` | `10000000000` | Rows one export query may read |
| `APILENS_EXPORTS__MAX_BYTES_TO_READ` | `exports.max_bytes_to_read` | `2000000000000` (2 TB) | Bytes one export query may read |

These limits live in each APILens process, so they multiply with replicas. For a limit that holds across every replica, add a ClickHouse quota. Every read APILens makes sends its project id as the quota key, so a quota keyed by `client_key` limits each project on its own. Key it by `client_key, user_name`: ingest inserts, migrations and background jobs send no key and then share one bucket of the user. A quota keyed by `client_key` alone refuses them. Create it as an admin user, because a quota that is too tight also blocks the statements that would change it:

```sql
CREATE QUOTA apilens_per_project KEYED BY client_key, user_name
    FOR INTERVAL 1 hour MAX read_rows = 50000000000, execution_time = 3600
    TO apilens;
```

Pick numbers well above your busiest project's normal hour (`system.query_log`, grouped by `JSONExtractString(log_comment, 'project_id')`, shows what each uses), because the shared bucket of unkeyed work counts against the same limits. `system.quotas_usage` shows the current use.

### Session replay scrubbing

A recording is masked in the browser, by the options of the app that records. The ingest role adds a second pass that no app can turn off: before it stores a segment it replaces secrets with a fixed shape inside the recording's text with asterisks. Built in are card numbers (13 to 19 digits that pass the Luhn check), JWTs, the token after `Bearer`, and AWS access key ids.

| Variable | Config key | Default | Meaning |
|---|---|---|---|
| `APILENS_REPLAY__SCRUB__ENABLED` | `replay.scrub.enabled` | `true` | `false` stores segments as the browser sent them |
| `APILENS_REPLAY__SCRUB__PATTERNS` | `replay.scrub.patterns` | | More patterns to replace, as RE2 regular expressions separated by white space: `cust_[0-9]{8} tok-[A-Za-z0-9]{24}`. A pattern that needs a space writes `\s`. At most 20 patterns of 500 characters |

A pattern that does not compile, or that matches the empty string, stops APILens at start-up with a message naming it. Only the ingest role reads these settings. Scrubbing applies to segments stored from then on: recordings already stored keep what they have. `apilens_ingest_replay_scrubbed_total{rule}` counts what was replaced (`card`, `jwt`, `bearer`, `aws_key`, `custom`); a rule that fires all the time points at an app that should mask that field in the browser.

Custom patterns run over every string of every segment, so keep them specific. This is a net for secrets, not a way to hide personal data: names, emails and addresses have no fixed shape and are what the SDK's masking options are for.

### Session replay storage

Session replay recordings are kept in ClickHouse by default, which needs nothing more than the install already has. A site that records a large share of its sessions can keep the recorded events in a bucket instead: ClickHouse then holds one small row per segment, and the events are compressed objects in the bucket. Any store that speaks the S3 API works (AWS S3, Google Cloud Storage with HMAC keys, Cloudflare R2, MinIO).

| Variable | Config key | Default | Meaning |
|---|---|---|---|
| `APILENS_REPLAY__STORAGE__BACKEND` | `replay.storage.backend` | `clickhouse` | `clickhouse` or `s3`: where new recordings go |
| `APILENS_REPLAY__STORAGE__S3__ENDPOINT` | `replay.storage.s3.endpoint` | | Host of the store, without a scheme: `s3.eu-west-1.amazonaws.com`, `storage.googleapis.com`, `minio:9000` |
| `APILENS_REPLAY__STORAGE__S3__REGION` | `replay.storage.s3.region` | | Region of the bucket, where the store has regions |
| `APILENS_REPLAY__STORAGE__S3__BUCKET` | `replay.storage.s3.bucket` | | The bucket. It must exist; APILens does not create it |
| `APILENS_REPLAY__STORAGE__S3__PREFIX` | `replay.storage.s3.prefix` | `replays` | Folder inside the bucket, so the bucket can be shared |
| `APILENS_REPLAY__STORAGE__S3__ACCESS_KEY_ID` / `__SECRET_ACCESS_KEY` | `replay.storage.s3.access_key_id` / `secret_access_key` | | A static access key. Leave both empty to use the credentials of the environment (the `AWS_*` variables, an instance or pod role) |
| `APILENS_REPLAY__STORAGE__S3__PATH_STYLE` | `replay.storage.s3.path_style` | `false` | Address the bucket in the path, not the host name. MinIO usually needs it |
| `APILENS_REPLAY__STORAGE__S3__INSECURE` | `replay.storage.s3.insecure` | `false` | Plain HTTP, for a store on the same private network only |

The key needs to read, write, list and delete objects under the prefix. APILens checks the bucket at start-up and stops with a message when it cannot reach it. Give every role the same settings: the ingest role writes the objects, the query role reads them, and the jobs role deletes them.

- **Retention.** A daily job deletes objects older than `retention.rum_replays`, one day after ClickHouse drops their rows. Purging a project deletes its objects with the rest of its data. A lifecycle rule on the bucket is not needed; if you add one, keep it longer than the retention period.
- **Changing the backend.** Recordings stay where they were written and are not moved. After a change from `s3` back to `clickhouse`, keep the `S3__*` settings until the recordings in the bucket have expired, so they stay playable and are still deleted on time.
- **Privacy.** Objects hold what the browser SDK recorded after masking. Keep the bucket private; the console reads recordings through the API, never from the bucket.

### Token signing keys

The identity role signs session tokens (RS256, 2048-bit RSA). On first start it creates a signing key if none is active. Private keys are stored in Postgres, encrypted under `APILENS_IDENTITY__KEY_ENCRYPTION_KEY`.

To rotate the key, for example on a schedule or after an operator leaves:

```bash
docker compose run --rm --entrypoint /apilens apilens identity rotate-key
# Kubernetes: kubectl exec deploy/<deployment running identity or all> -- /apilens identity rotate-key
```

The command prints `{"kid":"<new>","retired_kid":"<previous>"}`. The new key starts signing immediately, and running identity replicas switch to it within 60 seconds. The previous key is retired: it no longer signs, but stays in the published JWKS for `identity.refresh_token_ttl` (30 days by default), so tokens it already signed keep verifying until they expire. Rotation is safe to run while the stack is serving traffic. It needs the same Postgres and key-encryption-key settings as the `identity` role.

### Authorization drift

Postgres is the source of truth for who can see what; SpiceDB holds the derived relationships. The `identity` role relays every change within seconds and, once an hour, reconciles the two: it restores relationships SpiceDB lost and removes ones Postgres has no source for. `apilens_authz_drift_total{kind}` counts what it repaired, so a non-zero rate means something edited SpiceDB behind APILens' back. To reconcile at once, for example after restoring a backup of either store:

```bash
docker compose run --rm --entrypoint /apilens apilens authz reconcile            # add -dry-run to only report
# Kubernetes: kubectl exec deploy/<deployment running identity or all> -- /apilens authz reconcile
```

It prints `{"missing":<n>,"extra":<n>,"dry_run":false}` and needs the same Postgres, SpiceDB and Valkey settings as the `identity` role.

A change that cannot be applied to SpiceDB (for example one written by a newer version, or while SpiceDB still holds an older schema) is set aside with the later changes of the same organization or project; everyone else's keep flowing. APILens then reconciles at once, which normally clears it. If `apilens_outbox_held_rows` stays above 0, look at the reason and, after fixing it (usually by running `apilens migrate`, which also reconciles), reconcile again:

```sql
SELECT id, topic, aggregate_id, attempts, last_error, retry_at FROM outbox WHERE processed_at IS NULL AND retry_at IS NOT NULL;
```

`apilens_outbox_lag_seconds` leaves these changes out: it grows when SpiceDB is unreachable or the relay stopped.

### Upgrading

Run the installer again, or by hand, after updating the files (`git pull`, or a new checkout):

```bash
docker compose up -d --wait --build
```

`up --wait` returns once every service is healthy, the dashboard included.

`migrate` runs before `apilens` starts on every `up`. Migrations are forward-only and idempotent. To roll back, run the previous image tag, not a down-migration.

### Images and versions

`compose.yaml`, the settings in it and the migrations belong to one commit, so the images must come from that commit too. The installer compares the commit recorded in the pulled images (`org.opencontainers.image.revision`) with the commit of the files. When they differ, or it cannot tell, it warns and builds from source. If you pinned `APILENS_VERSION` in `.env`, it keeps your images and only warns.

No images are published yet, so every install builds them from source, which takes a few minutes:

- The installer tries to pull, warns that it cannot, and builds.
- `docker compose up` does the same: a `Warning` for each image, then the build. `--build` skips the pull. Use it after every update of the files too, or Compose starts the images it built before.
- `docker compose pull` fails, and names the `docker compose build` command to run instead.

By hand nothing compares the commits. Once images are published, check out a release tag and set `APILENS_VERSION` to the same version before you pull.

### Placeholder secrets

An existing install whose `.env` still has `change-me-*` values keeps starting, with a warning in `docker compose logs check-secrets`. Those values are public, so replace them (`openssl rand -hex 32` for each):

- `SESSION_SECRET` (signs everyone out), `CLICKHOUSE_PASSWORD`, `VALKEY_PASSWORD`, `SPICEDB_PRESHARED_KEY`: change them in `.env`, then run `docker compose up -d --wait`.
- `POSTGRES_PASSWORD` is stored in the database: change it there first, then in `.env`, then run `docker compose up -d --wait`.

  ```bash
  docker compose exec postgres psql -U apilens -d apilens -c "ALTER USER apilens PASSWORD '<new password>'"
  ```

`check-secrets` recognises an existing install by the `postgres-data` volume. If an override file keeps Postgres data elsewhere, mount the same place in `check-secrets`.

### Backups

```bash
./deploy/backup.sh                                             # writes backups/apilens-backup-<time>/
./deploy/restore.sh backups/apilens-backup-20261228T120000Z    # puts it back, and starts apiLens
```

`backup.sh` saves both Postgres databases and the ClickHouse data into one new folder while apiLens keeps running. `restore.sh` checks the folder first, then loads it into an empty install. An install that already has data is refused unless you add `--replace`, which deletes that data. The step-by-step guide, for a new server too, is [Back up and restore](<../apps/docs/content/(docs)/(self-host)/self-host/backup.mdx>).

- **`.env` is not in the backup, and the backup cannot be restored without it.** Keep a copy of `compose/.env` somewhere safe, apart from the backups. `APILENS_IDENTITY__KEY_ENCRYPTION_KEY` in it decrypts the two-factor secrets and the token signing keys. The backup records a fingerprint of that key, so `restore.sh` refuses another `.env` before it changes anything.
- **SpiceDB:** its database is saved for reference, but not loaded. Its rows carry the transaction ids of the Postgres server they were written on, and SpiceDB on a new server would not see them. `migrate` rebuilds the permissions from the `apilens` database instead, as it does on every start.
- **Valkey** holds only short-lived state (rate limits, quota counters, caches) and is not saved. Nor are session replays kept in S3: back up that bucket yourself.
- **Versions:** a backup can be restored by the same or a newer version of these files, never by an older one.
- **Not included:** a schedule, removing old backups, copying them to remote storage, and Kubernetes (the scripts only work on the Compose install).

### Metrics and profiling

`apilens` serves Prometheus metrics at `http://apilens:9090/metrics`, on an admin listener (`APILENS_SERVER__ADMIN_ADDR`) that has no authentication. Compose does not publish its port, so only containers on the stack's network, `apilens_default`, reach it. Port 8080 does not serve `/metrics`.

To scrape it, attach your Prometheus container to that network (`docker network connect apilens_default <container>`, or an `external` network in its Compose file) and add the target:

```yaml
scrape_configs:
  - job_name: apilens
    static_configs:
      - targets: ["apilens:9090"]
```

To read the metrics once, use the dashboard's container:

```bash
docker compose exec web wget -qO- http://apilens:9090/metrics
```

If your scraper cannot join the network, `APILENS_SERVER__PUBLIC_METRICS=true` serves `/metrics` on port 8080 too. Everyone who reaches that port can then read them, so block the path in your proxy.

The binary on its own, outside Compose and the Helm chart, serves metrics nowhere until you set `APILENS_SERVER__ADMIN_ADDR` (for example `127.0.0.1:9090`) or `APILENS_SERVER__PUBLIC_METRICS`.

pprof is off, because it shows stack traces and the command line, and profiling costs CPU. To turn it on for a debugging session, set it for one `up` instead of in `.env`:

```bash
APILENS_SERVER__PPROF=true docker compose up -d apilens    # restarts apilens with pprof
docker compose exec -T web wget -qO- http://apilens:9090/debug/pprof/heap > heap.pprof
docker compose exec -T web wget -qO- "http://apilens:9090/debug/pprof/profile?seconds=30" > cpu.pprof
go tool pprof heap.pprof
docker compose up -d apilens                               # restarts it without pprof
```

`apilens` restarts with empty memory, so reproduce the problem before you take a profile.

### Sign-in methods

Email codes and passkeys work on every deployment, with no configuration. Organization
SSO is offered once an organization has an OIDC connection; `GET /api/v1/auth/providers`
reports it, and the sign-in page shows only the methods that work.

Google and GitHub sign-in have been removed. SSO needs Valkey: the start endpoint keeps
each attempt (state, PKCE verifier, nonce) there for 10 minutes so the callback can land
on any replica, rate-limited per IP
(`APILENS_IDENTITY__RATE_LIMITS__OAUTH_START_PER_IP__*`, 30 per 15 minutes by default).
The compose stack bundles Valkey.

## Kubernetes

See [`helm/apilens/README.md`](helm/apilens/README.md). The chart expects externally operated datastores: CloudNativePG, the Altinity ClickHouse operator and Valkey. SpiceDB runs in-chart (`spicedb.enabled`) or externally (`authz.endpoint`).

## Security notes

- Terminate TLS in front of ports 8080 and 3000 with Caddy, nginx or a cloud load balancer. APILens itself serves plain HTTP. Use https public URLs so the dashboard session cookie is `Secure`.
- The admin listener (port 9090: `/metrics`, and pprof when it is on) has no authentication. It is reachable only on the compose network; never publish its port. See [Metrics and profiling](#metrics-and-profiling).
- `/readyz` names the checks that failed; their errors are in the `apilens` log (`readiness check failed`).
- The APILens containers:
  - run as UID 65532 with a read-only root filesystem;
  - drop all Linux capabilities and set `no-new-privileges`;
  - use a distroless base (no shell). The healthcheck is `apilens healthcheck`.
- Valkey requires a password (`VALKEY_PASSWORD`) even on the internal network.
- SpiceDB requires a preshared key (`SPICEDB_PRESHARED_KEY`). It keeps its data in a separate `spicedb` database on the bundled Postgres (created by the one-shot `spicedb-db` service); [a restore](#backups) rebuilds it from the `apilens` database. `migrate` writes the authorization schema on every `up` (`APILENS_AUTHZ__*` configures the client; see `.env.example`).
- Keep `.env` out of version control (it is gitignored). Use hex secrets, because the Postgres password is embedded in a URL.
- `APILENS_IDENTITY__KEY_ENCRYPTION_KEY` (32 bytes, base64: `openssl rand -base64 32`) encrypts token signing keys and TOTP secrets at rest. The `all` and `identity` roles refuse to start without it. Back it up: losing it makes those secrets unreadable.
- `images.yml` signs the images it publishes with cosign (keyless) and attaches SBOM and provenance attestations. To verify one:

  ```bash
  cosign verify ghcr.io/dharmik136/apilens@<digest> \
    --certificate-identity-regexp '^https://github.com/dharmik136/apilens/' \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
  ```

## Which repository this installs

This repository is a fork of [`apilens/apilens`](https://github.com/apilens/apilens). The installer, the Compose files and the Helm chart install the fork: the source from `dharmik136/apilens` and, once they are published, the images from `ghcr.io/dharmik136`. The address `docs.apilens.ai/install.sh` serves the upstream installer, which installs upstream's code.

To install from another repository, such as a fork of your own:

```bash
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/<branch>/deploy/install.sh |
  APILENS_REPO=<owner>/<repo> APILENS_REF=<branch> sh
```

`APILENS_REPO` decides both the source and the images. The installer writes it to `.env` with `APILENS_IMAGE_REGISTRY=ghcr.io/<owner>`, and later runs read it from there, so only `APILENS_REF` has to be repeated when the branch is not `main-sandbox`. Naming another repository on an existing install moves that install to it. An `.env` without the two variables, written before they existed, follows the defaults of the installer and `compose.yaml` it is used with. On Kubernetes, set `imageRegistry`.

To give the default another name, change every line `git grep dharmik136` lists. `test/install_test.sh` checks that the installer, `.env.example`, `compose.yaml`, the Helm chart and the documented install commands agree. These lines decide what gets installed or released:

| Where | What |
|---|---|
| `deploy/install.sh` | `DEFAULT_REPO`; also the default of `ref` if the branch is not `main-sandbox` |
| `deploy/compose/.env.example` | `APILENS_REPO` and `APILENS_IMAGE_REGISTRY` |
| `deploy/compose/compose.yaml` | the fallback of `APILENS_IMAGE_REGISTRY` in both `image:` lines, used when `.env` lacks the variable |
| `deploy/helm/apilens/values.yaml` | `imageRegistry` |
| `apps/docs/next.config.mjs` | where the docs site sends `/install.sh` |
| `.goreleaser.yaml` | the repository a release uploads its binaries to |

Two names stay upstream's. The Go module path `github.com/apilens/apilens` is a name inside the code. The Helm chart's `image.repository` values start with `ghcr.io/apilens`, which `imageRegistry` replaces.

## Publishing (maintainers)

Nothing is published yet: the installer and Compose build both images from source, and the Helm chart needs images of your own. To publish them:

1. **Pick a branch or a release.** The installer reads `main-sandbox`, but `.github/workflows/images.yml` publishes `edge` only from a branch named `v2`, which this repository does not have. Either change the `push` trigger and the `edge` tag condition there to `main-sandbox`, or cut a release and default `APILENS_REF` and `APILENS_VERSION` to it.
2. **Make the packages public.** An anonymous `docker compose pull`, and a cluster without `imagePullSecrets`, need `ghcr.io/dharmik136/apilens` and `ghcr.io/dharmik136/web` to be public. `images.yml` publishes to the namespace of the repository it runs in.
3. **Publish the chart.** No workflow does. It already takes its images from `ghcr.io/dharmik136` (`imageRegistry`). Between releases its `appVersion` ends in `-dev` and it asks for an explicit `image.tag`; release-please sets `appVersion` to the platform version when a release is cut. Package and push the chart from that release tag (`helm package`, `helm push`).
4. **Remove the notes** that say nothing is published: `git grep 'published yet'`.
