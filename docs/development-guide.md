# OpsPilot Development Guide

## Repository Structure

- `engine/`: Reusable automation modules (`project-config`, `docker-build`, `image-management`, `image-lifecycle`, `deployment/health`, `deployment/docker-compose`, `deployment/rollback`, `deployment/orchestrator`).
- `services/api/`: Express 5 + PostgreSQL + JWT + Zod REST API and infrastructure/monitoring adapters.
- `services/worker/`: Background PostgreSQL job queue consumer (`FOR UPDATE SKIP LOCKED`) with execution timeouts and stale-job recovery.
- `apps/frontend/`: React 19 + TypeScript + Vite + Tailwind CSS v4 control plane UI.
- `apps/fastapi-demo/` & `apps/backend-node/`: Reference applications (`fastapi-demo` and `TaskFlow`).
- `database/migrations/`: Version-controlled SQL migrations (`database/migrate.js`).
- `tests/integration/` & `tests/e2e/`: Database integration, live adapter checks, and real Docker Compose E2E workflows.

## Running Automated Tests

### Unit Tests (Engines, API, Worker)

```bash
for d in engine/project-config engine/docker-build engine/image-management engine/image-lifecycle engine/deployment/health engine/deployment/docker-compose engine/deployment/rollback engine/deployment/orchestrator services/api services/worker; do
  npm --prefix "$d" test
done
```

### Frontend Typecheck & Build

```bash
npm --prefix apps/frontend run lint
npm --prefix apps/frontend run build
```

### Integration & End-to-End Tests

- **Adapter verification**: `node tests/integration/verify-adapters.js`
- **Database integration test** (requires an isolated Postgres instance on `TEST_DB_PORT`, default `5436`): `node --test tests/integration/platform-api-db.test.js`
- **Isolated FastAPI Rollback E2E** (requires Docker & free port `8001`): `node tests/e2e/mvp-fastapi-rollback.js`
- **Full Platform E2E** (requires Docker, isolated Postgres on `5437`, and free port `8001`): `node tests/e2e/platform-full-workflow.test.js`
