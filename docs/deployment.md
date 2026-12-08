# OpsPilot Deployment Guide

## Infrastructure Architecture Diagram

```mermaid
flowchart TB
    subgraph Host["Cloud VM or Local Docker Host"]
        FE["opspilot-platform-frontend (Nginx :5173 -> :8080)"]
        API["opspilot-platform-api (Node.js :4000)"]
        Worker["opspilot-platform-worker (Docker CLI + Engines)"]
        PG[("opspilot-platform-postgres (:5435)")]
        Prom["Prometheus (:9090)"]
        Graf["Grafana (:3000)"]
    end

    FE -->|/api/*| API
    API --> PG
    Worker --> PG
    Worker -->|/var/run/docker.sock| DockerDaemon["Host Docker Daemon"]
    Prom -->|/metrics| API
    Graf --> Prom
```

## Local & Cloud VM Compose Deployment

1. Provision a Linux VM (minimum 2 vCPU, 2-4 GB RAM; compatible with low-cost / free-tier cloud VMs such as Oracle Cloud Always Free Ampere/VM or AWS/GCP small instances when running without heavy local Kubernetes).
2. Install Docker Engine and Docker Compose v2.
3. Configure `.env` from `.env.example` (never commit `.env`):
   - Set `CORS_ORIGIN` to your VM's public origin (`https://opspilot.example.com`).
   - Place a TLS-terminating reverse proxy (e.g., Caddy or Nginx + Certbot) in front of `127.0.0.1:5173` if exposing over the public internet.
4. Start the platform:

```bash
docker compose up -d --build
```

## Database Backup & Restore

- **Backup**:

```bash
./scripts/backup-db.sh ./backups
```

- **Restore**:

```bash
./scripts/restore-db.sh ./backups/opspilot_platform_<timestamp>.sql.gz
```

> [!WARNING]
> Never run `docker compose down -v` in production, as `-v` removes persistent PostgreSQL, Prometheus, and Grafana volumes.

## Multi-Environment Deployment Policies

Environment templates live in `configs/environments/`:

- `development.yaml`: Immediate deployment without manual approval.
- `staging.yaml`: Immediate deployment with extended health verification attempts.
- `production.yaml`: Enforces `requires_approval: true`; deployments and rollbacks enter `awaiting_approval` until approved by `devops` or `admin`.

## Optional Kubernetes & Helm Deployment

For future multi-node cluster scalability:

- **Kustomize**: `infrastructure/kubernetes/opspilot-platform/` (requires creating `opspilot-platform-credentials` Secret in namespace `opspilot-platform`).
- **Helm Chart**: `infrastructure/helm/opspilot/` (validated structure; requires `helm` CLI on target host).
- **Existing TaskFlow Cluster**: `infrastructure/kubernetes/taskflow/` remains preserved in namespace `opspilot`.
