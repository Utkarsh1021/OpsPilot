const pool = require('./config/db');
const { getConfig } = require('./config/env');
const { createApp } = require('./app');
const { logger } = require('./utils/logger');
const { runMigrations } = require('../../../database/migrate');
const { startWorkerLoop, startHeartbeatLoop } = require('../../worker/src/worker');

async function startServer() {
    const config = getConfig();

    if (!config.jwt.secret || !config.jwt.refreshSecret) {
        logger.error('JWT_SECRET and JWT_REFRESH_SECRET must be set before starting OpsPilot API.');
        process.exit(1);
    }

    if (config.nodeEnv === 'production') {
        const weakPlaceholders = ['replace_with_', 'changeme', 'opspilot-test-'];
        const hasPlaceholder = [config.jwt.secret, config.jwt.refreshSecret, config.db.password]
            .some((val) => !val || weakPlaceholders.some((p) => String(val).startsWith(p)));
        if (hasPlaceholder) {
            logger.error('Production startup blocked: configure strong non-placeholder DB_PASSWORD, JWT_SECRET, and JWT_REFRESH_SECRET.');
            process.exit(1);
        }
    }

    if (process.env.RUN_MIGRATIONS !== 'false') {
        await runMigrations(pool, logger);
    }

    const app = createApp();
    const server = app.listen(config.port, () => {
        logger.info(`OpsPilot Platform API listening on port ${config.port}`, {
            nodeEnv: config.nodeEnv
        });
    });

    let stopWorker = null;
    let stopHeartbeat = null;
    if (config.worker.runEmbedded) {
        stopWorker = startWorkerLoop({ pool, logger, pollIntervalMs: config.worker.pollIntervalMs });
        stopHeartbeat = startHeartbeatLoop({
            pool,
            workerId: config.worker.id,
            intervalMs: config.worker.heartbeatIntervalMs,
            logger
        });
        logger.info('Embedded background worker started');
    }

    const shutdown = async (signal) => {
        logger.info(`Received ${signal}, shutting down OpsPilot Platform API...`);
        if (stopWorker) {
            await stopWorker();
        }
        if (stopHeartbeat) {
            await stopHeartbeat();
        }
        server.close(async () => {
            await pool.end();
            logger.info('OpsPilot Platform API closed cleanly.');
            process.exit(0);
        });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    return server;
}

if (require.main === module) {
    startServer().catch((error) => {
        logger.error('Failed to start OpsPilot Platform API', { error: error.message });
        process.exit(1);
    });
}

module.exports = { startServer };
