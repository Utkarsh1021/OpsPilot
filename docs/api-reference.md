# OpsPilot API Reference

Base URL (local dev): `http://127.0.0.1:4000`

All authenticated routes require `Authorization: Bearer <accessToken>`. All error responses follow:

```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human readable explanation"
  }
}
```

## Public Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | API liveness probe |
| `GET` | `/api/health/db` | PostgreSQL connectivity probe |
| `GET` | `/metrics` | Prometheus text exposition metrics |

## Authentication & RBAC

| Method | Path | Role | Body / Notes |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public | `{ name, email, password }`; first user becomes `admin`, others `developer` |
| `POST` | `/api/auth/login` | Public | `{ email, password }` -> returns `accessToken` + `refreshToken` |
| `POST` | `/api/auth/refresh` | Public | `{ refreshToken }` -> rotates refresh token |
| `POST` | `/api/auth/logout` | Any | `{ refreshToken? }` -> revokes refresh token |
| `GET` | `/api/auth/me` | Any | Returns authenticated user profile |
| `GET` | `/api/users` | `admin` | Lists platform users |
| `PATCH` | `/api/users/:id/role` | `admin` | `{ role, isActive? }` |

## Projects & Environments

| Method | Path | Role | Notes |
|---|---|---|---|
| `POST` | `/api/projects/discover` | `developer`, `devops`, `admin` | `{ sourcePath }` -> detects runtime, Dockerfile, Compose file, port |
| `POST` | `/api/projects` | `developer`, `devops`, `admin` | `{ configPath }` or `{ sourcePath, ... }` |
| `GET` | `/api/projects` | Any | Supports `?search=&runtime=&page=&limit=` |
| `GET` | `/api/projects/:id` | Any | Returns project, environments, recent builds & deployments |
| `PUT` | `/api/projects/:id` | `developer`, `devops`, `admin` | `{ name?, description? }` |
| `POST` | `/api/projects/:id/validate` | `developer`, `devops`, `admin` | Re-validates project YAML against schema & filesystem |
| `DELETE` | `/api/projects/:id` | `devops`, `admin` | Deletes project record |
| `PUT` | `/api/projects/:id/environments/:envName` | `devops`, `admin` | `{ baseUrl?, composeProjectName?, requiresApproval?, configOverrides?, secretRefs? }` |

## Builds & Images

| Method | Path | Role | Notes |
|---|---|---|---|
| `POST` | `/api/projects/:id/build` | `developer`, `devops`, `admin` | `{ tag }` (`latest` disallowed) -> `202` queued job |
| `GET` | `/api/builds` | Any | Supports `?projectId=&status=&page=&limit=` |
| `GET` | `/api/builds/:id` | Any | Build details |
| `GET` | `/api/images` | Any | Lists `opspilot-*` local Docker images |
| `POST` | `/api/images/cleanup` | `devops`, `admin` | `{ dryRun?, keepReferences? }` -> removes unused `opspilot-*` images safely |

## Deployments & Rollbacks

| Method | Path | Role | Notes |
|---|---|---|---|
| `POST` | `/api/projects/:id/deploy` | `developer`, `devops`, `admin` | `{ tag, environment, reason? }` -> `202`; gates `production` or `requires_approval` envs |
| `GET` | `/api/deployments` | Any | Supports `?projectId=&environment=&status=&page=&limit=` |
| `GET` | `/api/deployments/:id` | Any | Returns deployment and associated rollbacks |
| `POST` | `/api/deployments/:id/rollback` | `developer`, `devops`, `admin` | `{ targetImage?, reason? }` -> `202` |
| `GET` | `/api/rollbacks` | Any | Supports `?projectId=&page=&limit=` |

## Jobs, Logs & Approvals

| Method | Path | Role | Notes |
|---|---|---|---|
| `GET` | `/api/jobs` | Any | Supports `?status=&type=&projectId=&page=&limit=` |
| `GET` | `/api/jobs/:id` | Any | Job status & result |
| `POST` | `/api/jobs/:id/cancel` | `developer`, `devops`, `admin` | Cancels `queued` or `awaiting_approval` jobs |
| `GET` | `/api/jobs/:id/logs` | Any | Paginated redacted worker logs for a job |
| `GET` | `/api/logs` | Any | Global job logs (`?level=&jobId=&source=`) |
| `GET` | `/api/approvals` | Any | Supports `?status=pending` |
| `POST` | `/api/approvals/:id/approve` | `devops`, `admin` | `{ note? }` -> queues gated job |
| `POST` | `/api/approvals/:id/reject` | `devops`, `admin` | `{ note? }` -> rejects job & deployment/infra run |

## Infrastructure, Kubernetes & Jenkins

| Method | Path | Role | Notes |
|---|---|---|---|
| `GET` | `/api/infrastructure` | Any | Runs + Docker/Terraform/Ansible/Puppet/Helm inventory |
| `POST` | `/api/infrastructure/provision` | `developer`, `devops`, `admin` | Allowlisted `{ provider, action, environment, target?, options? }` |
| `GET` | `/api/infrastructure/:id` | Any | Run details |
| `GET` | `/api/kubernetes/overview` | Any | Optional `?namespace=` |
| `GET` | `/api/jenkins/jobs` | Any | Lists Jenkins jobs & auth state |
| `GET` | `/api/jenkins/jobs/:name/logs` | Any | Optional `?build=lastBuild` |
| `GET` | `/api/jenkins/jobs/:name/stages` | Any | Pipeline stage execution summary via Jenkins `wfapi` |

## Monitoring, Audit & Settings

| Method | Path | Role | Notes |
|---|---|---|---|
| `GET` | `/api/monitoring/overview` | Any | Aggregated DB stats + host & integration telemetry |
| `GET` | `/api/monitoring/metrics` | Any | Host CPU/Mem/Disk + `docker stats` + Prometheus targets/alerts + Grafana + Nagios |
| `GET` | `/api/monitoring/prometheus/query` | Any | Instant PromQL query (`?query=`) |
| `GET` | `/api/monitoring/health` | Any | Health matrix across DB, Docker, Prometheus, Grafana, Nagios, K8s, Jenkins |
| `GET` | `/api/audit` | Any | Paginated audit trail (`?action=&resourceType=`) |
| `GET` | `/api/settings/integrations` | Any | Live status of all configured DevOps tool integrations |
