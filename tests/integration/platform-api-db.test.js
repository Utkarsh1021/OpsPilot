const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('../../services/api/node_modules/supertest');

process.env.NODE_ENV = 'test';
process.env.DB_HOST = process.env.TEST_DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.TEST_DB_PORT || '5436';
process.env.DB_NAME = process.env.TEST_DB_NAME || 'opspilot_test';
process.env.DB_USER = process.env.TEST_DB_USER || 'opspilot_test';
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD || 'opspilot_test_pw';
process.env.JWT_SECRET = 'opspilot-integration-access-secret';
process.env.JWT_REFRESH_SECRET = 'opspilot-integration-refresh-secret';

const pool = require('../../services/api/src/config/db');
const { createApp } = require('../../services/api/src/app');
const { runMigrations } = require('../../database/migrate');
const { runOneCycle } = require('../../services/worker/src/worker');

const app = createApp();

before(async () => {
    await runMigrations(pool, { info: () => {} });
});

after(async () => {
    await pool.end();
});

test('end-to-end DB integration: auth -> project register -> build -> worker -> prod approval -> audit', async () => {
    // 1. Register first user (admin) and second user (developer)
    const adminReg = await request(app)
        .post('/api/auth/register')
        .send({ name: 'Platform Admin', email: 'admin-it@opspilot.local', password: 'AdminPassword123' });
    assert.equal(adminReg.status, 201);
    assert.equal(adminReg.body.user.role, 'admin');
    const adminToken = adminReg.body.accessToken;

    const devReg = await request(app)
        .post('/api/auth/register')
        .send({ name: 'App Dev', email: 'dev-it@opspilot.local', password: 'DevPassword123' });
    assert.equal(devReg.status, 201);
    assert.equal(devReg.body.user.role, 'developer');
    const devToken = devReg.body.accessToken;

    // 2. Register FastAPI Demo & TaskFlow projects from repo configs
    const fastapiReg = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ configPath: 'configs/projects/fastapi-demo.yaml' });
    assert.equal(fastapiReg.status, 201);
    const fastapiId = fastapiReg.body.project.id;

    const taskflowReg = await request(app)
        .post('/api/projects')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ configPath: 'configs/projects/taskflow.yaml' });
    assert.equal(taskflowReg.status, 201);

    // 3. Validate registered project
    const valRes = await request(app)
        .post(`/api/projects/${fastapiId}/validate`)
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(valRes.status, 200);
    assert.equal(valRes.body.validation.valid, true);

    // 4. Queue build and process via real worker against PostgreSQL
    const buildRes = await request(app)
        .post(`/api/projects/${fastapiId}/build`)
        .set('Authorization', `Bearer ${devToken}`)
        .send({ tag: 'it-v1.0.0' });
    assert.equal(buildRes.status, 202);
    const buildJobId = buildRes.body.jobId;

    const processedBuild = await runOneCycle(pool, {
        runImageLifecycle: async () => ({
            status: 'success',
            image: 'opspilot-fastapi-demo:it-v1.0.0',
            build: { durationMs: 320 },
            inspection: { imageId: 'sha256:integration123', repoDigests: [] }
        })
    });
    assert.equal(processedBuild, true);

    const buildCheck = await request(app)
        .get(`/api/builds/${buildRes.body.build.id}`)
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(buildCheck.status, 200);
    assert.equal(buildCheck.body.build.status, 'succeeded');
    assert.equal(buildCheck.body.build.image_id, 'sha256:integration123');

    const logsCheck = await request(app)
        .get(`/api/jobs/${buildJobId}/logs`)
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(logsCheck.status, 200);
    assert.ok(logsCheck.body.logs.length >= 2);

    // 5. Production deployment requires approval, developer cannot approve, admin approves, worker runs deploy + rollback
    const prodDeploy = await request(app)
        .post(`/api/projects/${fastapiId}/deploy`)
        .set('Authorization', `Bearer ${devToken}`)
        .send({ tag: 'it-v1.0.0', environment: 'production', reason: 'Integration check' });
    assert.equal(prodDeploy.status, 202);
    assert.equal(prodDeploy.body.approvalRequired, true);
    const approvalId = prodDeploy.body.approval.id;

    const devApprove = await request(app)
        .post(`/api/approvals/${approvalId}/approve`)
        .set('Authorization', `Bearer ${devToken}`)
        .send({ note: 'Unauthorized self-approval' });
    assert.equal(devApprove.status, 403);

    const adminApprove = await request(app)
        .post(`/api/approvals/${approvalId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: 'Approved in integration test' });
    assert.equal(adminApprove.status, 200);
    assert.equal(adminApprove.body.approval.status, 'approved');

    let observedBaseUrl = null;
    const processedDeploy = await runOneCycle(pool, {
        runDeploymentTransaction: async (opts) => {
            observedBaseUrl = opts.baseUrl;
            return {
                status: 'rolled_back',
                stage: 'rollback',
                image: 'opspilot-fastapi-demo:it-v1.0.0',
                imageId: 'sha256:integration123',
                previousImage: 'opspilot-fastapi-demo:it-v0.9.0',
                previousImageId: 'sha256:prev090',
                durationMs: 410,
                error: 'Simulated health check failure',
                deployment: { health: { status: 'unhealthy' } },
                rollback: {
                    outcome: 'rolled_back',
                    targetImage: 'opspilot-fastapi-demo:it-v0.9.0',
                    targetImageId: 'sha256:prev090',
                    durationMs: 210,
                    health: { status: 'healthy' }
                }
            };
        }
    });
    assert.equal(processedDeploy, true);
    assert.equal(observedBaseUrl, 'http://127.0.0.1:8001');

    const rollbacksRes = await request(app)
        .get(`/api/rollbacks?projectId=${fastapiId}`)
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(rollbacksRes.status, 200);
    assert.equal(rollbacksRes.body.rollbacks.length, 1);
    assert.equal(rollbacksRes.body.rollbacks[0].outcome, 'rolled_back');

    // 6. Verify monitoring overview & audit logs reflect real DB state
    const overviewRes = await request(app)
        .get('/api/monitoring/overview')
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.body.summary.totalProjects, 2);
    assert.equal(overviewRes.body.summary.builds.succeeded, 1);
    assert.equal(overviewRes.body.summary.deployments.rolled_back, 1);

    const auditRes = await request(app)
        .get('/api/audit')
        .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.body.auditLogs.some(a => a.action === 'approval.approved'));
});
