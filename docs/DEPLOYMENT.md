# SkillForge AI Deployment Guide

Production runs SkillForge AI as **three separate container targets** built from [Dockerfile](../Dockerfile) plus a dedicated **Python sandbox image** ([docker/python-sandbox/Dockerfile](../docker/python-sandbox/Dockerfile)) backed by **PostgreSQL 16 with `pgvector`**.

## Required Environment Variables

| Variable | Required In | Purpose |
| --- | --- | --- |
| `NODE_ENV` | API, Worker | Set to `production` to enforce auth, fail-closed queues, and container sandboxing. |
| `DATABASE_URL` (or `SQL_HOST`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`) | Migrator, API, Worker | PostgreSQL 16 + `pgvector` connection. |
| `SQL_SSL` | Migrator, API, Worker | Set `true` when connecting over TLS in managed Postgres environments. |
| `AI_CREDENTIALS_SECRET` | API, Worker | **Required in production.** Long random secret (32+ bytes) for AES-256-GCM encryption of per-user BYOK API keys stored in `user_ai_providers`. Rotate with care; losing this key makes stored BYOK keys unreadable. |
| `GEMINI_API_KEY` | API, Worker (optional) | Optional platform-funded Gemini fallback key. |
| `EXTERNAL_ENRICHMENT_WORKER` | API | Set `true` (default in `Dockerfile` `api` target and in `NODE_ENV=production`) so API never runs an embedded enrichment loop. |
| `WORKER_HEALTH_PORT` / `WORKER_HEALTH_HOST` | Worker | Standalone health probe listener (defaults: `3001` / `0.0.0.0`). Set `WORKER_HEALTH_PORT=0` to disable. |
| `SKILLFORGE_PYTHON_SANDBOX_IMAGE` | API / Sandbox host | Pinned Python sandbox image tag (default: `skillforge-python-sandbox:latest`). |
| `SANDBOX_EXECUTION_MODE` | API | Always `container_required` in production. Host `dev_subprocess` fallback is forbidden when `NODE_ENV=production`. |
| `PORT` | API | HTTP listen port (default `3000`). |

Optional tuning variables (concurrency, leases, heartbeat, shutdown timeouts, quota ceilings) are documented in [.env.example](../.env.example).

## Encryption Key Configuration (`AI_CREDENTIALS_SECRET`)

1. Generate a high-entropy secret per environment (e.g., `openssl rand -base64 48`).
2. Inject it from your secret manager (never commit it or bake it into Docker images).
3. Both **API** and **Worker** must receive the **exact same** `AI_CREDENTIALS_SECRET` so the worker can decrypt user BYOK provider keys when running background lesson enrichment.

## Controlled Database Migration Sequence

Migrations live in `drizzle/*.sql` and are applied **exclusively by the one-off migrator job** — never automatically inside API or worker replicas.

1. Run the migrator job **once per release** before rolling API or worker images:
   ```bash
   docker build --target migrator -t skillforge-migrator:<tag> .
   docker run --rm -e DATABASE_URL="$DATABASE_URL" -e SQL_SSL="true" skillforge-migrator:<tag>
   ```
   (Or locally via `npm run db:migrate` / `npm run db:migrate:prod`.)
2. The runner acquires PostgreSQL advisory lock `skillforge_schema_migrations`, records SHA-256 checksums in `schema_migrations`, executes each pending SQL file in deterministic ascending order inside a transaction, and stops immediately on failure or checksum drift.
3. CI validates clean-DB application and idempotent reapplication (`--verify-idempotent`) against `pgvector/pgvector:pg16`.

## API Deployment

- Target: `docker build --target api -t skillforge-api:<tag> .`
- Runs as non-root UID/GID `10001:10001` under `tini`.
- Serves the built SPA (`dist/`) and Express API (`dist-server/server.mjs`) on port `3000`.
- Enqueues/prioritizes lesson enrichment jobs into PostgreSQL; polls job state for foreground `/api/lessons/enrich` requests.
- Handles `SIGTERM`/`SIGINT` by closing HTTP listeners and the PostgreSQL pool (`API_SHUTDOWN_TIMEOUT_MS`, default `20000` ms).

## Worker Deployment

- Target: `docker build --target worker -t skillforge-worker:<tag> .`
- Runs as non-root UID/GID `10001:10001` under `tini`.
- **Startup guard:** verifies migrations `0011_ai_provider_storage.sql` and `0012_distributed_enrichment_and_quota_reservations.sql` before accepting any jobs; exits non-zero clearly if missing.
- Atomically claims jobs with `FOR UPDATE SKIP LOCKED`, maintains PostgreSQL-clock leases & heartbeats, enforces fencing before persisting lessons or completing jobs, and coordinates quotas/concurrency via `ai_usage_reservations`.
- On `SIGTERM`/`SIGINT`, immediately flips `/readyz` to `503`, stops claiming new jobs, waits up to `LESSON_ENRICHMENT_SHUTDOWN_TIMEOUT_MS` (default `30000` ms) for active jobs, and releases unfinished leases cleanly back to `pending`. Set container `stop_grace_period` slightly higher (e.g., `35s`).

## Health Checks

| Service | Endpoint | Type | Expected Status |
| --- | --- | --- | --- |
| API | `GET /api/health` | Liveness / status | `200` with JSON runtime & sandbox capability status |
| Worker | `GET /healthz` | Liveness | `200` while `starting`/`ready`/`stopping`; `503` when `unhealthy`/`stopped` |
| Worker | `GET /readyz` | Readiness | `200` **only** when `state === 'ready'` and PostgreSQL `SELECT 1` succeeds; `503` otherwise |

## Python Sandbox Requirements

Build the pinned sandbox image separately:
```bash
docker build -t skillforge-python-sandbox:<tag> ./docker/python-sandbox
```

- Runs as non-root UID/GID `65532:65532` with `pip`, `setuptools`, and `wheel` stripped from the runtime layer.
- Contains only pinned packages required by supported SkillForge exercises (`fastapi`, `starlette`, `pydantic`, `pydantic-settings`, `email-validator`, `httpx`, `uvicorn`, `numpy`, `scipy`, `pytest`).
- Executed by `server/labs/sandboxRunner.ts` with `--read-only`, `--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, CPU/memory/swap/PID limits, and read-only submission mount.
- Private grading tests and reference solutions never leave the server.
- **Fail-closed:** if no supported isolation runtime (Docker daemon, Podman, `nsjail`, or `bwrap`) is available in production, execution returns unavailable rather than falling back to host subprocesses.

## Backup and Restore Expectations

- Use automated daily PostgreSQL logical backups (`pg_dump --format=custom`) or managed cloud PITR snapshots with encryption at rest.
- Back up `schema_migrations`, `users`, learning/evidence tables, `user_ai_providers`, `user_ai_routing`, `ai_usage_records`, and `lesson_enrichment_jobs`.
- **Store `AI_CREDENTIALS_SECRET` separately** from database backups (losing it prevents decryption of `user_ai_providers.encrypted_api_key`).
- Periodically test restoring backups into a clean `pgvector/pgvector:pg16` database and running `worker`'s schema compatibility check.

## Local Docker Compose Startup

```bash
export AI_CREDENTIALS_SECRET="local-dev-only-secret-change-me-32-chars"
# Optional: build Python sandbox image
docker compose --profile sandbox build python-sandbox
# Start PostgreSQL, run migrations once, then launch API and Worker
docker compose up --build
```

- API: `http://localhost:3000`
- Worker health: `http://localhost:3001/healthz` and `http://localhost:3001/readyz`
- PostgreSQL persists data in the named volume `skillforge_pgdata`.

## CI/CD Pipeline

[.github/workflows/ci.yml](../.github/workflows/ci.yml) runs on pushes/PRs to `main` (no automatic production deploy):
1. `verify`: TypeScript (`npm run lint`), Firestore rules ESLint, frontend + backend builds, full unit test suite, and `npm audit --omit=dev --audit-level=high`.
2. `postgres-integration`: clean `pgvector/pgvector:pg16` service container, migration runner apply + `--verify-idempotent`, worker schema compatibility check, and live PostgreSQL integration tests.
3. `docker-and-security`: builds `api`, `worker`, `migrator`, and `python-sandbox` images, smoke-tests non-root UIDs and hardened Python sandbox execution, and scans images with Trivy (`CRITICAL,HIGH`, unfixed ignored).
