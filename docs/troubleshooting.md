# OpsPilot Troubleshooting Guide

## Common Issues

### 1. API returns `503 DB_UNAVAILABLE` on `/api/health/db`
- Confirm OpsPilot's PostgreSQL container is running on port `5435` (or `DB_PORT` matches your `.env`):
  ```bash
  docker compose ps postgres
  ```
- Verify `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` in `services/api/.env` or root `.env`.

### 2. Jobs stay in `queued` state
- Ensure `services/worker` is running (`docker compose ps worker` or `npm --prefix services/worker start`), or set `EMBEDDED_WORKER=true` for single-process local development.

### 3. Jobs stay in `awaiting_approval` state
- Production deployments and mutating infrastructure actions (`terraform:apply`, `terraform:destroy`, `ansible:execute`, `puppet:apply`, `kubernetes:rollback`, `helm:rollback`) require approval from a `devops` or `admin` user in the **Deployments** page.

### 4. Jenkins or Nagios shows `auth_required`
- Both services are reachable, but `JENKINS_USER` / `JENKINS_API_TOKEN` or `NAGIOS_USER` / `NAGIOS_PASSWORD` are not configured in `.env`.

### 5. `helm` shows `not_installed`
- `helmAdapter` checks for the `helm` binary on `PATH` and cleanly reports `installed: false` when absent. Install Helm v3 on the worker host to enable Helm status and rollback actions.

### 6. Deployment fails with `409 DEPLOYMENT_IN_PROGRESS`
- OpsPilot prevents concurrent deploy/rollback jobs for the same `(project, environment)`. Wait for the active job to complete or cancel a `queued` job via `/api/jobs/:id/cancel`.
