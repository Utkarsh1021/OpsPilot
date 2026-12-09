# OpsPilot Modification Log — HTTP 429 Fix, Job Controls, Job History/Retry & Universal Project Support

## 1. Root Causes Identified

### HTTP 429 & Excessive Requests
1. **Automatic `image_list` job creation on every `BuildsPage` load:** [BuildsPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/BuildsPage.tsx) called `refreshImages()` unconditionally inside `loadData()`, which fired `GET /api/images` on every page mount and after every build.
2. **Duplicate `image_list` jobs in API:** `listImages()` in [buildController.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/controllers/buildController.js) inserted a new `image_list` row every time without checking if one was already `queued` or `running`.
3. **Aggressive `800ms` polling without backoff or loop deduplication:** [jobPolling.ts](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/utils/jobPolling.ts) polled every `800ms` (`75` req/min per job) with no `429` exponential backoff, no `Retry-After` handling, no `AbortController` support, and no per-`jobId` deduplication.

### Job Controls & Cancellation
- `cancelJob()` in [jobController.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/controllers/jobController.js) only cancelled `queued` and `awaiting_approval` jobs; `running` jobs and their underlying worker child processes (`docker`, `terraform`, etc.) could not be stopped.
- There was no bulk `Cancel All` endpoint or UI control, and no safe `Retry` endpoint with duplicate-job protection.

### Universal Project Support (GRIDWATCH-AI, AIMS, Monorepos, pnpm/Yarn/TypeScript/Java)
- [validate.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/engine/project-config/src/validate.js) previously hard-rejected `pnpm`, `yarn`, `poetry`, `uv`, and didn't validate Java (`maven`/`gradle`) or monorepo parent lockfiles.
- [projectDiscovery.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/services/projectDiscovery.js) only inspected the top-level directory, missing nested monorepo apps (`backend/`, `api/`, `apps/*/`), TypeScript (`tsconfig.json`), `pnpm-lock.yaml`, `yarn.lock`, `pom.xml`, `build.gradle`, and nested Dockerfiles/Compose files.

---

## 2. Changes Implemented

### Phase 1 — HTTP 429 & Polling Reliability
- **[apps/frontend/src/api/client.ts](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/api/client.ts)**: Added `Retry-After` header parsing on `429` responses (`ApiError.retryAfterMs`).
- **[apps/frontend/src/utils/jobPolling.ts](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/utils/jobPolling.ts)**:
  - Increased default polling interval from `800ms` to `3500ms` (minimum `3000ms`).
  - Added single-loop-per-`jobId` deduplication (`activePolls` Map).
  - Added exponential backoff on `429` respecting `Retry-After`.
  - Added `AbortSignal` support (`AbortController`) to cancel in-flight requests and timers immediately, and stops immediately on terminal statuses (`succeeded`, `failed`, `cancelled`, `rejected`).
- **[services/api/src/controllers/buildController.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/controllers/buildController.js)**: Updated `listImages()` to deduplicate active (`queued` / `running`) `image_list` jobs and return the existing `jobId` with `deduplicated: true`.
- **[apps/frontend/src/pages/BuildsPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/BuildsPage.tsx)**: Stopped automatic `GET /api/images` enqueueing on mount/build; loads the latest cached `image_list` result via read-only `GET /api/jobs?type=image_list&status=succeeded&limit=1` and triggers `GET /api/images` only when the user clicks **Refresh Images**.

### Phase 2 — Job Controls, Safe Cancellation & Retry
- **[services/api/src/adapters/commandRunner.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/adapters/commandRunner.js)**: Added `AbortSignal` propagation to `execFile(..., { signal })` so cancelling a running job terminates the spawned child process.
- **[services/worker/src/worker.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/worker/src/worker.js)**: Added a per-job cancellation watcher that polls job status every `1500ms`, triggers `AbortController.abort()` if cancelled, guards final status updates with `WHERE id = $2 AND status = 'running'`, and marks linked builds/deployments/infra runs `cancelled`.
- **[services/api/src/controllers/jobController.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/controllers/jobController.js)** & **[services/api/src/routes/index.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/routes/index.js)**:
  - Updated `POST /api/jobs/:id/cancel` to safely cancel `queued`, `awaiting_approval`, and `running` jobs with ownership/RBAC checks.
  - Added `POST /api/jobs/cancel-all` (`cancelAllJobs`) to cancel all active jobs (scoped to user for non-operators, global for `devops`/`admin`).
  - Added `POST /api/jobs/:id/retry` (`retryJob`) to safely re-queue `failed` or `cancelled` jobs while preventing duplicate active execution (`409 DUPLICATE_ACTIVE_JOB`).
- **[apps/frontend/src/pages/BuildsPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/BuildsPage.tsx)** & **[apps/frontend/src/pages/LogsAuditPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/LogsAuditPage.tsx)**:
  - Added **Stop Process** and **Cancel All** buttons with `AbortController` cleanup.
  - Added **Job History** tab in `LogsAuditPage.tsx` with timestamps, error display, **Logs**, **Stop**, and **Retry** controls.

### Phase 3 — Universal Project Support
- **[engine/project-config/src/validate.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/engine/project-config/src/validate.js)**: Added validation for `npm` (`package-lock.json`), `pnpm` (`pnpm-lock.yaml`), `yarn` (`yarn.lock`), monorepo parent lockfiles, Python (`pip`, `poetry`, `uv`), and Java (`maven` `pom.xml`, `gradle` `build.gradle`/`build.gradle.kts`).
- **[services/api/src/services/projectDiscovery.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/services/projectDiscovery.js)**: Added recursive shallow scanning (depth 3) for monorepos and nested apps (`backend/`, `api/`, `apps/*/`), TypeScript (`tsconfig.json`), `pnpm`/`yarn`/`npm`, Python (`pip`/`poetry`/`uv`), Java (`maven`/`gradle`), nested Dockerfiles (`Dockerfile*`, `docker/Dockerfile`), Compose (`docker-compose.yml`/`yaml`, `compose.yml`/`yaml`), Kubernetes manifests, and Ansible playbooks/roles.
- **[services/api/src/services/projectImport.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/services/projectImport.js)** & **[apps/frontend/src/pages/ProjectsPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/ProjectsPage.tsx)**: Increased file upload cap from 500 to 2000 files and updated the UI pre-flight checklist to recognize Node.js/TypeScript (`npm`, `pnpm`, `yarn`), Python (`pip`, `poetry`, `uv`), Java (`maven`, `gradle`), nested Dockerfiles, and Compose/K8s/Ansible targets.

---

## 3. Verification & Remaining Notes
- **Verified:** API unit tests (`services/api/tests/*.test.js`), Worker unit tests (`services/worker/tests/worker.test.js`), Engine config validation tests (`engine/project-config/tests/validate.test.js`), Frontend polling tests (`apps/frontend/tests/jobPolling.test.mjs`), Frontend TypeScript + Vite production build (`tsc --noEmit && npm run build`), and Docker Compose config validation.
- **Note:** Rebuild/restart the Docker Compose stack (`docker compose up -d --build` locally or `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build` on EC2) to activate the updated frontend, API, and worker images.
