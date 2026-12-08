const fs = require('node:fs');
const os = require('node:os');
const { getConfig } = require('../config/env');
const { getWorkerDockerStatus } = require('../services/workerStatus');
const { getJenkinsStatus } = require('./jenkinsAdapter');

function getHostMetrics() {
    const cpus = os.cpus() || [];
    const totalMemBytes = os.totalmem();
    const freeMemBytes = os.freemem();
    const usedMemBytes = totalMemBytes - freeMemBytes;
    const loadAvg = os.loadavg();

    let disk = null;
    try {
        if (typeof fs.statfsSync === 'function') {
            const stat = fs.statfsSync('/');
            const totalDiskBytes = Number(stat.blocks) * Number(stat.bsize);
            const freeDiskBytes = Number(stat.bavail) * Number(stat.bsize);
            const usedDiskBytes = totalDiskBytes - freeDiskBytes;
            disk = {
                mount: '/',
                totalBytes: totalDiskBytes,
                freeBytes: freeDiskBytes,
                usedBytes: usedDiskBytes,
                usedPercent: totalDiskBytes > 0
                    ? Number(((usedDiskBytes / totalDiskBytes) * 100).toFixed(2))
                    : 0
            };
        }
    } catch {
        disk = null;
    }

    const cpuCount = cpus.length || 1;
    const load1m = loadAvg[0] || 0;
    const estimatedCpuPercent = Number(Math.min(100, (load1m / cpuCount) * 100).toFixed(2));

    return {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        uptimeSeconds: Math.floor(os.uptime()),
        cpu: {
            cores: cpuCount,
            loadAvg1m: Number(load1m.toFixed(2)),
            loadAvg5m: Number((loadAvg[1] || 0).toFixed(2)),
            loadAvg15m: Number((loadAvg[2] || 0).toFixed(2)),
            estimatedUtilizationPercent: estimatedCpuPercent
        },
        memory: {
            totalBytes: totalMemBytes,
            freeBytes: freeMemBytes,
            usedBytes: usedMemBytes,
            usedPercent: totalMemBytes > 0
                ? Number(((usedMemBytes / totalMemBytes) * 100).toFixed(2))
                : 0
        },
        disk
    };
}

async function checkPrometheus({ fetchImpl = globalThis.fetch } = {}) {
    const { integrations } = getConfig();
    const baseUrl = integrations.prometheusUrl.replace(/\/+$/, '');

    try {
        const healthRes = await fetchImpl(`${baseUrl}/-/healthy`, {
            signal: AbortSignal.timeout(4000)
        });

        if (!healthRes.ok) {
            return {
                available: false,
                url: baseUrl,
                error: `Prometheus returned HTTP ${healthRes.status}`,
                targets: []
            };
        }

        const [targetsRes, alertsRes] = await Promise.all([
            fetchImpl(`${baseUrl}/api/v1/targets`, { signal: AbortSignal.timeout(4000) }),
            fetchImpl(`${baseUrl}/api/v1/alerts`, { signal: AbortSignal.timeout(4000) }).catch(() => null)
        ]);
        const targetsJson = targetsRes.ok ? await targetsRes.json() : null;
        const activeTargets = targetsJson?.data?.activeTargets || [];
        const alertsJson = alertsRes && alertsRes.ok ? await alertsRes.json() : null;
        const alerts = (alertsJson?.data?.alerts || []).map(a => ({
            name: a.labels?.alertname || 'Alert',
            severity: a.labels?.severity || 'info',
            state: a.state || 'unknown',
            summary: a.annotations?.summary || ''
        }));

        return {
            available: true,
            url: baseUrl,
            activeTargetCount: activeTargets.length,
            healthyTargets: activeTargets.filter(t => t.health === 'up').length,
            alerts,
            targets: activeTargets.map(t => ({
                job: t.labels?.job,
                instance: t.labels?.instance,
                health: t.health,
                lastError: t.lastError || null,
                lastScrape: t.lastScrape
            }))
        };
    } catch (error) {
        return {
            available: false,
            url: baseUrl,
            error: error.message,
            alerts: [],
            targets: []
        };
    }
}

async function queryPrometheus({ query, fetchImpl = globalThis.fetch } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 300) {
        throw new Error('PromQL query must be a non-empty string up to 300 characters.');
    }

    const { integrations } = getConfig();
    const baseUrl = integrations.prometheusUrl.replace(/\/+$/, '');
    const res = await fetchImpl(`${baseUrl}/api/v1/query?query=${encodeURIComponent(query.trim())}`, {
        signal: AbortSignal.timeout(5000)
    });

    if (!res.ok) {
        throw new Error(`Prometheus query failed with HTTP ${res.status}.`);
    }

    const payload = await res.json();
    return {
        status: payload.status,
        resultType: payload.data?.resultType || null,
        result: payload.data?.result || []
    };
}

async function checkGrafana({ fetchImpl = globalThis.fetch } = {}) {
    const { integrations } = getConfig();
    const baseUrl = integrations.grafanaUrl.replace(/\/+$/, '');

    try {
        const res = await fetchImpl(`${baseUrl}/api/health`, {
            signal: AbortSignal.timeout(4000)
        });
        if (!res.ok) {
            return {
                available: false,
                url: baseUrl,
                dashboardUrl: `${baseUrl}/d/opspilot-platform-overview`,
                error: `Grafana returned HTTP ${res.status}`
            };
        }
        const data = await res.json();
        return {
            available: true,
            url: baseUrl,
            dashboardUrl: `${baseUrl}/d/opspilot-platform-overview`,
            database: data.database || 'ok',
            version: data.version || null
        };
    } catch (error) {
        return {
            available: false,
            url: baseUrl,
            dashboardUrl: `${baseUrl}/d/opspilot-platform-overview`,
            error: error.message
        };
    }
}

async function checkNagios({ fetchImpl = globalThis.fetch } = {}) {
    const { integrations } = getConfig();
    const baseUrl = integrations.nagiosUrl;
    const trimmedBase = baseUrl.replace(/\/+$/, '');
    const headers = {};

    if (integrations.nagiosUser && integrations.nagiosPassword) {
        const encoded = Buffer.from(`${integrations.nagiosUser}:${integrations.nagiosPassword}`).toString('base64');
        headers.Authorization = `Basic ${encoded}`;
    }

    try {
        const res = await fetchImpl(baseUrl, {
            headers,
            signal: AbortSignal.timeout(4000)
        });

        // Nagios returns 401 when auth isn't supplied yet, which confirms the service is up & reachable
        if (res.status === 401) {
            return {
                available: true,
                authenticated: false,
                url: baseUrl,
                statusCode: 401,
                message: 'Nagios Web UI reachable (authentication required for status JSON).'
            };
        }

        let summary = null;
        if (res.ok && headers.Authorization) {
            try {
                const svcRes = await fetchImpl(`${trimmedBase}/cgi-bin/statusjson.cgi?query=servicelist`, {
                    headers,
                    signal: AbortSignal.timeout(4000)
                });
                if (svcRes.ok) {
                    const svcJson = await svcRes.json();
                    const servicelist = svcJson?.data?.servicelist || {};
                    let total = 0;
                    let okCount = 0;
                    let warningCount = 0;
                    let criticalCount = 0;
                    for (const hostServices of Object.values(servicelist)) {
                        for (const statusCode of Object.values(hostServices || {})) {
                            total += 1;
                            if (statusCode === 2) okCount += 1;
                            else if (statusCode === 4) warningCount += 1;
                            else if (statusCode === 16) criticalCount += 1;
                        }
                    }
                    summary = { totalServices: total, ok: okCount, warning: warningCount, critical: criticalCount };
                }
            } catch {
                summary = null;
            }
        }

        return {
            available: res.ok,
            authenticated: res.ok,
            url: baseUrl,
            statusCode: res.status,
            summary
        };
    } catch (error) {
        return {
            available: false,
            authenticated: false,
            url: baseUrl,
            error: error.message
        };
    }
}

async function getMonitoringOverview({ fetchImpl = globalThis.fetch, pool } = {}) {
    const host = getHostMetrics();
    const [workerStatus, prometheus, grafana, nagios, jenkins] = await Promise.all([
        getWorkerDockerStatus({ pool }),
        checkPrometheus({ fetchImpl }),
        checkGrafana({ fetchImpl }),
        checkNagios({ fetchImpl }),
        getJenkinsStatus({ fetchImpl })
    ]);
    const { worker, docker, containers: containerStats, kubernetes, helm } = workerStatus;

    return {
        timestamp: new Date().toISOString(),
        host,
        containers: containerStats,
        integrations: {
            worker,
            docker: { available: docker.available, runningContainers: docker.runningContainers, serverVersion: docker.serverVersion || null, error: docker.error || null },
            prometheus,
            grafana,
            nagios,
            kubernetes: {
                available: kubernetes.available,
                namespaces: kubernetes.namespaces.length,
                deployments: kubernetes.deployments.length,
                pods: kubernetes.pods.length,
                error: kubernetes.error || null
            },
            jenkins: {
                available: jenkins.available,
                authenticated: jenkins.authenticated,
                url: jenkins.url,
                jobCount: jenkins.jobs.length,
                error: jenkins.error || null
            },
            helm: {
                installed: helm.installed,
                available: helm.available,
                version: helm.version || null,
                error: helm.error || null
            }
        }
    };
}

module.exports = {
    getHostMetrics,
    checkPrometheus,
    queryPrometheus,
    checkGrafana,
    checkNagios,
    getMonitoringOverview
};
