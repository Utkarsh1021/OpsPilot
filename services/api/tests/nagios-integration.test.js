const test = require('node:test');
const assert = require('node:assert/strict');
const {
    checkNagios,
    evaluateProjectNagiosHealth,
    classifyServiceCategory
} = require('../src/adapters/nagiosAdapter');
const { processJob } = require('../../worker/src/jobHandlers');

test('classifyServiceCategory identifies host, cpu, memory, disk, docker, http, postgresql, and tcp checks', () => {
    assert.equal(classifyServiceCategory('OpsPilot - CPU Load'), 'cpu');
    assert.equal(classifyServiceCategory('OpsPilot - Swap Memory'), 'memory');
    assert.equal(classifyServiceCategory('OpsPilot - Root Disk'), 'disk');
    assert.equal(classifyServiceCategory('Docker Container Health'), 'docker');
    assert.equal(classifyServiceCategory('OpsPilot - TaskFlow API', 'HTTP OK'), 'http');
    assert.equal(classifyServiceCategory('OpsPilot - PostgreSQL'), 'postgresql');
    assert.equal(classifyServiceCategory('TCP Port 4000'), 'tcp');
});

test('checkNagios parses hostlist, servicelist, alerts, and recovery events', async () => {
    const prevUser = process.env.NAGIOS_USER;
    const prevPass = process.env.NAGIOS_PASSWORD;
    process.env.NAGIOS_USER = 'nagiosadmin';
    process.env.NAGIOS_PASSWORD = 'secret';

    try {
        const fetchImpl = async (url) => {
            if (url.includes('query=hostlist')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            hostlist: {
                                localhost: { status: 2, plugin_output: 'PING OK - Packet loss = 0%' }
                            }
                        }
                    })
                };
            }
            if (url.includes('query=servicelist')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            servicelist: {
                                localhost: {
                                    'OpsPilot - TaskFlow API': { status: 2, plugin_output: 'HTTP OK: 200' },
                                    'OpsPilot - PostgreSQL': { status: 4, plugin_output: 'TCP WARNING: slow connect' },
                                    'OpsPilot - Root Disk': { status: 16, plugin_output: 'DISK CRITICAL: 95% used' },
                                    'OpsPilot - Unknown Check': { status: 8, plugin_output: 'UNKNOWN' }
                                }
                            }
                        }
                    })
                };
            }
            if (url.includes('query=alertlist')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            alertlist: [
                                {
                                    timestamp: 1700000000000,
                                    host_name: 'localhost',
                                    service_description: 'OpsPilot - TaskFlow API',
                                    state: 2,
                                    state_type: 1,
                                    plugin_output: 'HTTP OK'
                                }
                            ]
                        }
                    })
                };
            }
            return { ok: true, status: 200 };
        };

        const result = await checkNagios({ fetchImpl });
        assert.equal(result.configured, true);
        assert.equal(result.available, true);
        assert.equal(result.authenticated, true);
        assert.equal(result.summary.totalHosts, 1);
        assert.equal(result.summary.hostsUp, 1);
        assert.equal(result.summary.totalServices, 4);
        assert.equal(result.summary.ok, 1);
        assert.equal(result.summary.warning, 1);
        assert.equal(result.summary.critical, 1);
        assert.equal(result.summary.unknown, 1);
        assert.equal(result.alerts.length, 3);
        assert.equal(result.recentEvents[0].type, 'recovery');
    } finally {
        process.env.NAGIOS_USER = prevUser;
        process.env.NAGIOS_PASSWORD = prevPass;
    }
});

test('checkNagios handles missing credentials gracefully without throwing', async () => {
    const prevUser = process.env.NAGIOS_USER;
    const prevPass = process.env.NAGIOS_PASSWORD;
    process.env.NAGIOS_USER = '';
    process.env.NAGIOS_PASSWORD = '';

    try {
        const res = await checkNagios({
            fetchImpl: async () => ({ ok: false, status: 401 })
        });
        assert.equal(res.configured, false);
        assert.equal(res.available, true);
        assert.equal(res.authenticated, false);
    } finally {
        process.env.NAGIOS_USER = prevUser;
        process.env.NAGIOS_PASSWORD = prevPass;
    }
});

test('evaluateProjectNagiosHealth keeps remediation disabled by default and reports CRITICAL services', async () => {
    const prevUser = process.env.NAGIOS_USER;
    const prevPass = process.env.NAGIOS_PASSWORD;
    process.env.NAGIOS_USER = 'nagiosadmin';
    process.env.NAGIOS_PASSWORD = 'secret';

    try {
        const project = {
            slug: 'taskflow',
            config_json: {
                spec: {
                    monitoring: {
                        nagios: {
                            enabled: true,
                            postDeployCheck: true,
                            services: ['TaskFlow API']
                        }
                    }
                }
            }
        };

        const health = await evaluateProjectNagiosHealth({
            project,
            fetchImpl: async (url) => {
                if (url.includes('query=servicelist')) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            data: {
                                servicelist: {
                                    localhost: {
                                        'OpsPilot - TaskFlow API': { status: 16, plugin_output: 'Connection refused' }
                                    }
                                }
                            }
                        })
                    };
                }
                return { ok: true, status: 200, json: async () => ({ data: {} }) };
            }
        });

        assert.equal(health.status, 'CRITICAL');
        assert.equal(health.healthy, false);
        assert.equal(health.remediation.enabled, false);
        assert.equal(health.remediation.action, 'none');
    } finally {
        process.env.NAGIOS_USER = prevUser;
        process.env.NAGIOS_PASSWORD = prevPass;
    }
});

test('worker handleDeployJob runs post-deploy Nagios check without triggering automatic rollback', async () => {
    const queries = [];
    const pool = {
        async query(sql, params) {
            queries.push({ sql, params });
            return { rows: [] };
        }
    };

    const job = {
        id: 'job-nagios-1',
        type: 'deploy',
        project_id: 'proj-1',
        environment_id: 'env-1',
        requested_by: 'user-1',
        payload: {
            deploymentId: 'dep-1',
            projectSlug: 'taskflow',
            deploymentTarget: 'compose',
            configPath: 'configs/projects/taskflow.yaml',
            configJson: {
                metadata: { slug: 'taskflow' },
                spec: {
                    monitoring: {
                        nagios: {
                            enabled: true,
                            postDeployCheck: true
                        }
                    }
                }
            },
            tag: 'v1.0.0',
            imageReference: 'opspilot-taskflow:v1.0.0',
            environment: 'development',
            composeProjectName: 'opspilot-taskflow-dev'
        }
    };

    let rollbackCalled = false;
    const result = await processJob(pool, job, {
        runDeploymentTransaction: async () => ({
            status: 'success',
            stage: 'completed',
            image: 'opspilot-taskflow:v1.0.0',
            durationMs: 1200,
            deployment: { health: { healthy: true } }
        }),
        executeRollback: async () => {
            rollbackCalled = true;
            return {};
        },
        evaluateProjectNagiosHealth: async () => ({
            status: 'CRITICAL',
            healthy: false,
            message: 'Nagios reported CRITICAL on TaskFlow API',
            remediation: { enabled: false, action: 'none', requireApproval: true }
        })
    });

    assert.equal(rollbackCalled, false);
    assert.equal(result.nagiosHealth.status, 'CRITICAL');
    assert.ok(queries.some((q) => q.sql.includes('UPDATE deployments SET health_result')));
    assert.ok(queries.some((q) => String(q.params?.[3] || '').includes('Automatic remediation is disabled')));
});

test('checkNagios parses archivejson bitmasks (object_type 1 & 2), hostsUnreachable, alert timestamps, and empty/error states', async () => {
    const prevUser = process.env.NAGIOS_USER;
    const prevPass = process.env.NAGIOS_PASSWORD;
    process.env.NAGIOS_USER = 'opspilot_ro';
    process.env.NAGIOS_PASSWORD = 'secret';

    try {
        const fetchImpl = async (url) => {
            if (url.includes('query=hostlist')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            hostlist: {
                                'h-up': { status: 2, plugin_output: 'PING OK', last_check: 1796924400000 },
                                'h-down': { status: 4, plugin_output: 'DOWN', last_check: 1796924401000 },
                                'h-unreach': { status: 8, plugin_output: 'UNREACHABLE', last_check: 1796924402000 }
                            }
                        }
                    })
                };
            }
            if (url.includes('query=servicelist')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            servicelist: {
                                'h-up': {
                                    'Svc Warn': { status: 4, plugin_output: 'WARN', last_check: 1796924403000, last_state_change: 1796924000000 },
                                    'Svc Crit': { status: 16, plugin_output: 'CRIT', last_check: 1796924404000, last_state_change: 1796924100000 }
                                }
                            }
                        }
                    })
                };
            }
            if (url.includes('query=alertlist') && url.includes('endtime=-1')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        data: {
                            alertlist: [
                                { timestamp: 1796924358000, object_type: 1, name: 'opspilot-prometheus', state_type: 2, state: 2, plugin_output: 'No address' },
                                { timestamp: 1796924370000, object_type: 2, host_name: 'localhost', description: 'OpsPilot - Nagios Web UI', state_type: 2, state: 16, plugin_output: 'HTTP WARNING' },
                                { timestamp: 1796924380000, object_type: 2, host_name: 'opspilot-frontend', description: 'OpsPilot - Frontend HTTP', state_type: 1, state: 32, plugin_output: 'CRITICAL' },
                                { timestamp: 1796924437000, object_type: 2, host_name: 'opspilot-prometheus', description: 'OpsPilot - Prometheus Ready', state_type: 1, state: 8, plugin_output: 'HTTP OK' }
                            ]
                        }
                    })
                };
            }
            return { ok: true, status: 200 };
        };

        const res = await checkNagios({ fetchImpl });
        assert.equal(res.summary.totalHosts, 3);
        assert.equal(res.summary.hostsUp, 1);
        assert.equal(res.summary.hostsDown, 1);
        assert.equal(res.summary.hostsUnreachable, 1);
        assert.equal(res.eventsAvailable, true);
        assert.equal(res.recentEvents.length, 4);
        assert.equal(res.recentEvents[0].state, 'OK');
        assert.equal(res.recentEvents[0].type, 'recovery');
        assert.equal(res.recentEvents[1].state, 'CRITICAL');
        assert.equal(res.recentEvents[2].state, 'WARNING');
        assert.equal(res.recentEvents[3].hostName, 'opspilot-prometheus');
        assert.equal(res.recentEvents[3].state, 'DOWN');
        assert.ok(res.alerts.every((a) => Boolean(a.lastCheck)));

        const unreachable = await checkNagios({
            fetchImpl: async () => {
                throw new Error('connect ECONNREFUSED');
            }
        });
        assert.equal(unreachable.configured, true);
        assert.equal(unreachable.available, false);
        assert.equal(unreachable.authenticated, false);
        assert.match(unreachable.error, /ECONNREFUSED/);

        const rejected = await checkNagios({
            fetchImpl: async () => ({ ok: false, status: 401 })
        });
        assert.equal(rejected.configured, true);
        assert.equal(rejected.available, true);
        assert.equal(rejected.authenticated, false);
        assert.match(rejected.message, /401/);
    } finally {
        process.env.NAGIOS_USER = prevUser;
        process.env.NAGIOS_PASSWORD = prevPass;
    }
});
