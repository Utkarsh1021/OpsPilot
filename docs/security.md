# OpsPilot Security Architecture

## Authentication & RBAC

- **Password Hashing**: `bcryptjs` (cost factor 12).
- **Access & Refresh Tokens**: Short-lived JWT access tokens (`15m` default) + rotated SHA-256-hashed refresh tokens persisted in `refresh_tokens` with revocation on refresh and logout.
- **Roles**:
  - `viewer`: Read-only access to dashboards, projects, builds, deployments, logs, and monitoring.
  - `developer`: Can discover/register/validate projects, trigger builds, queue dev/staging deployments, trigger rollbacks, and request infra/prod operations.
  - `devops`: Developer permissions + delete projects, configure environments, approve/reject production & mutating infrastructure requests.
  - `admin`: Full platform permissions including user role and account-status management (`GET /api/users`, `PATCH /api/users/:id/role`).

## Secrets & Input Hardening

- **No Secrets in Code or Logs**: `services/api/src/utils/redact.js` masks Bearer tokens, Basic credentials, PostgreSQL connection strings, JWTs, and secret key/value pairs before writing `job_logs`, `jobs.result`, `jobs.error_message`, or worker logs.
- **Path Traversal & Symlink Protection**: `engine/project-config/src/validate.js` and `services/api/src/utils/paths.js` verify both lexical paths and `fs.realpathSync()` targets remain inside permitted repository boundaries.
- **Command Injection Protection**: Every engine and adapter invokes binaries via `execFile` or `spawn` with `shell: false` and strict regex validation on release tags, job names, Kubernetes resource names, and Helm release names.
- **Protected Kubernetes Namespaces**: `kubernetesAdapter.js` blocks automated mutations against `kube-system`, `kube-public`, `kube-node-lease`, `default`, and `opspilot-monitoring`.
- **HTTP Security Controls**: `helmet` headers, explicit `CORS_ORIGIN` allowlist, `1mb` JSON payload limit, `express-rate-limit` on global and auth routes, and Zod schema validation on all mutation payloads.
- **Docker Socket Isolation**: The public-facing `api` and `frontend` containers do not mount `/var/run/docker.sock`; only the internal `worker` service interacts with Docker.
