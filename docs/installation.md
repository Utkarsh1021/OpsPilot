# OpsPilot Installation Guide

## Prerequisites

- **OS**: Linux / WSL2 Ubuntu 24.04 (or Docker host)
- **Runtime**: Node.js `>= 22`, npm `>= 10`
- **Containers**: Docker Engine + Docker Compose v2
- **Database**: PostgreSQL 16 (included in `docker-compose.yml` on port `5435`, separate from TaskFlow's port `5434`)
- **Optional Infrastructure CLIs**: `kubectl`, `terraform`, `ansible-playbook`, `puppet`, `helm`

## Option 1: Full Containerized Stack (Recommended)

1. Copy the root environment template and populate strong secrets:

```bash
cp .env.example .env
chmod 600 .env
```

2. Review `.env` and replace `OPSPILOT_DB_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `GRAFANA_ADMIN_PASSWORD`.
3. Validate the Compose configuration:

```bash
docker compose --env-file .env config
```

4. Build and start the platform services:

```bash
docker compose up -d --build
```

5. Access the services:
   - **Frontend Dashboard**: `http://127.0.0.1:5173`
   - **Platform API**: `http://127.0.0.1:4000/api/health`
   - **Prometheus**: `http://127.0.0.1:9090`
   - **Grafana**: `http://127.0.0.1:3000`

## Option 2: Local Development (API + Worker + Vite Frontend)

1. Start an isolated PostgreSQL 16 instance for OpsPilot on port `5435`:

```bash
docker compose up -d postgres
```

2. Configure API environment:

```bash
cp services/api/.env.example services/api/.env
chmod 600 services/api/.env
```

3. Install dependencies across engines, services, and frontend:

```bash
npm ci --prefix engine/project-config
npm ci --prefix services/api
npm ci --prefix services/worker
npm ci --prefix apps/frontend
```

4. Start the API, Background Worker, and Frontend in separate terminals:

```bash
npm --prefix services/api run dev
npm --prefix services/worker start
npm --prefix apps/frontend run dev
```

Database migrations in `database/migrations/` run automatically when `services/api/src/server.js` starts (unless `RUN_MIGRATIONS=false`).
