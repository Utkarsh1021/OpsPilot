const defaultPool = require('../config/db');
const { getConfig } = require('../config/env');
const { redactSecrets } = require('../utils/redact');

function emptyKubernetesStatus(error) {
    return {
        configured: false,
        available: false,
        namespaces: [],
        deployments: [],
        pods: [],
        services: [],
        configMaps: [],
        secrets: [],
        error
    };
}

function emptyJenkinsStatus(error) {
    return {
        configured: false,
        available: false,
        authenticated: false,
        url: null,
        jobs: [],
        error
    };
}

function emptyHelmStatus(error) {
    return {
        installed: false,
        available: false,
        version: null,
        releases: [],
        error
    };
}

/**
 * Read the latest background worker heartbeat and Docker/Kubernetes/Helm/toolchain snapshot from PostgreSQL.
 * Treats missing, offline, or stale heartbeats as offline and never reports stale state as connected.
 */
async function getWorkerDockerStatus({
    pool = defaultPool,
    staleThresholdMs = getConfig().worker.heartbeatStaleThresholdMs,
    now = Date.now()
} = {}) {
    let row = null;
    try {
        const res = await pool.query(
            `SELECT worker_id, hostname, status, last_heartbeat_at,
                    docker_available, docker_server_version, docker_os, docker_arch,
                    running_containers, containers, container_stats, docker_error,
                    kubernetes_status, helm_status, jenkins_status, toolchain_status,
                    started_at, updated_at
             FROM worker_heartbeats
             ORDER BY last_heartbeat_at DESC
             LIMIT 1`
        );
        row = res.rows[0] || null;
    } catch (error) {
        const errMsg = redactSecrets(error.message || 'Failed to query worker heartbeat status.');
        return {
            worker: {
                available: false,
                status: 'offline',
                stale: false,
                workerId: null,
                hostname: null,
                lastHeartbeatAt: null,
                error: errMsg
            },
            docker: {
                available: false,
                serverVersion: null,
                os: null,
                arch: null,
                runningContainers: 0,
                containers: [],
                error: errMsg
            },
            containers: {
                available: false,
                stats: [],
                error: errMsg
            },
            kubernetes: emptyKubernetesStatus(errMsg),
            helm: emptyHelmStatus(errMsg),
            jenkins: emptyJenkinsStatus(errMsg),
            toolchain: {}
        };
    }

    if (!row) {
        const msg = 'Background worker is offline (no heartbeat recorded).';
        return {
            worker: {
                available: false,
                status: 'offline',
                stale: false,
                workerId: null,
                hostname: null,
                lastHeartbeatAt: null,
                error: msg
            },
            docker: {
                available: false,
                serverVersion: null,
                os: null,
                arch: null,
                runningContainers: 0,
                containers: [],
                error: msg
            },
            containers: {
                available: false,
                stats: [],
                error: msg
            },
            kubernetes: emptyKubernetesStatus(msg),
            helm: emptyHelmStatus(msg),
            jenkins: emptyJenkinsStatus(msg),
            toolchain: {}
        };
    }

    const lastHeartbeatMs = row.last_heartbeat_at ? new Date(row.last_heartbeat_at).getTime() : 0;
    const isStale = !Number.isFinite(lastHeartbeatMs) || (now - lastHeartbeatMs) > staleThresholdMs;
    const isWorkerOnline = row.status === 'online' && !isStale;
    const lastHeartbeatIso = row.last_heartbeat_at ? new Date(row.last_heartbeat_at).toISOString() : null;

    if (!isWorkerOnline) {
        const reason = row.status === 'offline'
            ? 'Background worker is offline.'
            : 'Background worker heartbeat is stale.';
        return {
            worker: {
                available: false,
                status: 'offline',
                stale: row.status === 'online' && isStale,
                workerId: row.worker_id,
                hostname: row.hostname || null,
                lastHeartbeatAt: lastHeartbeatIso,
                error: reason
            },
            docker: {
                available: false,
                serverVersion: null,
                os: null,
                arch: null,
                runningContainers: 0,
                containers: [],
                error: `${reason} Docker status unavailable.`
            },
            containers: {
                available: false,
                stats: [],
                error: `${reason} Container stats unavailable.`
            },
            kubernetes: emptyKubernetesStatus(`${reason} Kubernetes status unavailable.`),
            helm: emptyHelmStatus(`${reason} Helm status unavailable.`),
            jenkins: emptyJenkinsStatus(`${reason} Jenkins status unavailable.`),
            toolchain: {}
        };
    }

    const dockerAvailable = Boolean(row.docker_available);
    const sanitizedDockerError = row.docker_error ? redactSecrets(row.docker_error) : null;
    const statsList = Array.isArray(row.container_stats) ? row.container_stats : [];
    const containerList = Array.isArray(row.containers) ? row.containers : [];

    const rawK8s = row.kubernetes_status && typeof row.kubernetes_status === 'object' ? row.kubernetes_status : {};
    const kubernetes = {
        configured: rawK8s.configured !== false,
        available: Boolean(rawK8s.available),
        namespaces: Array.isArray(rawK8s.namespaces) ? rawK8s.namespaces : [],
        deployments: Array.isArray(rawK8s.deployments) ? rawK8s.deployments : [],
        pods: Array.isArray(rawK8s.pods) ? rawK8s.pods : [],
        services: Array.isArray(rawK8s.services) ? rawK8s.services : [],
        configMaps: Array.isArray(rawK8s.configMaps) ? rawK8s.configMaps : [],
        secrets: Array.isArray(rawK8s.secrets) ? rawK8s.secrets : [],
        error: rawK8s.error ? redactSecrets(rawK8s.error) : null
    };

    const rawHelm = row.helm_status && typeof row.helm_status === 'object' ? row.helm_status : {};
    const helm = {
        installed: Boolean(rawHelm.installed),
        available: Boolean(rawHelm.available),
        version: rawHelm.version || null,
        releases: Array.isArray(rawHelm.releases) ? rawHelm.releases : [],
        error: rawHelm.error ? redactSecrets(rawHelm.error) : null
    };

    const rawJenkins = row.jenkins_status && typeof row.jenkins_status === 'object' ? row.jenkins_status : {};
    const jenkins = {
        configured: Boolean(rawJenkins.configured),
        available: Boolean(rawJenkins.available),
        authenticated: Boolean(rawJenkins.authenticated),
        url: rawJenkins.url || null,
        jobs: Array.isArray(rawJenkins.jobs) ? rawJenkins.jobs : [],
        error: rawJenkins.error ? redactSecrets(rawJenkins.error) : null
    };

    const toolchain = row.toolchain_status && typeof row.toolchain_status === 'object' ? row.toolchain_status : {};

    return {
        worker: {
            available: true,
            status: 'online',
            stale: false,
            workerId: row.worker_id,
            hostname: row.hostname || null,
            lastHeartbeatAt: lastHeartbeatIso,
            error: null
        },
        docker: dockerAvailable
            ? {
                available: true,
                serverVersion: row.docker_server_version || null,
                os: row.docker_os || null,
                arch: row.docker_arch || null,
                runningContainers: Number.isFinite(row.running_containers) ? row.running_containers : containerList.length,
                containers: containerList,
                error: sanitizedDockerError
            }
            : {
                available: false,
                serverVersion: null,
                os: null,
                arch: null,
                runningContainers: 0,
                containers: [],
                error: sanitizedDockerError || 'Docker daemon unavailable on background worker.'
            },
        containers: dockerAvailable
            ? {
                available: true,
                stats: statsList,
                ...(sanitizedDockerError ? { error: sanitizedDockerError } : {})
            }
            : {
                available: false,
                stats: [],
                error: sanitizedDockerError || 'Docker daemon unavailable on background worker.'
            },
        kubernetes,
        helm,
        jenkins,
        toolchain
    };
}

module.exports = {
    getWorkerDockerStatus
};
