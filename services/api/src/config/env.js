const os = require('node:os');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const REPO_ROOT = path.resolve(__dirname, '../../../..');

function parseNumber(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getConfig() {
    return {
        nodeEnv: process.env.NODE_ENV || 'development',
        port: parseNumber(process.env.PORT, 4000),
        repoRoot: REPO_ROOT,
        corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3002,http://127.0.0.1:3002',
        db: {
            host: process.env.DB_HOST || '127.0.0.1',
            port: parseNumber(process.env.DB_PORT, 5435),
            database: process.env.DB_NAME || 'opspilot_platform',
            user: process.env.DB_USER || 'opspilot',
            password: process.env.DB_PASSWORD || ''
        },
        jwt: {
            secret: process.env.JWT_SECRET || (process.env.NODE_ENV === 'test' ? 'opspilot-test-jwt-secret' : ''),
            refreshSecret: process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || (process.env.NODE_ENV === 'test' ? 'opspilot-test-refresh-secret' : ''),
            accessExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
            refreshExpiresInDays: parseNumber(process.env.JWT_REFRESH_DAYS, 7)
        },
        auth: {
            allowSelfRegistration: process.env.ALLOW_SELF_REGISTRATION !== 'false',
            cookieSecure: process.env.COOKIE_SECURE === 'true'
        },
        rateLimit: {
            windowMs: parseNumber(process.env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
            max: parseNumber(process.env.RATE_LIMIT_MAX, 300)
        },
        integrations: {
            jenkinsUrl: process.env.JENKINS_URL || 'http://127.0.0.1:8080',
            jenkinsUser: process.env.JENKINS_USER || '',
            jenkinsToken: process.env.JENKINS_API_TOKEN || '',
            kubeconfig: process.env.KUBECONFIG || '',
            kubernetesNamespace: process.env.KUBERNETES_NAMESPACE || 'opspilot',
            prometheusUrl: process.env.PROMETHEUS_URL || 'http://127.0.0.1:9090',
            grafanaUrl: process.env.GRAFANA_URL || 'http://127.0.0.1:3000',
            nagiosUrl: process.env.NAGIOS_URL || 'http://127.0.0.1:8082/nagios4/',
            nagiosUser: process.env.NAGIOS_USER || '',
            nagiosPassword: process.env.NAGIOS_PASSWORD || ''
        },
        worker: {
            id: process.env.WORKER_ID || `worker-${os.hostname()}`,
            pollIntervalMs: parseNumber(process.env.WORKER_POLL_INTERVAL_MS, 1500),
            jobTimeoutMs: parseNumber(process.env.WORKER_JOB_TIMEOUT_MS, 10 * 60 * 1000),
            heartbeatIntervalMs: parseNumber(process.env.WORKER_HEARTBEAT_INTERVAL_MS, 10000),
            heartbeatStaleThresholdMs: parseNumber(process.env.WORKER_HEARTBEAT_STALE_MS, 30000),
            runEmbedded: process.env.EMBEDDED_WORKER === 'true'
        }
    };
}

module.exports = {
    getConfig,
    REPO_ROOT
};
