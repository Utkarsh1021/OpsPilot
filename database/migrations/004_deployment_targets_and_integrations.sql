-- OpsPilot Platform Database Schema (PostgreSQL 16)
-- Migration 004: Per-project deployment targets and worker Jenkins integration telemetry

ALTER TABLE projects
    ADD COLUMN IF NOT EXISTS deployment_target VARCHAR(32) NOT NULL DEFAULT 'compose'
        CHECK (deployment_target IN ('compose', 'kubernetes'));

ALTER TABLE deployments
    ADD COLUMN IF NOT EXISTS deployment_target VARCHAR(32) NOT NULL DEFAULT 'compose'
        CHECK (deployment_target IN ('compose', 'kubernetes'));

ALTER TABLE worker_heartbeats
    ADD COLUMN IF NOT EXISTS jenkins_status JSONB NOT NULL DEFAULT '{}'::jsonb;
