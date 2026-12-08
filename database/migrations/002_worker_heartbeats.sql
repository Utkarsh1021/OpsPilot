-- OpsPilot Platform Database Schema (PostgreSQL 16)
-- Migration 002: Worker heartbeats and Docker monitoring state published by the background worker

CREATE TABLE IF NOT EXISTS worker_heartbeats (
    worker_id VARCHAR(128) PRIMARY KEY,
    hostname VARCHAR(255),
    status VARCHAR(32) NOT NULL DEFAULT 'online'
        CHECK (status IN ('online', 'offline')),
    last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    docker_available BOOLEAN NOT NULL DEFAULT FALSE,
    docker_server_version VARCHAR(64),
    docker_os VARCHAR(64),
    docker_arch VARCHAR(64),
    running_containers INTEGER NOT NULL DEFAULT 0,
    containers JSONB NOT NULL DEFAULT '[]'::jsonb,
    container_stats JSONB NOT NULL DEFAULT '[]'::jsonb,
    docker_error TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_last_heartbeat
    ON worker_heartbeats(last_heartbeat_at DESC);
