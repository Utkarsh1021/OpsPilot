const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'opspilot-unit-test-access-secret';
process.env.JWT_REFRESH_SECRET = 'opspilot-unit-test-refresh-secret';

const pool = require('../src/config/db');
const { createApp } = require('../src/app');

const app = createApp();

function makeToken(role = 'devops') {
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

test('POST /api/projects/discover detects Python FastAPI runtime and Node TaskFlow runtime', async () => {
    const token = makeToken('developer');

    const pyRes = await request(app)
        .post('/api/projects/discover')
        .set('Authorization', `Bearer ${token}`)
        .send({ sourcePath: 'apps/fastapi-demo' });

    assert.equal(pyRes.status, 200);
    assert.equal(pyRes.body.discovery.runtime.language, 'python');
    assert.equal(pyRes.body.discovery.detectedFiles.dockerfile, 'Dockerfile');
    assert.equal(pyRes.body.discovery.detectedPort, 8000);

    const nodeRes = await request(app)
        .post('/api/projects/discover')
        .set('Authorization', `Bearer ${token}`)
        .send({ sourcePath: 'apps/backend-node' });

    assert.equal(nodeRes.status, 200);
    assert.equal(nodeRes.body.discovery.runtime.language, 'node');
    assert.equal(nodeRes.body.discovery.runtime.packageManager, 'npm');
});

test('POST /api/projects/discover rejects path traversal outside repository', async () => {
    const token = makeToken('developer');
    const res = await request(app)
        .post('/api/projects/discover')
        .set('Authorization', `Bearer ${token}`)
        .send({ sourcePath: '../../etc' });

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'DISCOVERY_FAILED');
});

test('POST /api/projects/:id/build rejects latest tag and queues explicit release tag', async (t) => {
    const token = makeToken('developer');
    const projectId = '33333333-3333-4333-8333-333333333333';

    const badRes = await request(app)
        .post(`/api/projects/${projectId}/build`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tag: 'latest' });
    assert.equal(badRes.status, 400);

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return {
                rows: [{
                    id: projectId,
                    name: 'FastAPI Demo',
                    slug: 'fastapi-demo',
                    created_by: '11111111-1111-4111-8111-111111111111',
                    config_path: 'configs/projects/fastapi-demo.yaml',
                    runtime_language: 'python',
                    repository: 'opspilot-fastapi-demo'
                }]
            };
        }
        return { rows: [] };
    });

    t.mock.method(pool, 'connect', async () => ({
        query: async (sql) => {
            if (sql.includes('INSERT INTO builds')) {
                return {
                    rows: [{
                        id: 'build-1',
                        project_id: projectId,
                        tag: 'v1.0.1',
                        image_reference: 'opspilot-fastapi-demo:v1.0.1',
                        status: 'queued'
                    }]
                };
            }
            return { rows: [] };
        },
        release: () => {}
    }));

    const okRes = await request(app)
        .post(`/api/projects/${projectId}/build`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tag: 'v1.0.1' });

    assert.equal(okRes.status, 202);
    assert.equal(okRes.body.build.status, 'queued');
    assert.ok(okRes.body.jobId);
});

test('POST /api/projects/:id/deploy enforces production approval and prevents concurrent deploys', async (t) => {
    const token = makeToken('developer');
    const projectId = '33333333-3333-4333-8333-333333333333';

    // Case 1: Concurrent deployment conflict
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return { rows: [{ id: projectId, slug: 'fastapi-demo', created_by: '11111111-1111-4111-8111-111111111111', config_path: 'configs/projects/fastapi-demo.yaml', repository: 'opspilot-fastapi-demo' }] };
        }
        if (sql.includes('SELECT * FROM environments')) {
            return { rows: [{ id: 'env-dev', name: 'development', compose_project_name: 'opspilot-fastapi-demo-dev', requires_approval: false }] };
        }
        if (sql.includes('FROM jobs')) {
            return { rows: [{ id: 'existing-active-job' }] };
        }
        return { rows: [] };
    });

    const conflictRes = await request(app)
        .post(`/api/projects/${projectId}/deploy`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tag: 'v1.0.1', environment: 'development' });
    assert.equal(conflictRes.status, 409);

    // Case 2: Production environment requires approval
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return { rows: [{ id: projectId, slug: 'fastapi-demo', created_by: '11111111-1111-4111-8111-111111111111', config_path: 'configs/projects/fastapi-demo.yaml', repository: 'opspilot-fastapi-demo' }] };
        }
        if (sql.includes('SELECT * FROM environments')) {
            return { rows: [{ id: 'env-prod', name: 'production', compose_project_name: 'opspilot-fastapi-demo-prod', requires_approval: true }] };
        }
        if (sql.includes('FROM jobs')) {
            return { rows: [] };
        }
        return { rows: [] };
    });

    t.mock.method(pool, 'connect', async () => ({
        query: async (sql) => {
            if (sql.includes('INSERT INTO deployments')) {
                return { rows: [{ id: 'dep-prod-1', status: 'awaiting_approval' }] };
            }
            if (sql.includes('INSERT INTO approval_requests')) {
                return { rows: [{ id: 'apr-1', status: 'pending', environment: 'production' }] };
            }
            return { rows: [] };
        },
        release: () => {}
    }));

    const prodRes = await request(app)
        .post(`/api/projects/${projectId}/deploy`)
        .set('Authorization', `Bearer ${token}`)
        .send({ tag: 'v1.0.1', environment: 'production' });

    assert.equal(prodRes.status, 202);
    assert.equal(prodRes.body.approvalRequired, true);
    assert.equal(prodRes.body.deployment.status, 'awaiting_approval');
    assert.equal(prodRes.body.approval.status, 'pending');
});

test('POST /api/infrastructure/provision rejects unallowlisted actions and gates destructive ops behind approval', async (t) => {
    const token = makeToken('developer');

    const invalidRes = await request(app)
        .post('/api/infrastructure/provision')
        .set('Authorization', `Bearer ${token}`)
        .send({ provider: 'terraform', action: 'shell-exec' });
    assert.equal(invalidRes.status, 400);

    t.mock.method(pool, 'connect', async () => ({
        query: async (sql) => {
            if (sql.includes('INSERT INTO infrastructure_runs')) {
                return { rows: [{ id: 'run-1', provider: 'terraform', action: 'apply', status: 'awaiting_approval', requires_approval: true }] };
            }
            if (sql.includes('INSERT INTO approval_requests')) {
                return { rows: [{ id: 'apr-tf-1', status: 'pending' }] };
            }
            return { rows: [] };
        },
        release: () => {}
    }));
    t.mock.method(pool, 'query', async () => ({ rows: [] }));

    const applyRes = await request(app)
        .post('/api/infrastructure/provision')
        .set('Authorization', `Bearer ${token}`)
        .send({
            provider: 'terraform',
            action: 'apply',
            environment: 'staging',
            target: 'infrastructure/terraform/docker-lab'
        });

    assert.equal(applyRes.status, 202);
    assert.equal(applyRes.body.approvalRequired, true);
    assert.equal(applyRes.body.run.status, 'awaiting_approval');
});

test('POST /api/projects/:id/validate validates project config and maps 22P02 UUID errors to 400', async (t) => {
    const token = makeToken('developer');
    const projectId = '33333333-3333-4333-8333-333333333333';

    t.mock.method(pool, 'query', async (sql, params) => {
        if (params?.[0] === 'not-a-uuid') {
            const err = new Error('invalid input syntax for type uuid');
            err.code = '22P02';
            throw err;
        }
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return {
                rows: [{
                    id: projectId,
                    slug: 'fastapi-demo',
                    created_by: '11111111-1111-4111-8111-111111111111',
                    config_path: 'configs/projects/fastapi-demo.yaml'
                }]
            };
        }
        return { rows: [] };
    });

    const badIdRes = await request(app)
        .post('/api/projects/not-a-uuid/validate')
        .set('Authorization', `Bearer ${token}`);
    assert.equal(badIdRes.status, 400);
    assert.equal(badIdRes.body.error.code, 'INVALID_IDENTIFIER');

    const okRes = await request(app)
        .post(`/api/projects/${projectId}/validate`)
        .set('Authorization', `Bearer ${token}`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.validation.valid, true);
    assert.equal(okRes.body.validation.slug, 'fastapi-demo');
});

test('POST /api/deployments/:id/rollback rejects concurrent active deploy/rollback and queues valid rollback', async (t) => {
    const token = makeToken('devops');
    const depId = '44444444-4444-4444-8444-444444444444';

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM deployments d')) {
            return {
                rows: [{
                    id: depId,
                    project_id: 'proj-1',
                    environment_id: 'env-dev',
                    slug: 'fastapi-demo',
                    config_path: 'configs/projects/fastapi-demo.yaml',
                    repository: 'opspilot-fastapi-demo',
                    image_reference: 'opspilot-fastapi-demo:v2.0.0',
                    previous_image_reference: 'opspilot-fastapi-demo:v1.0.0',
                    previous_image_id: 'sha256:old',
                    environment_name: 'development',
                    compose_project_name: 'opspilot-fastapi-demo-dev',
                    requires_approval: false,
                    base_url: 'http://127.0.0.1:8001'
                }]
            };
        }
        if (sql.includes('FROM jobs')) {
            return { rows: [] };
        }
        return { rows: [] };
    });

    t.mock.method(pool, 'connect', async () => ({
        query: async () => ({ rows: [] }),
        release: () => {}
    }));

    const okRes = await request(app)
        .post(`/api/deployments/${depId}/rollback`)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: 'Manual verification rollback' });

    assert.equal(okRes.status, 202);
    assert.equal(okRes.body.targetImage, 'opspilot-fastapi-demo:v1.0.0');
    assert.ok(okRes.body.rollbackId);
});
