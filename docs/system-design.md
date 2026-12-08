# OpsPilot System Design

## Deployment Data-Flow Diagram

```mermaid
flowchart LR
    Req["POST /api/projects/:id/deploy"] --> LockCheck{"Active deploy/rollback job?"}
    LockCheck -->|Yes| Conflict["409 DEPLOYMENT_IN_PROGRESS"]
    LockCheck -->|No| EnvGate{"requires_approval?"}
    EnvGate -->|Yes| Approval["Create approval_requests + awaiting_approval job"]
    Approval -->|Approved by devops/admin| Queue["Job status -> queued"]
    EnvGate -->|No| Queue
    Queue --> Worker["Worker claims job (SKIP LOCKED)"]
    Worker --> Tx["runDeploymentTransaction()"]
    Tx --> Img["Build & Inspect Versioned Image"]
    Img --> Cmp["Validate Compose Config"]
    Cmp --> Prev["Discover Previous Running Image"]
    Prev --> Up["docker compose up -d"]
    Up --> Health["HTTP Health Verification"]
    Health -->|Healthy| Success["Commit release status = success"]
    Health -->|Unhealthy| RB["Trigger Automatic Rollback"]
```

## Rollback Sequence Diagram

```mermaid
sequenceDiagram
    participant W as Background Worker
    participant Tx as Deployment Orchestrator
    participant Disc as Previous Image Discovery
    participant Cmp as Compose Deployment
    participant HV as Health Verifier
    participant RB as Rollback Manager
    participant DB as PostgreSQL

    W->>Tx: runDeploymentTransaction(configPath, tag, env, baseUrl)
    Tx->>Disc: discoverPreviousImage()
    Disc-->>Tx: opspilot-fastapi-demo:v1 (sha256:...)
    Tx->>Cmp: deployCompose(v2)
    Cmp->>HV: verifyHealth(baseUrl, endpoints)
    HV-->>Cmp: unhealthy (timeout / 5xx)
    Cmp-->>Tx: status = failed (stage = health)
    Tx->>RB: executeRollback(previousImage = v1)
    RB->>Cmp: deployCompose(v1)
    Cmp->>HV: verifyHealth(baseUrl, endpoints)
    HV-->>RB: healthy (HTTP 200)
    RB-->>Tx: outcome = rolled_back
    Tx-->>W: status = rolled_back + rollback summary
    W->>DB: UPDATE deployments + INSERT INTO rollbacks + job_logs
```

## CI/CD Pipeline Diagram (`Jenkinsfile.validation` & `Jenkinsfile`)

```mermaid
flowchart LR
    Checkout["1. Checkout & Structure Check"] --> Config["2. Project Config Tests & YAML Validation"]
    Config --> Engines["3. Engine Suites (Build/Image/Health/Compose/Rollback/Orchestrator)"]
    Engines --> Backend["4. API & Worker npm audit + Unit Tests"]
    Backend --> Frontend["5. Frontend TypeScript Lint + Vite Build"]
    Frontend --> Manifests["6. Compose & Kustomize Validation"]
```

## Database ER Diagram (`database/migrations/001_initial_schema.sql`)

```mermaid
erDiagram
    USERS ||--o{ REFRESH_TOKENS : owns
    USERS ||--o{ PROJECTS : creates
    USERS ||--o{ AUDIT_LOGS : triggers
    PROJECTS ||--|{ ENVIRONMENTS : configures
    PROJECTS ||--o{ BUILDS : produces
    PROJECTS ||--o{ DEPLOYMENTS : targets
    PROJECTS ||--o{ JOBS : owns
    ENVIRONMENTS ||--o{ DEPLOYMENTS : hosts
    JOBS ||--o{ JOB_LOGS : emits
    JOBS ||--o| APPROVAL_REQUESTS : gated_by
    JOBS ||--o| BUILDS : executes
    JOBS ||--o| DEPLOYMENTS : executes
    JOBS ||--o| INFRASTRUCTURE_RUNS : executes
    DEPLOYMENTS ||--o{ ROLLBACKS : recovers_via
```

## Job State Machine

Background jobs transition through deterministic states in PostgreSQL:

`awaiting_approval` -> (`rejected` | `queued`) -> `running` -> (`succeeded` | `failed` | `cancelled`)

Worker claiming uses `SELECT ... FOR UPDATE SKIP LOCKED` inside a database transaction so multiple worker replicas never double-claim the same job. Stale `running` jobs from an interrupted worker process are recovered on startup via `recoverStaleJobs()`.
