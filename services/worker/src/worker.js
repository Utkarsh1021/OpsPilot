const os = require('node:os');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../api/.env') });

const { Pool, Client } = require('pg');
const { getConfig } = require('../../api/src/config/env');
const { logger } = require('../../api/src/utils/logger');
const { redactSecrets } = require('../../api/src/utils/redact');
const { getDockerStatus, getContainerStats } = require('../../api/src/adapters/dockerAdapter');
const { getKubernetesOverview } = require('../../api/src/adapters/kubernetesAdapter');
const { getHelmStatus } = require('../../api/src/adapters/helmAdapter');
const { getJenkinsStatus } = require('../../api/src/adapters/jenkinsAdapter');
const { checkWorkerToolchain } = require('./toolchain');
const { processJob } = require('./jobHandlers');

const WORKER_SINGLETON_LOCK_KEY = 'opspilot_platform_worker_singleton';

async function claimNextJob(pool) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(
            `SELECT *
             FROM jobs
             WHERE status = 'queued'
             ORDER BY created_at ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1`
        );

        if (res.rows.length === 0) {
            await client.query('COMMIT');
            return null;
        }

        const job = res.rows[0];
        const updated = await client.query(
            `UPDATE jobs
             SET status = 'running',
                 started_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1
             RETURNING *`,
            [job.id]
        );
        await client.query('COMMIT');
        return updated.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function recoverStaleJobs(pool, customLogger = logger) {
    const res = await pool.query(
        `UPDATE jobs
         SET status = 'failed',
             error_message = 'Worker restarted while job was in running state.',
             completed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE status = 'running'
         RETURNING id, type`
    );
    for (const row of res.rows) {
        await pool.query(
            `UPDATE builds SET status = 'failed', error_message = 'Worker restarted during execution.', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status = 'running'`,
            [row.id]
        );
        await pool.query(
            `UPDATE deployments SET status = 'failed', error_message = 'Worker restarted during execution.', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status = 'running'`,
            [row.id]
        );
        await pool.query(
            `UPDATE infrastructure_runs SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status = 'running'`,
            [row.id]
        );
    }
    if (res.rows.length > 0) {
        customLogger.warn(`Recovered ${res.rows.length} stale running job(s) from previous worker session.`);
    }
    return res.rows.length;
}

function withTimeout(promise, timeoutMs, jobId) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return promise;
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error(`Job ${jobId} exceeded execution timeout of ${timeoutMs}ms.`));
        }, timeoutMs);
        promise.then(
            (val) => {
                clearTimeout(timer);
                resolve(val);
            },
            (err) => {
                clearTimeout(timer);
                reject(err);
            }
        );
    });
}

async function runOneCycle(pool, deps = {}, customLogger = logger, { jobTimeoutMs = 10 * 60 * 1000, cancelPollMs = 1500 } = {}) {
    const job = await claimNextJob(pool);
    if (!job) {
        return false;
    }

    const abortController = new AbortController();
    let cancelTimer = null;

    if (deps.watchCancellation !== false && typeof pool.query === 'function') {
        cancelTimer = setInterval(async () => {
            try {
                const statusRes = await pool.query('SELECT status FROM jobs WHERE id = $1', [job.id]);
                if (statusRes.rows?.[0]?.status === 'cancelled') {
                    abortController.abort();
                }
            } catch {
                // Ignore transient cancellation poll errors
            }
        }, cancelPollMs);
        if (typeof cancelTimer.unref === 'function') {
            cancelTimer.unref();
        }
    }

    try {
        const result = await withTimeout(
            processJob(pool, job, { ...deps, signal: abortController.signal }),
            jobTimeoutMs,
            job.id
        );
        if (abortController.signal.aborted) {
            return true;
        }
        await pool.query(
            `UPDATE jobs
             SET status = 'succeeded',
                 result = $1::jsonb,
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 AND status = 'running'`,
            [JSON.stringify(redactSecrets(result || {})), job.id]
        );
        return true;
    } catch (error) {
        if (abortController.signal.aborted || error.name === 'AbortError') {
            customLogger.warn('Background job cancelled during execution', { jobId: job.id, type: job.type });
            await pool.query("UPDATE builds SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'running')", [job.id]);
            await pool.query("UPDATE deployments SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'running')", [job.id]);
            await pool.query("UPDATE infrastructure_runs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'running')", [job.id]);
            await pool.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'warn', 'worker', 'Job execution aborted after cancellation request.')`,
                [job.id]
            );
            return true;
        }

        customLogger.error('Background job failed', {
            jobId: job.id,
            type: job.type,
            error: error.message
        });
        await pool.query(
            `UPDATE jobs
             SET status = 'failed',
                 error_message = $1,
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2 AND status = 'running'`,
            [redactSecrets(error.message), job.id]
        );
        return true;
    } finally {
        if (cancelTimer) {
            clearInterval(cancelTimer);
        }
    }
}

function startWorkerLoop({ pool, logger: customLogger = logger, pollIntervalMs = 1500, jobTimeoutMs = 10 * 60 * 1000, deps = {} }) {
    let stopped = false;
    let timer = null;
    let inFlight = null;

    const tick = async () => {
        if (stopped) return;
        try {
            inFlight = runOneCycle(pool, deps, customLogger, { jobTimeoutMs });
            const processed = await inFlight;
            inFlight = null;
            if (!stopped) {
                timer = setTimeout(tick, processed ? 100 : pollIntervalMs);
            }
        } catch (error) {
            inFlight = null;
            customLogger.error('Worker poll error', { error: error.message });
            if (!stopped) {
                timer = setTimeout(tick, pollIntervalMs);
            }
        }
    };

    timer = setTimeout(tick, 100);

    return async function stop() {
        stopped = true;
        if (timer) {
            clearTimeout(timer);
        }
        if (inFlight) {
            await inFlight;
        }
    };
}

/**
 * Collect Docker daemon status and container statistics via the worker's Docker adapter.
 */
async function collectDockerHeartbeat({
    getDockerStatusImpl = getDockerStatus,
    getContainerStatsImpl = getContainerStats,
    getKubernetesOverviewImpl = getKubernetesOverview,
    getHelmStatusImpl = getHelmStatus,
    getJenkinsStatusImpl = getJenkinsStatus,
    checkToolchainImpl = checkWorkerToolchain
} = {}) {
    let dockerStatus;
    try {
        dockerStatus = await getDockerStatusImpl();
    } catch (error) {
        dockerStatus = {
            available: false,
            error: error.message || 'Docker status check failed',
            runningContainers: 0,
            containers: []
        };
    }

    const dockerAvailable = Boolean(dockerStatus && dockerStatus.available);
    let containerStats = [];
    let statsError = null;

    if (dockerAvailable) {
        try {
            const statsResult = await getContainerStatsImpl();
            if (statsResult && statsResult.available) {
                containerStats = Array.isArray(statsResult.stats) ? statsResult.stats : [];
            } else if (statsResult?.error) {
                statsError = redactSecrets(statsResult.error);
            }
        } catch (error) {
            statsError = redactSecrets(error.message || 'Failed to collect container stats');
        }
    }

    const [kubernetesStatus, helmStatus, jenkinsStatus, toolchainStatus] = await Promise.all([
        Promise.resolve()
            .then(() => getKubernetesOverviewImpl())
            .catch((err) => ({
                configured: false,
                available: false,
                namespaces: [],
                deployments: [],
                pods: [],
                services: [],
                configMaps: [],
                secrets: [],
                error: redactSecrets(err.message || 'Kubernetes status check failed')
            })),
        Promise.resolve()
            .then(() => getHelmStatusImpl())
            .catch((err) => ({
                installed: false,
                available: false,
                error: redactSecrets(err.message || 'Helm status check failed')
            })),
        Promise.resolve()
            .then(() => getJenkinsStatusImpl())
            .catch((err) => ({
                configured: false,
                available: false,
                authenticated: false,
                jobs: [],
                error: redactSecrets(err.message || 'Jenkins status check failed')
            })),
        Promise.resolve()
            .then(() => checkToolchainImpl())
            .catch(() => ({}))
    ]);

    return {
        dockerAvailable,
        serverVersion: dockerAvailable ? (dockerStatus.serverVersion || null) : null,
        os: dockerAvailable ? (dockerStatus.os || null) : null,
        arch: dockerAvailable ? (dockerStatus.arch || null) : null,
        runningContainers: dockerAvailable
            ? (Number.isFinite(dockerStatus.runningContainers)
                ? dockerStatus.runningContainers
                : (Array.isArray(dockerStatus.containers) ? dockerStatus.containers.length : 0))
            : 0,
        containers: dockerAvailable && Array.isArray(dockerStatus.containers) ? dockerStatus.containers : [],
        containerStats,
        error: dockerAvailable
            ? statsError
            : redactSecrets(dockerStatus?.error || 'Docker daemon unavailable'),
        kubernetesStatus: redactSecrets(kubernetesStatus || {}),
        helmStatus: redactSecrets(helmStatus || {}),
        jenkinsStatus: redactSecrets(jenkinsStatus || {}),
        toolchainStatus: redactSecrets(toolchainStatus || {})
    };
}

/**
 * Acquire a PostgreSQL session-level advisory lock on a dedicated Client connection
 * so only one active worker instance processes jobs and publishes heartbeats.
 */
async function acquireWorkerSingletonLock(
    client,
    { lockKey = WORKER_SINGLETON_LOCK_KEY, logger: customLogger = logger } = {}
) {
    const res = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS acquired', [lockKey]);
    const acquired = Boolean(res.rows[0]?.acquired);
    if (!acquired) {
        customLogger.warn('Another OpsPilot worker instance already holds the singleton advisory lock.', { lockKey });
    }
    return acquired;
}

async function releaseWorkerSingletonLock(
    client,
    { lockKey = WORKER_SINGLETON_LOCK_KEY, logger: customLogger = logger } = {}
) {
    if (!client) return false;
    try {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
        return true;
    } catch (error) {
        customLogger.warn('Failed to release worker singleton advisory lock', {
            lockKey,
            error: redactSecrets(error.message)
        });
        return false;
    }
}

/**
 * Publish a single worker heartbeat and Docker/infra snapshot to PostgreSQL without crashing on errors.
 */
async function publishWorkerHeartbeat(
    pool,
    {
        workerId = `worker-${os.hostname()}`,
        hostname = os.hostname(),
        startedAt = new Date().toISOString(),
        deps = {},
        logger: customLogger = logger
    } = {}
) {
    try {
        const snapshot = await collectDockerHeartbeat({
            getDockerStatusImpl: deps.getDockerStatus || getDockerStatus,
            getContainerStatsImpl: deps.getContainerStats || getContainerStats,
            getKubernetesOverviewImpl: deps.getKubernetesOverview || getKubernetesOverview,
            getHelmStatusImpl: deps.getHelmStatus || getHelmStatus,
            getJenkinsStatusImpl: deps.getJenkinsStatus || getJenkinsStatus,
            checkToolchainImpl: deps.checkWorkerToolchain || checkWorkerToolchain
        });

        await pool.query(
            `INSERT INTO worker_heartbeats (
                worker_id, hostname, status, last_heartbeat_at,
                docker_available, docker_server_version, docker_os, docker_arch,
                running_containers, containers, container_stats, docker_error,
                kubernetes_status, helm_status, jenkins_status, toolchain_status,
                started_at, updated_at
             )
             VALUES ($1, $2, 'online', CURRENT_TIMESTAMP, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, CURRENT_TIMESTAMP)
             ON CONFLICT (worker_id) DO UPDATE SET
                hostname = EXCLUDED.hostname,
                status = 'online',
                last_heartbeat_at = CURRENT_TIMESTAMP,
                docker_available = EXCLUDED.docker_available,
                docker_server_version = EXCLUDED.docker_server_version,
                docker_os = EXCLUDED.docker_os,
                docker_arch = EXCLUDED.docker_arch,
                running_containers = EXCLUDED.running_containers,
                containers = EXCLUDED.containers,
                container_stats = EXCLUDED.container_stats,
                docker_error = EXCLUDED.docker_error,
                kubernetes_status = EXCLUDED.kubernetes_status,
                helm_status = EXCLUDED.helm_status,
                jenkins_status = EXCLUDED.jenkins_status,
                toolchain_status = EXCLUDED.toolchain_status,
                updated_at = CURRENT_TIMESTAMP`,
            [
                workerId,
                hostname,
                snapshot.dockerAvailable,
                snapshot.serverVersion,
                snapshot.os,
                snapshot.arch,
                snapshot.runningContainers,
                JSON.stringify(snapshot.containers),
                JSON.stringify(snapshot.containerStats),
                snapshot.error,
                JSON.stringify(snapshot.kubernetesStatus),
                JSON.stringify(snapshot.helmStatus),
                JSON.stringify(snapshot.jenkinsStatus),
                JSON.stringify(snapshot.toolchainStatus),
                startedAt
            ]
        );

        return { ok: true, workerId, ...snapshot };
    } catch (error) {
        customLogger.error('Failed to publish worker heartbeat', {
            workerId,
            error: redactSecrets(error.message)
        });
        return { ok: false, workerId, error: redactSecrets(error.message) };
    }
}

/**
 * Mark the worker as offline in PostgreSQL during graceful shutdown.
 */
async function markWorkerOffline(pool, workerId, customLogger = logger) {
    try {
        await pool.query(
            `UPDATE worker_heartbeats
             SET status = 'offline',
                 updated_at = CURRENT_TIMESTAMP
             WHERE worker_id = $1`,
            [workerId]
        );
        return true;
    } catch (error) {
        customLogger.error('Failed to mark worker offline', {
            workerId,
            error: redactSecrets(error.message)
        });
        return false;
    }
}

/**
 * Start the periodic worker heartbeat loop and return an async stop function.
 */
function startHeartbeatLoop({
    pool,
    workerId = `worker-${os.hostname()}`,
    hostname = os.hostname(),
    intervalMs = 10000,
    deps = {},
    logger: customLogger = logger
}) {
    let stopped = false;
    let timer = null;
    let inFlight = null;
    const startedAt = new Date().toISOString();

    const tick = async () => {
        if (stopped) return;
        try {
            inFlight = publishWorkerHeartbeat(pool, {
                workerId,
                hostname,
                startedAt,
                deps,
                logger: customLogger
            });
            await inFlight;
        } finally {
            inFlight = null;
            if (!stopped) {
                timer = setTimeout(tick, intervalMs);
            }
        }
    };

    timer = setTimeout(tick, 0);

    return async function stopHeartbeat() {
        stopped = true;
        if (timer) {
            clearTimeout(timer);
        }
        if (inFlight) {
            await inFlight;
        }
        await markWorkerOffline(pool, workerId, customLogger);
    };
}

if (require.main === module) {
    (async () => {
        const config = getConfig();
        const dbConfig = {
            host: config.db.host,
            port: config.db.port,
            database: config.db.database,
            user: config.db.user,
            password: config.db.password
        };
        const pool = new Pool({ ...dbConfig, max: 10 });
        const lockClient = new Client(dbConfig);

        let shuttingDown = false;
        let stop = null;
        let stopHeartbeat = null;

        const shutdown = async (signal) => {
            if (shuttingDown) return;
            shuttingDown = true;
            logger.info(`Worker received ${signal}, shutting down...`);
            if (stop) await stop();
            if (stopHeartbeat) await stopHeartbeat();
            await releaseWorkerSingletonLock(lockClient, { logger });
            await lockClient.end().catch(() => {});
            await pool.end().catch(() => {});
            process.exit(0);
        };

        lockClient.on('error', (err) => {
            logger.error('Worker singleton lock DB connection error', { error: redactSecrets(err.message) });
            shutdown('LOCK_CONNECTION_LOST').catch(() => process.exit(1));
        });

        await lockClient.connect();
        const acquired = await acquireWorkerSingletonLock(lockClient, { logger });
        if (!acquired) {
            await lockClient.end().catch(() => {});
            await pool.end().catch(() => {});
            process.exit(1);
        }

        await recoverStaleJobs(pool, logger).catch((err) => {
            logger.error('Failed to recover stale jobs', { error: err.message });
        });

        stop = startWorkerLoop({
            pool,
            logger,
            pollIntervalMs: config.worker.pollIntervalMs,
            jobTimeoutMs: config.worker.jobTimeoutMs
        });
        stopHeartbeat = startHeartbeatLoop({
            pool,
            workerId: config.worker.id,
            intervalMs: config.worker.heartbeatIntervalMs,
            logger
        });
        logger.info('OpsPilot Background Worker started', {
            workerId: config.worker.id,
            heartbeatIntervalMs: config.worker.heartbeatIntervalMs
        });

        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('SIGINT', () => shutdown('SIGINT'));
    })().catch((err) => {
        logger.error('Fatal worker startup error', { error: redactSecrets(err.message) });
        process.exit(1);
    });
}

module.exports = {
    WORKER_SINGLETON_LOCK_KEY,
    claimNextJob,
    recoverStaleJobs,
    runOneCycle,
    startWorkerLoop,
    collectDockerHeartbeat,
    acquireWorkerSingletonLock,
    releaseWorkerSingletonLock,
    publishWorkerHeartbeat,
    markWorkerOffline,
    startHeartbeatLoop
};
