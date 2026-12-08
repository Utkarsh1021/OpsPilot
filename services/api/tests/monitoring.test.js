const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'opspilot-unit-test-access-secret';
process.env.JWT_REFRESH_SECRET = 'opspilot-unit-test-refresh-secret';

const pool = require('../src/config/db');
const { createApp } = require('../src/app');
const { getWorkerDockerStatus } = require('../src/services/workerStatus');

const app = createApp();

function makeToken(role = 'admin') {
    return jwt.sign(
        {
            sub: '11111111-1111-4111-8111-111111111111',
            email: `${role}@opspilot.local`,
            name: role,
            role,
            type: 'access'
        },
        process.env.JWT_SECRET,
        { expiresIn: '15m' }
    );
}

test('getWorkerDockerStatus returns connected Docker and stats when worker heartbeat is fresh', async () => {
    const now = Date.now();
    const mockPool = {
        async query() {
            return {
                rows: [{
                    worker_id: 'worker-1',
                    hostname: 'worker-host',
                    status: 'online',
                    last_heartbeat_at: new Date(now - 2000).toISOString(),
                    docker_available: true,
                    docker_server_version: '27.4.0',
                    docker_os: 'linux',
                    docker_arch: 'amd64',
                    running_containers: 2,
                    containers: [{ id: 'c1', name: 'opspilot-api', state: 'running' }],
                    container_stats: [{ id: 'c1', container: 'opspilot-api', cpuPercent: '1.2%', memoryUsage: '50MiB / 512MiB', memoryPercent: '9.8%', netIO: '1kB / 1kB', blockIO: '0B / 0B' }],
                    docker_error: null
                }]
            };
        }
    };

    const res = await getWorkerDockerStatus({ pool: mockPool, staleThresholdMs: 30000, now });
    assert.equal(res.worker.available, true);
    assert.equal(res.worker.status, 'online');
    assert.equal(res.worker.stale, false);
    assert.equal(res.docker.available, true);
    assert.equal(res.docker.serverVersion, '27.4.0');
    assert.equal(res.docker.runningContainers, 2);
    assert.equal(res.docker.containers.length, 1);
    assert.equal(res.containers.available, true);
    assert.equal(res.containers.stats.length, 1);
});

test('getWorkerDockerStatus treats stale heartbeat as offline and never reports outdated Docker as connected', async () => {
    const now = Date.now();
    const mockPool = {
        async query() {
            return {
                rows: [{
                    worker_id: 'worker-1',
                    hostname: 'worker-host',
                    status: 'online',
                    last_heartbeat_at: new Date(now - 60000).toISOString(),
                    docker_available: true,
                    docker_server_version: '27.4.0',
                    running_containers: 5,
                    containers: [{ id: 'c1', name: 'stale-container' }],
                    container_stats: [{ id: 'c1', container: 'stale-container' }],
                    docker_error: null
                }]
            };
        }
    };

    const res = await getWorkerDockerStatus({ pool: mockPool, staleThresholdMs: 30000, now });
    assert.equal(res.worker.available, false);
    assert.equal(res.worker.status, 'offline');
    assert.equal(res.worker.stale, true);
    assert.equal(res.docker.available, false);
    assert.equal(res.docker.serverVersion, null);
    assert.equal(res.docker.runningContainers, 0);
    assert.deepEqual(res.docker.containers, []);
    assert.equal(res.containers.available, false);
    assert.deepEqual(res.containers.stats, []);
});

test('getWorkerDockerStatus treats gracefully offline worker as offline', async () => {
    const now = Date.now();
    const mockPool = {
        async query() {
            return {
                rows: [{
                    worker_id: 'worker-1',
                    status: 'offline',
                    last_heartbeat_at: new Date(now - 1000).toISOString(),
                    docker_available: true,
                    docker_server_version: '27.4.0',
                    running_containers: 3,
                    containers: [{ id: 'c1' }],
                    container_stats: [{ id: 'c1' }]
                }]
            };
        }
    };

    const res = await getWorkerDockerStatus({ pool: mockPool, staleThresholdMs: 30000, now });
    assert.equal(res.worker.available, false);
    assert.equal(res.worker.status, 'offline');
    assert.equal(res.worker.stale, false);
    assert.equal(res.docker.available, false);
    assert.equal(res.containers.available, false);
});

test('getWorkerDockerStatus handles worker online with Docker unavailable and DB failures', async () => {
    const now = Date.now();
    const dockerDownPool = {
        async query() {
            return {
                rows: [{
                    worker_id: 'worker-1',
                    status: 'online',
                    last_heartbeat_at: new Date(now - 1000).toISOString(),
                    docker_available: false,
                    docker_server_version: null,
                    running_containers: 0,
                    containers: [],
                    container_stats: [],
                    docker_error: 'permission denied on /var/run/docker.sock'
                }]
            };
        }
    };

    const dockerDownRes = await getWorkerDockerStatus({ pool: dockerDownPool, staleThresholdMs: 30000, now });
    assert.equal(dockerDownRes.worker.available, true);
    assert.equal(dockerDownRes.docker.available, false);
    assert.match(dockerDownRes.docker.error, /docker\.sock/);

    const dbFailPool = {
        async query() {
            throw new Error('DB connection failed postgresql://user:secret@db:5432/opspilot');
        }
    };

    const dbFailRes = await getWorkerDockerStatus({ pool: dbFailPool, staleThresholdMs: 30000, now });
    assert.equal(dbFailRes.worker.available, false);
    assert.equal(dbFailRes.docker.available, false);
    assert.ok(!dbFailRes.worker.error.includes('secret'));
    assert.match(dbFailRes.worker.error, /\[REDACTED\]/);
});

test('API monitoring and settings endpoints read worker heartbeat and container stats from PostgreSQL', async (t) => {
    const token = makeToken('admin');
    const freshHeartbeat = {
        worker_id: 'worker-prod-1',
        hostname: 'worker-container',
        status: 'online',
        last_heartbeat_at: new Date().toISOString(),
        docker_available: true,
        docker_server_version: '27.5.1',
        docker_os: 'linux',
        docker_arch: 'amd64',
        running_containers: 2,
        containers: [
            { id: 'c1', name: 'opspilot-api', image: 'opspilot-api:1.0', state: 'running', ports: '4000/tcp' }
        ],
        container_stats: [
            { id: 'c1', container: 'opspilot-api', cpuPercent: '0.42%', memoryUsage: '48MiB / 512MiB', memoryPercent: '9.4%', netIO: '2kB / 1kB', blockIO: '0B / 0B', pids: '11' }
        ],
        docker_error: null
    };

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM worker_heartbeats')) {
            return { rows: [freshHeartbeat] };
        }
        if (sql.includes('current_database()')) {
            return { rows: [{ database: 'opspilot_platform', server_time: new Date().toISOString() }] };
        }
        if (sql.includes('COUNT(*)::int AS total FROM projects')) {
            return { rows: [{ total: 2 }] };
        }
        if (sql.includes('FROM builds')) {
            return { rows: [{ succeeded: 1, failed: 0, active: 0 }] };
        }
        if (sql.includes('FROM deployments')) {
            return { rows: [{ succeeded: 1, failed: 0, rolled_back: 0, active: 0 }] };
        }
        if (sql.includes('FROM jobs j')) {
            return { rows: [] };
        }
        if (sql.includes('COUNT(*)::int AS total FROM infrastructure_runs')) {
            return { rows: [{ total: 0 }] };
        }
        if (sql.includes('FROM infrastructure_runs r')) {
            return { rows: [] };
        }
        return { rows: [] };
    });

    const [metricsRes, healthRes, settingsRes, overviewRes, infraRes] = await Promise.all([
        request(app).get('/api/monitoring/metrics').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/monitoring/health').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/settings/integrations').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/monitoring/overview').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/infrastructure').set('Authorization', `Bearer ${token}`)
    ]);

    assert.equal(metricsRes.status, 200);
    assert.equal(metricsRes.body.worker.available, true);
    assert.equal(metricsRes.body.containers.available, true);
    assert.equal(metricsRes.body.containers.stats[0].container, 'opspilot-api');

    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.services.worker.available, true);
    assert.equal(healthRes.body.services.docker.available, true);
    assert.equal(healthRes.body.services.docker.runningContainers, 2);

    assert.equal(settingsRes.status, 200);
    const workerIntg = settingsRes.body.integrations.find(i => i.name === 'Background Worker');
    const dockerIntg = settingsRes.body.integrations.find(i => i.name === 'Docker Engine');
    assert.equal(workerIntg.status, 'online');
    assert.equal(dockerIntg.status, 'connected');
    assert.equal(dockerIntg.details, '27.5.1');

    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.body.monitoring.integrations.worker.available, true);
    assert.equal(overviewRes.body.monitoring.integrations.docker.available, true);
    assert.equal(overviewRes.body.monitoring.containers.stats.length, 1);

    assert.equal(infraRes.status, 200);
    assert.equal(infraRes.body.inventory.worker.available, true);
    assert.equal(infraRes.body.inventory.docker.available, true);
    assert.equal(infraRes.body.inventory.docker.containers.length, 1);
});
