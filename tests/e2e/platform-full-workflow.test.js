const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { execFile } = require('node:child_process');
const request = require('../../services/api/node_modules/supertest');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = process.env.TEST_DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.TEST_DB_PORT || '5437';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'opspilot_e2e';
process.env.DB_USER = process.env.TEST_DB_USER || 'opspilot_e2e';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || 'opspilot_e2e_pw';
process.env.JWT_SECRET = 'opspilot-e2e-access-secret';
process.env.JWT_REFRESH_SECRET = 'opspilot-e2e-refresh-secret';

const pool = require('../../services/api/src/config/db');
const { createApp } = require('../../services/api/src/app');
const { runMigrations } = require('../../database/migrate');
const { runOneCycle } = require('../../services/worker/src/worker');
const { runDeploymentTransaction } = require('../../engine/deployment/orchestrator/src/transaction');
const { verifyHealth } = require('../../engine/deployment/health/src/health');

const ISOLATED_PROJECT = 'opspilot-fastapi-platform-e2e';
const COMPOSE_FILE = path.resolve(__dirname, '../../apps/fastapi-demo/docker-compose.yml');

function checkPortAvailable(port, host = '127.0.0.1') {
    return new Promise((resolve) => {
        const srv = net.createServer();
        srv.once('error', () => resolve(false));
        srv.once('listening', () => srv.close(() => resolve(true)));
        srv.listen(port, host);
    });
}

function runDockerComposeDown() {
    return new Promise((resolve) => {
        execFile(
            'docker',
            ['compose', '--project-name', ISOLATED_PROJECT, '--file', COMPOSE_FILE, 'down'],
            { encoding: 'utf8', shell: false, env: { ...process.env, OPSPILOT_IMAGE: 'opspilot-fastapi-demo:e2e-v1' } },
            () => resolve()
        );
    });
}

async function main() {
    const portFree = await checkPortAvailable(8001);
    assert.equal(portFree, true, 'Port 8001 must be free before running full platform E2E test');

    await runMigrations(pool, { info: () => {} });
    const app = createApp();

    try {
        console.log('1. Registering user and logging in...');
        const regRes = await request(app)
            .post('/api/auth/register')
            .send({ name: 'E2E DevOps', email: 'e2e@opspilot.local', password: 'E2EPassword123' });
        assert.equal(regRes.status, 201);
        const token = regRes.body.accessToken;

        console.log('2. Discovering and registering FastAPI Demo + TaskFlow...');
        const discRes = await request(app)
            .post('/api/projects/discover')
            .set('Authorization', `Bearer ${token}`)
            .send({ sourcePath: 'apps/fastapi-demo' });
        assert.equal(discRes.status, 200);
        assert.equal(discRes.body.discovery.runtime.language, 'python');

        const fastapiProj = await request(app)
            .post('/api/projects')
            .set('Authorization', `Bearer ${token}`)
            .send({ configPath: 'configs/projects/fastapi-demo.yaml' });
        assert.equal(fastapiProj.status, 201);
        const fastapiId = fastapiProj.body.project.id;

        const taskflowProj = await request(app)
            .post('/api/projects')
            .set('Authorization', `Bearer ${token}`)
            .send({ configPath: 'configs/projects/taskflow.yaml' });
        assert.equal(taskflowProj.status, 201);

        // Isolate Compose project name for development environment
        const envRes = await request(app)
            .put(`/api/projects/${fastapiId}/environments/development`)
            .set('Authorization', `Bearer ${token}`)
            .send({ composeProjectName: ISOLATED_PROJECT, baseUrl: 'http://127.0.0.1:8001' });
        assert.equal(envRes.status, 200);

        console.log('3. Queuing and executing real Docker build (e2e-v1)...');
        const buildRes = await request(app)
            .post(`/api/projects/${fastapiId}/build`)
            .set('Authorization', `Bearer ${token}`)
            .send({ tag: 'e2e-v1' });
        assert.equal(buildRes.status, 202);
        await runOneCycle(pool);

        const buildStatus = await request(app)
            .get(`/api/builds/${buildRes.body.build.id}`)
            .set('Authorization', `Bearer ${token}`);
        assert.equal(buildStatus.body.build.status, 'succeeded');

        console.log('4. Queuing and executing real isolated deployment (e2e-v1)...');
        const dep1 = await request(app)
            .post(`/api/projects/${fastapiId}/deploy`)
            .set('Authorization', `Bearer ${token}`)
            .send({ tag: 'e2e-v1', environment: 'development' });
        assert.equal(dep1.status, 202);
        await runOneCycle(pool);

        const dep1Check = await request(app)
            .get(`/api/deployments/${dep1.body.deployment.id}`)
            .set('Authorization', `Bearer ${token}`);
        assert.equal(dep1Check.body.deployment.status, 'success');
        assert.equal(dep1Check.body.deployment.health_result.status, 'healthy');

        console.log('5. Queuing v2 deployment with controlled health failure -> automatic rollback to e2e-v1...');
        const dep2 = await request(app)
            .post(`/api/projects/${fastapiId}/deploy`)
            .set('Authorization', `Bearer ${token}`)
            .send({ tag: 'e2e-v2-bad', environment: 'development' });
        assert.equal(dep2.status, 202);

        let healthAttempt = 0;
        await runOneCycle(pool, {
            runDeploymentTransaction: (opts) =>
                runDeploymentTransaction({
                    ...opts,
                    healthAttempts: 15,
                    healthIntervalMs: 1000,
                    healthVerifier: async (hOpts) => {
                        healthAttempt += 1;
                        if (healthAttempt === 1) {
                            return { status: 'unhealthy', checks: [{ endpoint: '/health', status: 'unhealthy', error: 'Simulated E2E failure' }] };
                        }
                        return verifyHealth(hOpts);
                    }
                })
        });

        const dep2Check = await request(app)
            .get(`/api/deployments/${dep2.body.deployment.id}`)
            .set('Authorization', `Bearer ${token}`);
        assert.equal(dep2Check.body.deployment.status, 'rolled_back');
        assert.equal(dep2Check.body.rollbacks.length, 1);
        assert.equal(dep2Check.body.rollbacks[0].target_image_reference, 'opspilot-fastapi-demo:e2e-v1');
        assert.equal(dep2Check.body.rollbacks[0].outcome, 'rolled_back');

        console.log('6. Verifying monitoring overview, logs, and audit trail...');
        const monRes = await request(app)
            .get('/api/monitoring/overview')
            .set('Authorization', `Bearer ${token}`);
        assert.equal(monRes.status, 200);
        assert.equal(monRes.body.summary.totalProjects, 2);
        assert.equal(monRes.body.summary.deployments.succeeded, 1);
        assert.equal(monRes.body.summary.deployments.rolled_back, 1);

        const auditRes = await request(app)
            .get('/api/audit')
            .set('Authorization', `Bearer ${token}`);
        assert.equal(auditRes.status, 200);
        assert.ok(auditRes.body.auditLogs.length >= 4);

        console.log('FULL PLATFORM E2E WORKFLOW PASSED!');
    } finally {
        await runDockerComposeDown();
        await pool.end();
    }
}

main().catch((err) => {
    console.error('FULL PLATFORM E2E WORKFLOW FAILED:', err);
    process.exit(1);
});
