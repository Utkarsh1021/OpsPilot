# OpsPilot Architecture

OpsPilot is a modular, self-service DevOps automation platform built around a separation between the public-facing control plane (React Dashboard + Express API), persistent PostgreSQL state, an isolated background execution worker, and reusable infrastructure/deployment engines.

## System Architecture Diagram

```mermaid
flowchart TB
    User["Developer / DevOps Engineer / Admin"] --> UI["React + TypeScript Dashboard (apps/frontend)"]
    UI -->|HTTPS / REST + JWT| API["OpsPilot Platform API (services/api)"]

    API -->|SQL / Transactions| DB[("PostgreSQL 16 (opspilot_platform)")]
    API -->|Enqueue Jobs & Approval Gates| DB
    API -->|Read-only Probes| Tools["Docker / K8s / Jenkins / Prom / Grafana / Nagios"]

    Worker["Dedicated Background Worker (services/worker)"] -->|FOR UPDATE SKIP LOCKED| DB
    Worker --> Engines["Automation Engines (engine/*)"]
    Worker --> Adapters["Infrastructure Adapters (services/api/src/adapters/*)"]

    Engines --> Docker["Docker Engine & Compose"]
    Adapters --> Terraform["Terraform"]
    Adapters --> Ansible["Ansible"]
    Adapters --> Puppet["Puppet"]
    Adapters --> K8s["Kubernetes (kubectl)"]
    Adapters --> Jenkins["Jenkins API"]
    Adapters --> Helm["Helm CLI (when installed)"]

    Prom["Prometheus"] -->|Scrape /metrics| API
    Grafana["Grafana"] -->|PromQL| Prom
    Nagios["Nagios Core"] -->|Service Checks| Jenkins
```

## Component Interaction Diagram

```mermaid
flowchart LR
    Frontend["apps/frontend (Vite + React + Tailwind)"] -->|/api/*| Router["services/api/src/routes/index.js"]
    Router --> AuthMW["middleware/auth.js (JWT + RBAC)"]
    AuthMW --> ValidateMW["middleware/validate.js (Zod)"]
    ValidateMW --> Controllers["services/api/src/controllers/*"]
    Controllers --> Discovery["services/projectDiscovery.js"]
    Controllers --> DB[("PostgreSQL")]
    Worker["services/worker/src/worker.js"] --> Handlers["services/worker/src/jobHandlers.js"]
    Handlers --> DockerAdapter["dockerAdapter.js"]
    DockerAdapter --> Lifecycle["engine/image-lifecycle"]
    DockerAdapter --> Orchestrator["engine/deployment/orchestrator"]
    DockerAdapter --> Rollback["engine/deployment/rollback"]
    Orchestrator --> Compose["engine/deployment/docker-compose"]
    Orchestrator --> Health["engine/deployment/health"]
    Lifecycle --> Build["engine/docker-build"]
    Lifecycle --> Images["engine/image-management"]
    Build --> Config["engine/project-config"]
```

## Core Architectural Boundaries

1. **Public API vs. Execution Worker**: HTTP endpoints in `services/api` validate requests, enforce RBAC, check approval gates, and persist queued jobs in PostgreSQL. Heavy and privileged operations (Docker builds, Compose deployments, rollbacks, Terraform/Ansible/Puppet runs) execute asynchronously inside `services/worker`.
2. **Configuration-Driven Engines**: `engine/project-config` validates application YAML files against `configs/schemas/project.schema.json` with path-traversal and symlink-escape protection before any build or deployment engine runs. Neither TaskFlow nor FastAPI Demo is hardcoded into the engines.
3. **Safe Subprocess Execution**: All CLI invocations across engines and adapters use `child_process.execFile` or `spawn` with `shell: false`, strict regex argument validation, and repository-boundary checks (`resolveInsideRepo`).
4. **Environment & Approval Isolation**: Production deployments and mutating infrastructure actions (`terraform:apply`, `terraform:destroy`, `ansible:execute`, `puppet:apply`, `kubernetes:rollback`, `helm:rollback`) automatically enter `awaiting_approval` until approved by a `devops` or `admin` user.
