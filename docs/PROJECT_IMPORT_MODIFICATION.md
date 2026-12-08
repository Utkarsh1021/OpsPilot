# OpsPilot Modification Log — Frontend GitHub Clone & Direct Application Code Import

## Overview

Previously, registering an application in OpsPilot required its source code and YAML configuration to already exist inside the server-side repository (`apps/` or `configs/projects/`). This modification enables any authenticated user (`developer`, `devops`, or `admin`) to onboard and manage applications directly from the OpsPilot web dashboard using either:

1. **GitHub Repository Cloning** (`https://github.com/<owner>/<repo>` with optional branch and monorepo subdirectory).
2. **Direct Application Code Import** (selecting a local project folder or files from the browser).

Imported applications continue to enforce OpsPilot's runtime and deployment validation rules:
- **Runtime:** Node.js (`npm`, with `package.json` + `package-lock.json`) **or** Python (`pip`, with `requirements.txt`).
- **Containerization:** `Dockerfile`.
- **Deployment Target (at least one):** `docker-compose.yml` / `compose.yaml`, Kubernetes manifests directory (`k8s/`, `kubernetes/`, `manifests/`, `deploy/k8s/`), or Ansible playbook + role (`ansible/playbook.yml` + `ansible/roles/<role>`).

---

## Process of Modification

### Step 1 — Shared Storage & Git Tooling for Containerized API + Worker
- **[services/api/Dockerfile](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/Dockerfile)**:
  - Installed `git` (`apk add --no-cache git`) so the API container can run shallow clones (`git clone --depth 1`) safely without shell interpolation.
  - Created `/app/apps/imported` with `node:node` ownership.
- **[docker-compose.yml](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/docker-compose.yml)**:
  - Added named volume `opspilot_imported_projects` mounted at `/app/apps/imported` in **both** `api` and `worker` containers so applications imported via the API are immediately accessible to the background worker for Docker builds and deployments.
- **[.gitignore](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/.gitignore)**:
  - Added `apps/imported/` so runtime-imported applications do not pollute Git status during local development.

### Step 2 — Import Service & Enhanced Discovery
- **[services/api/src/services/projectImport.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/services/projectImport.js)**:
  - `validateGithubUrl()`: Restricts clones strictly to `https://github.com/<owner>/<repo>[.git]` (blocks non-HTTPS schemes, credentials in URLs, query strings, and non-GitHub hosts).
  - `validateBranchName()`: Validates branch names against safe Git ref patterns and rejects `..` or leading `-` flags.
  - `importFromGithub()`: Clones into an isolated temporary directory (`execFile('git', [...], { shell: false })`), resolves optional `subdirectory` within the clone boundary, rejects symlinks, excludes `.git/` and `node_modules/`, and copies files into `apps/imported/<slug>`.
  - `importFromFiles()`: Accepts `{ path, contentBase64 }[]` (up to 500 files / 20 MB decoded), normalizes relative paths, rejects path traversal (`..`), and writes files strictly inside `apps/imported/<slug>`.
- **[services/api/src/services/projectDiscovery.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/services/projectDiscovery.js)**:
  - Extended auto-discovery beyond Docker Compose to also detect **Kubernetes manifest directories** (`k8s`, `kubernetes`, `manifests`, `deploy/k8s`) and **Ansible playbooks + roles** (`ansible/playbook.yml` + `ansible/roles/<role>`), populating `suggestedConfig.spec.deployment` accordingly.

### Step 3 — Import API Endpoint & Validation Rollback
- **[services/api/src/app.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/app.js)**:
  - Kept the default `1mb` JSON limit for all endpoints while enabling a `25mb` JSON parser specifically on `/api/projects/import` for browser-based code uploads.
- **[services/api/src/controllers/projectController.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/controllers/projectController.js)** & **[services/api/src/routes/index.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/src/routes/index.js)**:
  - Added `POST /api/projects/import` (`importProjectSchema` + `importProject`) protected by `authenticate` and `requireRole('developer', 'devops', 'admin')`.
  - Extracted shared `persistProjectRecord()` helper used by both `registerProject` and `importProject`.
  - Checks for duplicate project slugs (`409 PROJECT_EXISTS`) before importing, runs `detectProjectFromSource()` and `validateProjectConfig()`, and automatically cleans up `apps/imported/<slug>` and `configs/projects/<slug>.yaml` if validation fails (`400 INVALID_PROJECT_CONFIG` with structured `details`).

### Step 4 — Frontend UI Update (`ProjectsPage.tsx`)
- **[apps/frontend/src/pages/ProjectsPage.tsx](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/apps/frontend/src/pages/ProjectsPage.tsx)**:
  - Added **Clone from GitHub** (`github` mode) with inputs for HTTPS repository URL, optional branch, optional monorepo subdirectory, optional project name, custom slug, and description.
  - Added **Import App Code** (`files` mode) with **Choose Folder** (`webkitdirectory`) and **Choose Files** pickers, automatic exclusion of `node_modules/`, `.git/`, `__pycache__/`, `.venv/`, and `dist/`, and a live **Pre-Flight Readiness Check** showing detected runtime, `Dockerfile`, and deployment target before submission.
  - Added structured validation error display (`importErrorDetails`) so missing required files are surfaced directly in the UI.
  - Retained **Auto-Discover from Repo** (`source` mode) and **From Config YAML** (`config` mode).

### Step 5 — Testing & Verification
- **[services/api/tests/project-import.test.js](file:///wsl.localhost/Ubuntu-24.04/home/utkarsh/projects/OpsPilot/services/api/tests/project-import.test.js)**:
  - Added unit and API tests covering GitHub URL/branch validation, path traversal protection, Kubernetes manifest discovery, incomplete app rejection (`400 INVALID_PROJECT_CONFIG`), and valid Node.js app import (`201`).
- Verified API test suite (`services/api/tests/*.test.js`), frontend TypeScript compilation + Vite production build (`tsc -b && vite build`), and Docker Compose configuration validation (`docker compose config -q`).
