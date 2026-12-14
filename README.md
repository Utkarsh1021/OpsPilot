# OpsPilot

**Centralized DevOps Automation, CI/CD, Release Orchestration & Observability Platform**

OpsPilot is a self-service DevOps control plane built around a React/TypeScript dashboard, an Express 5 + PostgreSQL 16 API, an asynchronous background execution worker, and modular automation engines—alongside the reference **TaskFlow** (`apps/backend-node`) and **FastAPI Demo** (`apps/fastapi-demo`) applications.

> **Environment scope:** Verified locally on Windows 11 + WSL2 (Ubuntu 24.04) + Docker Desktop (with Docker Desktop Kubernetes). Compose, Kubernetes/Kustomize, Helm, Terraform, Ansible, and Puppet assets are structured for both local lab execution and VM/cluster deployment.

---

## Documentation Index

- [Architecture](docs/architecture.md) & [System Design](docs/system-design.md)
- [API Reference](docs/api-reference.md)
- [Installation Guide](docs/installation.md) & [Deployment Guide](docs/deployment.md)
- [Security](docs/security.md) & [Monitoring](docs/monitoring.md)
- [User Guide](docs/user-guide.md), [Development Guide](docs/development-guide.md) & [Troubleshooting](docs/troubleshooting.md)
- [Project Progress Log](docs/PROJECT_PROGRESS.md)

---

## Architecture

```mermaid
flowchart LR
    UI["Control Plane UI<br/>(React + Vite + TS)"] --> API["Platform API<br/>(Express 5 + JWT/RBAC)"]
    API --> DB[("PostgreSQL 16<br/>Jobs, Releases, Audit")]
    DB -->|"FOR UPDATE SKIP LOCKED"| Worker["Background Worker<br/>(Docker / K8s / IaC)"]

    Worker --> Compose["Docker Compose<br/>(Transactional Deploy & Rollback)"]
    Worker --> K8s["Docker Desktop Kubernetes<br/>(opspilot-worker RBAC + TLS)"]
    Worker --> IaC["Terraform / Ansible / Puppet / Helm"]
    API --> Jenkins["Jenkins CI/CD<br/>(Trigger, Stages, Logs, Status)"]

    API --> Prom["Prometheus"]
    Prom --> Grafana["Grafana"]
    API --> Nagios["Nagios Core 4.5.12<br/>(Optional --profile nagios)"]
    Worker --> Nagios
```

### Core Platform Layers

| Layer | Location | Purpose |
|---|---|---|
| **Control Plane UI** | `apps/frontend/` | React 19 + TypeScript + Vite + Tailwind CSS dashboard for projects, builds, deployments, rollbacks, approvals, infrastructure runs, Kubernetes, monitoring, logs, audit, and RBAC |
| **Platform API** | `services/api/` | Express 5 REST API with JWT + HttpOnly refresh cookies, RBAC (`viewer`, `developer`, `devops`, `admin`), Zod validation, rate limiting, and `/metrics` exposition |
| **Background Worker** | `services/worker/` | Singleton advisory-locked worker polling PostgreSQL jobs (`build`, `deploy`, `rollback`, `infra_*`, `image_list`, `image_cleanup`) and publishing heartbeats |
| **Database** | `database/migrations/` | PostgreSQL 16 schema and incremental migrations (`001` through `004`) |
| **Automation Engines** | `engine/` | `project-config` (Ajv schema validator), `docker-build`, `image-management`, `image-lifecycle`, `deployment/health`, `deployment/docker-compose`, `deployment/rollback`, `deployment/orchestrator` |
| **Infrastructure & Monitoring** | `infrastructure/` | Terraform, Ansible, Puppet, Kubernetes/Kustomize, Helm chart, Prometheus, Grafana, and Dockerized Nagios Core |
| **Reference Apps** | `apps/backend-node/`, `apps/fastapi-demo/` | Reference Node.js (TaskFlow) and Python (FastAPI) applications |

---

## Key Capabilities

- **Project Onboarding & Auto-Discovery**: Import from GitHub or local files (`POST /api/projects/import`, `POST /api/projects/discover`). Automatically detects Node.js, Python, Java, Dockerfiles, Compose files, Kubernetes manifests, Ansible assets, and `Jenkinsfile`s, validating against `configs/schemas/project.schema.json`.
- **Per-Project Deployment Targets**: Switch each project manually between **Docker Compose** and **Kubernetes** (`PUT /api/projects/:id`) without deleting existing deployments. Both targets preserve deployment history, logs, and rollback workflows.
- **Least-Privilege Kubernetes Integration**: Connects the worker to Docker Desktop Kubernetes using a dedicated `opspilot-worker` ServiceAccount (`infrastructure/kubernetes/opspilot-platform/worker-rbac.yaml`) with read-only cluster visibility, namespace-scoped deploy permissions (`opspilot`), and TLS-verified kubeconfig (`.opspilot/kubeconfig`).
- **Jenkins CI/CD Integration**: Supports pipeline triggering, queue-to-build resolution, stage inspection (`wfapi`), console logs, and build-status tracking (`OpsPilot-CI-CD`, `OpsPilot-Feature-Validation`) via configurable `JENKINS_URL`, `JENKINS_USER`, and `JENKINS_API_TOKEN`.
- **Dynamic Dashboard Integration Status**: Evaluates `Connected`, `Not Required`, `Not Configured`, and `Unavailable` per project or platform-wide based on project configuration, detected technologies, selected deployment target, and live adapter health checks.
- **Observability Stack (Prometheus, Grafana & Optional Nagios Core)**:
  - **Prometheus + Grafana**: Primary metrics scraping, PromQL queries, and dashboards.
  - **Nagios Core (`--profile nagios`)**: Optional Dockerized Nagios Core 4.5.12 (`http://nagios:8080/`) on `opspilot_platform_net` with authenticated read-only CGI (`statusjson.cgi` / `archivejson.cgi`), host/service state breakdown (`OK`, `WARNING`, `CRITICAL`, `UNKNOWN`), active alerts, 24h alert/recovery history, and safeguarded post-deployment checks (automatic remediation disabled by default).

---

## Repository Layout

```text
OpsPilot/
├── apps/
│   ├── backend-node/            # Reference TaskFlow Node.js + Express API
│   ├── fastapi-demo/            # Reference FastAPI Python service
│   └── frontend/                # React + TypeScript + Vite Control Plane UI
├── configs/
│   ├── projects/                # Declarative project YAML configs (taskflow.yaml, fastapi-demo.yaml)
│   └── schemas/                 # JSON Schema (project.schema.json)
├── database/
│   ├── migrate.js               # Idempotent SQL migration runner
│   └── migrations/              # 001_initial_schema.sql .. 004_deployment_targets_and_integrations.sql
├── docs/                        # Architecture, API reference, guides, security, monitoring
├── engine/                      # Modular build, health, compose, rollback, and config engines
├── infrastructure/
│   ├── ansible/                 # Playbooks & roles (setup, docker, taskflow, nagios, puppet)
│   ├── helm/opspilot/           # Helm chart
│   ├── kubernetes/              # Kustomize manifests (opspilot-platform, taskflow, monitoring)
│   ├── monitoring/              # Prometheus, Grafana provisioning/dashboards, Dockerized Nagios
│   ├── puppet/                  # Puppet manifests & modules
│   └── terraform/docker-lab/    # Local Docker Terraform workspace
├── scripts/                     # DB backup/restore & K8s worker kubeconfig setup scripts
├── services/
│   ├── api/                     # Centralized Control Plane API, adapters, controllers, tests
│   └── worker/                  # Background job worker, toolchain checks, tests
├── tests/                       # Integration & E2E test suites
├── docker-compose.yml           # Full local platform stack (+ optional nagios profile)
├── docker-compose.prod.yml      # Production Compose overrides
├── Jenkinsfile                  # CI/CD pipeline
└── Jenkinsfile.validation       # Platform validation pipeline
```

---

## Quick Start

### 1. Prerequisites

- Docker Desktop (with Docker Compose v2; enable Docker Desktop Kubernetes for Kubernetes deployments)
- Node.js 22+ and npm
- Optional: `kubectl`, `terraform`, `ansible`, `puppet` (also pre-installed inside `services/worker/Dockerfile`)

### 2. Configure Environment

```bash
cp .env.example .env
chmod 600 .env
```

Set strong values in `.env` for:
- `OPSPILOT_DB_PASSWORD`
- `JWT_SECRET` and `JWT_REFRESH_SECRET`
- `GRAFANA_ADMIN_PASSWORD`
- Optional integrations:
  - **Jenkins**: `JENKINS_URL`, `JENKINS_USER`, `JENKINS_API_TOKEN`
  - **Nagios Core**: `NAGIOS_URL=http://nagios:8080/`, `NAGIOS_USER=opspilot_ro`, `NAGIOS_PASSWORD`

### 3. (Optional) Configure Least-Privilege Kubernetes Worker Access

Apply the `opspilot-worker` RBAC manifest and generate the TLS-verified `.opspilot/kubeconfig`:

```bash
# Linux / WSL
./scripts/setup-k8s-worker-kubeconfig.sh
```

```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File scripts/setup-k8s-worker-kubeconfig.ps1
```

### 4. Start the Platform Stack

```bash
# Core stack (PostgreSQL, API, Worker, Frontend, Prometheus, Grafana)
docker compose up -d --build

# Core stack + optional Dockerized Nagios Core
docker compose --profile nagios up -d --build
```

Run database migrations if starting from a fresh database:

```bash
docker compose exec api node /app/database/migrate.js
```

Access the Control Plane UI at `http://localhost:5173`, API at `http://localhost:4000`, Prometheus at `http://localhost:9090`, and Grafana at `http://localhost:3000`.

---

## Testing & Verification

```bash
# Project config schema & validation tests
npm test --prefix engine/project-config

# Platform API tests (adapters, auth, RBAC, monitoring, Nagios, integration status)
npm test --prefix services/api

# Background worker tests (jobs, heartbeats, locks, toolchain)
npm test --prefix services/worker

# Frontend unit tests, TypeScript check & production build
node --experimental-strip-types --test apps/frontend/tests/*.test.mjs
npm run lint --prefix apps/frontend
npm run build --prefix apps/frontend

# Docker Compose configuration validation
docker compose --env-file .env.example config --quiet
docker compose --env-file .env.example --profile nagios config --quiet
```

---

## Security & Operational Notes

- **Secrets Hygiene**: `.env`, `.env.*` (except `.env.example`), and `.opspilot/` (including `.opspilot/kubeconfig`) are git-ignored. Never commit credentials, tokens, or kubeconfig files.
- **Kubernetes Least Privilege**: The worker uses a dedicated ServiceAccount (`opspilot-worker`) with `ClusterRole` read-only access and `Role` write access restricted to the `opspilot` namespace, with full TLS certificate verification (`tls-server-name: desktop-control-plane`). System namespaces (`kube-system`, `kube-public`, `kube-node-lease`, `default`, `opspilot-monitoring`) are protected against automated mutations.
- **Nagios Read-Only Isolation**: Dockerized Nagios Core exposes no public host ports, requires Basic Auth (`NAGIOS_USER`/`NAGIOS_PASSWORD`), strips command permissions in `cgi.cfg`, and blocks `/cgi-bin/cmd.cgi` at Apache (`HTTP 403`). Automatic post-deployment remediation is disabled by default.
- **Approval Gates**: Production deployments and mutating infrastructure actions (`terraform:apply/destroy`, `ansible:execute`, `puppet:apply`, `kubernetes:rollback/apply_workload`, `helm:*`) require `devops` or `admin` approval.

---

## Known Limitations

- **WSL Jenkins Host Networking**: When Jenkins runs as a WSL service bound only to loopback (`localhost:8080`), Docker containers using `http://host.docker.internal:8080` cannot reach it without host-to-WSL forwarding or migrating Jenkins into `opspilot_platform_net` (`JENKINS_URL=http://jenkins:8080`). The dashboard accurately reflects this as `Unavailable` when configured and unreachable.
- **Local Cluster Scope**: The Kubernetes worker setup script targets Docker Desktop's local control plane; remote clusters should use a registry-backed image workflow and dedicated cluster kubeconfig.

---

## Author

**Utkarsh** — B.Tech, Computer Science and Engineering  
*OpsPilot — Automate infrastructure. Deliver reliably. Observe continuously.*
