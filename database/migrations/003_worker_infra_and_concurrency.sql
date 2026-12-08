-- OpsPilot Platform Database Schema (PostgreSQL 16)
-- Migration 003: Worker-published Kubernetes/Helm/toolchain telemetry and DB-level deploy/rollback concurrency lock

ALTER TABLE worker_heartbeats
    ADD COLUMN IF NOT EXISTS kubernetes_status JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS helm_status JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS toolchain_status JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Safely mark any older duplicate active deploy/rollback jobs as failed before enforcing uniqueness
WITH ranked_active AS (
    SELECT id,
           ROW_NUMBER() OVER (
               PARTITION BY project_id, environment_id
               ORDER BY created_at DESC, id DESC
           ) AS rn
    FROM jobs
    WHERE type IN ('deploy', 'rollback')
      AND status IN ('queued', 'running')
      AND project_id IS NOT NULL
      AND environment_id IS NOT NULL
)
UPDATE jobs
SET status = 'failed',
    error_message = COALESCE(error_message, 'Superseded by newer active deployment job during migration.'),
    completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
    updated_at = CURRENT_TIMESTAMP
WHERE id IN (SELECT id FROM ranked_active WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_unique_active_deploy_rollback
    ON jobs (project_id, environment_id)
    WHERE type IN ('deploy', 'rollback')
      AND status IN ('queued', 'running')
      AND project_id IS NOT NULL
      AND environment_id IS NOT NULL;
