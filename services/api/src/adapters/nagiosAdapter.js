const { getConfig } = require('../config/env');

const SERVICE_STATE_MAP = {
    1: 'PENDING',
    2: 'OK',
    4: 'WARNING',
    8: 'UNKNOWN',
    16: 'CRITICAL'
};

const HOST_STATE_MAP = {
    1: 'PENDING',
    2: 'UP',
    4: 'DOWN',
    8: 'UNREACHABLE'
};

function buildNagiosAuthHeaders(username, password) {
    if (!username || !password) {
        return {};
    }
    const encoded = Buffer.from(`${username}:${password}`).toString('base64');
    return { Authorization: `Basic ${encoded}` };
}

function classifyServiceCategory(serviceName = '', pluginOutput = '') {
    const text = `${serviceName} ${pluginOutput}`.toLowerCase();
    if (/(postgres|pg_isready|psql|5432|5435|database)/.test(text)) return 'postgresql';
    if (/(docker|container)/.test(text)) return 'docker';
    if (/(cpu|load)/.test(text)) return 'cpu';
    if (/(mem|memory|ram|swap)/.test(text)) return 'memory';
    if (/(disk|storage|df|partition|\/dev\/)/.test(text)) return 'disk';
    if (/(https?:\/\/|http|ssl|tls|web|api|nginx|jenkins)/.test(text)) return 'http';
    if (/(tcp|port|socket|ssh)/.test(text)) return 'tcp';
    if (/(host|ping|icmp|alive)/.test(text)) return 'host';
    return 'other';
}

function normalizeHostEntry(hostName, raw) {
    if (typeof raw === 'number') {
        return {
            name: hostName,
            status: HOST_STATE_MAP[raw] || 'UNKNOWN',
            pluginOutput: null,
            lastCheck: null,
            lastStateChange: null,
            isAcknowledged: false
        };
    }
    const code = Number(raw?.status);
    return {
        name: hostName,
        status: HOST_STATE_MAP[code] || (typeof raw?.status === 'string' ? raw.status.toUpperCase() : 'UNKNOWN'),
        pluginOutput: raw?.plugin_output || null,
        lastCheck: raw?.last_check ? new Date(raw.last_check).toISOString() : null,
        lastStateChange: raw?.last_state_change ? new Date(raw.last_state_change).toISOString() : null,
        isAcknowledged: Boolean(raw?.problem_has_been_acknowledged)
    };
}

function normalizeServiceEntry(hostName, serviceName, raw) {
    if (typeof raw === 'number') {
        return {
            hostName,
            serviceName,
            category: classifyServiceCategory(serviceName),
            status: SERVICE_STATE_MAP[raw] || 'UNKNOWN',
            pluginOutput: null,
            lastCheck: null,
            lastStateChange: null,
            isAcknowledged: false,
            notificationsEnabled: false
        };
    }
    const code = Number(raw?.status);
    const pluginOutput = raw?.plugin_output || null;
    return {
        hostName,
        serviceName,
        category: classifyServiceCategory(serviceName, pluginOutput || ''),
        status: SERVICE_STATE_MAP[code] || (typeof raw?.status === 'string' ? raw.status.toUpperCase() : 'UNKNOWN'),
        pluginOutput,
        lastCheck: raw?.last_check ? new Date(raw.last_check).toISOString() : null,
        lastStateChange: raw?.last_state_change ? new Date(raw.last_state_change).toISOString() : null,
        isAcknowledged: Boolean(raw?.problem_has_been_acknowledged),
        notificationsEnabled: Boolean(raw?.notifications_enabled)
    };
}

const ARCHIVE_HOST_STATE_MAP = {
    1: 'UP',
    2: 'DOWN',
    4: 'UNREACHABLE'
};

const ARCHIVE_SERVICE_STATE_MAP = {
    8: 'OK',
    16: 'WARNING',
    32: 'CRITICAL',
    64: 'UNKNOWN'
};

function normalizeAlertEvent(item) {
    const stateCode = Number(item?.state);
    const serviceName = item?.description || item?.service_description || null;
    const hostName = item?.host_name || item?.name || 'localhost';
    const isHostAlert = item?.object_type === 1 || !serviceName;

    let state;
    if (item?.object_type === 1) {
        state = ARCHIVE_HOST_STATE_MAP[stateCode] || HOST_STATE_MAP[stateCode] || String(item?.state || 'UNKNOWN').toUpperCase();
    } else if (item?.object_type === 2) {
        state = ARCHIVE_SERVICE_STATE_MAP[stateCode] || SERVICE_STATE_MAP[stateCode] || String(item?.state || 'UNKNOWN').toUpperCase();
    } else {
        state = isHostAlert
            ? (HOST_STATE_MAP[stateCode] || String(item?.state || 'UNKNOWN').toUpperCase())
            : (SERVICE_STATE_MAP[stateCode] || String(item?.state || 'UNKNOWN').toUpperCase());
    }

    const isRecovery = state === 'OK' || state === 'UP';
    return {
        timestamp: item?.timestamp ? new Date(item.timestamp).toISOString() : null,
        hostName,
        serviceName,
        state,
        type: isRecovery ? 'recovery' : 'alert',
        stateType: item?.state_type === 1 ? 'HARD' : (item?.state_type === 2 || item?.state_type === 0 ? 'SOFT' : String(item?.state_type || '')),
        output: item?.plugin_output || ''
    };
}

async function fetchJsonSafe(url, headers, fetchImpl, timeoutMs = 4000) {
    const res = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) return null;
    return res.json();
}

async function checkNagios({ fetchImpl = globalThis.fetch } = {}) {
    const { integrations } = getConfig();
    const baseUrl = (integrations.nagiosUrl || '').trim();
    const trimmedBase = baseUrl.replace(/\/+$/, '');
    const hasCreds = Boolean(integrations.nagiosUser && integrations.nagiosPassword);
    const headers = buildNagiosAuthHeaders(integrations.nagiosUser, integrations.nagiosPassword);

    if (!baseUrl) {
        return {
            configured: false,
            available: false,
            authenticated: false,
            url: '',
            message: 'NAGIOS_URL is not configured.',
            hosts: [],
            services: [],
            alerts: [],
            recentEvents: [],
            summary: null
        };
    }

    try {
        const res = await fetchImpl(baseUrl, {
            headers,
            signal: AbortSignal.timeout(4000)
        });

        // Nagios returns 401/403 when auth isn't supplied or rejected
        if (res.status === 401 || res.status === 403) {
            return {
                configured: hasCreds,
                available: true,
                authenticated: false,
                url: baseUrl,
                statusCode: res.status,
                message: hasCreds
                    ? `Nagios rejected configured credentials (HTTP ${res.status}).`
                    : 'Nagios Web UI reachable (NAGIOS_USER / NAGIOS_PASSWORD required for status JSON).',
                hosts: [],
                services: [],
                alerts: [],
                recentEvents: [],
                summary: null
            };
        }

        if (!res.ok) {
            return {
                configured: hasCreds,
                available: false,
                authenticated: false,
                url: baseUrl,
                statusCode: res.status,
                error: `Nagios returned HTTP ${res.status}`,
                hosts: [],
                services: [],
                alerts: [],
                recentEvents: [],
                summary: null
            };
        }

        let summary = null;
        let hosts = [];
        let services = [];
        let recentEvents = [];
        let eventsAvailable = false;

        if (headers.Authorization) {
            const [svcJson, hostJson, archiveJson] = await Promise.all([
                fetchJsonSafe(`${trimmedBase}/cgi-bin/statusjson.cgi?query=servicelist&details=true`, headers, fetchImpl).catch(() => null),
                fetchJsonSafe(`${trimmedBase}/cgi-bin/statusjson.cgi?query=hostlist&details=true`, headers, fetchImpl).catch(() => null),
                fetchJsonSafe(`${trimmedBase}/cgi-bin/archivejson.cgi?query=alertlist&starttime=-86400&endtime=-1`, headers, fetchImpl).catch(() => null)
            ]);

            if (hostJson?.data?.hostlist) {
                hosts = Object.entries(hostJson.data.hostlist).map(([hostName, raw]) =>
                    normalizeHostEntry(hostName, raw)
                );
            }

            if (svcJson?.data?.servicelist) {
                for (const [hostName, hostServices] of Object.entries(svcJson.data.servicelist)) {
                    for (const [serviceName, raw] of Object.entries(hostServices || {})) {
                        services.push(normalizeServiceEntry(hostName, serviceName, raw));
                    }
                }
            }

            if (Array.isArray(archiveJson?.data?.alertlist)) {
                eventsAvailable = true;
                recentEvents = archiveJson.data.alertlist
                    .slice(-25)
                    .reverse()
                    .map(normalizeAlertEvent);
            }

            if (svcJson?.data?.servicelist || hostJson?.data?.hostlist) {
                summary = {
                    totalHosts: hosts.length,
                    hostsUp: hosts.filter((h) => h.status === 'UP').length,
                    hostsDown: hosts.filter((h) => h.status === 'DOWN').length,
                    hostsUnreachable: hosts.filter((h) => h.status === 'UNREACHABLE').length,
                    totalServices: services.length,
                    ok: services.filter((s) => s.status === 'OK').length,
                    warning: services.filter((s) => s.status === 'WARNING').length,
                    critical: services.filter((s) => s.status === 'CRITICAL').length,
                    unknown: services.filter((s) => s.status === 'UNKNOWN').length
                };
            }
        }

        const activeAlerts = [
            ...hosts
                .filter((h) => h.status === 'DOWN' || h.status === 'UNREACHABLE')
                .map((h) => ({
                    kind: 'host',
                    hostName: h.name,
                    serviceName: null,
                    status: h.status,
                    output: h.pluginOutput || 'Host unreachable',
                    lastCheck: h.lastCheck,
                    lastStateChange: h.lastStateChange
                })),
            ...services
                .filter((s) => ['WARNING', 'CRITICAL', 'UNKNOWN'].includes(s.status))
                .map((s) => ({
                    kind: 'service',
                    hostName: s.hostName,
                    serviceName: s.serviceName,
                    category: s.category,
                    status: s.status,
                    output: s.pluginOutput || '',
                    lastCheck: s.lastCheck,
                    lastStateChange: s.lastStateChange
                }))
        ];

        return {
            configured: hasCreds,
            available: true,
            authenticated: true,
            url: baseUrl,
            statusCode: res.status,
            hosts,
            services,
            alerts: activeAlerts,
            recentEvents,
            eventsAvailable,
            summary
        };
    } catch (error) {
        return {
            configured: hasCreds,
            available: false,
            authenticated: false,
            url: baseUrl,
            error: error.message,
            hosts: [],
            services: [],
            alerts: [],
            recentEvents: [],
            summary: null
        };
    }
}

async function evaluateProjectNagiosHealth({ project, fetchImpl = globalThis.fetch } = {}) {
    const nagiosCfg = project?.config_json?.spec?.monitoring?.nagios || {};
    const required = Boolean(nagiosCfg.enabled || nagiosCfg.postDeployCheck);
    const remediation = {
        enabled: Boolean(nagiosCfg.remediation?.enabled === true),
        action: nagiosCfg.remediation?.enabled === true ? (nagiosCfg.remediation?.action || 'none') : 'none',
        requireApproval: nagiosCfg.remediation?.requireApproval !== false
    };

    const status = await checkNagios({ fetchImpl });

    if (!status.configured) {
        return {
            required,
            configured: false,
            available: status.available,
            authenticated: false,
            healthy: !required,
            status: 'NOT_CONFIGURED',
            message: status.message || 'Nagios is not configured; post-deployment Nagios check skipped.',
            matchedServices: [],
            failingServices: [],
            remediation
        };
    }

    if (!status.available || !status.authenticated) {
        return {
            required,
            configured: true,
            available: status.available,
            authenticated: status.authenticated,
            healthy: false,
            status: 'UNAVAILABLE',
            message: status.error || status.message || 'Nagios is unreachable.',
            matchedServices: [],
            failingServices: [],
            remediation
        };
    }

    const hostFilter = nagiosCfg.hostName ? String(nagiosCfg.hostName).toLowerCase() : null;
    const configuredServices = Array.isArray(nagiosCfg.services)
        ? nagiosCfg.services.map((s) => String(s).toLowerCase())
        : [];
    const checkNames = Array.isArray(nagiosCfg.checks)
        ? nagiosCfg.checks.map((c) => String(c.name || '').toLowerCase()).filter(Boolean)
        : [];
    const targetNames = [...configuredServices, ...checkNames];

    let matchedServices = status.services.filter((svc) => {
        if (hostFilter && svc.hostName.toLowerCase() !== hostFilter) return false;
        if (targetNames.length === 0) return true;
        const lowerSvc = svc.serviceName.toLowerCase();
        return targetNames.some((pattern) => lowerSvc.includes(pattern));
    });

    if (matchedServices.length === 0 && targetNames.length === 0) {
        matchedServices = status.services;
    }

    const failingServices = matchedServices.filter((svc) => ['CRITICAL', 'WARNING', 'UNKNOWN'].includes(svc.status));
    const hasCritical = failingServices.some((svc) => svc.status === 'CRITICAL');
    const hasWarning = failingServices.some((svc) => svc.status === 'WARNING');
    const hasUnknown = failingServices.some((svc) => svc.status === 'UNKNOWN');

    const overallStatus = hasCritical
        ? 'CRITICAL'
        : hasWarning
            ? 'WARNING'
            : hasUnknown
                ? 'UNKNOWN'
                : 'OK';

    return {
        required,
        configured: true,
        available: true,
        authenticated: true,
        healthy: !hasCritical && !hasUnknown,
        status: overallStatus,
        message: failingServices.length === 0
            ? `Nagios post-deploy verification OK (${matchedServices.length} service(s) checked).`
            : `Nagios reported ${failingServices.length} non-OK service(s): ${failingServices.map((s) => `${s.serviceName}=${s.status}`).join(', ')}`,
        matchedServices,
        failingServices,
        remediation
    };
}

function generateNagiosServiceDefinitions({ project, environment = 'development' } = {}) {
    const slug = project?.slug || project?.config_json?.metadata?.slug || 'app';
    const nagiosCfg = project?.config_json?.spec?.monitoring?.nagios || {};
    const hostName = nagiosCfg.hostName || 'localhost';
    const checks = Array.isArray(nagiosCfg.checks) ? nagiosCfg.checks : [];

    return checks.map((chk) => ({
        hostName,
        serviceDescription: `${slug} (${environment}) - ${chk.name}`,
        type: chk.type,
        target: chk.target || null,
        port: chk.port || null,
        path: chk.path || null,
        warningThreshold: chk.warningThreshold || null,
        criticalThreshold: chk.criticalThreshold || null
    }));
}

module.exports = {
    SERVICE_STATE_MAP,
    HOST_STATE_MAP,
    classifyServiceCategory,
    checkNagios,
    evaluateProjectNagiosHealth,
    generateNagiosServiceDefinitions
};
