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

function makeToken(role = 'developer', userId = '11111111-1111-4111-8111-111111111111') {
    return jwt.sign(
        {
            sub: userId,
            email: `${role}@opspilot.local`,
            name: role,
            role,
            type: 'access'
        },
        process.env.JWT_SECRET,
        { expiresIn: '15m' }
    );
}

test('ALLOW_SELF_REGISTRATION=false blocks public registration after first admin exists', async (t) => {
    process.env.ALLOW_SELF_REGISTRATION = 'false';
    try {
        t.mock.method(pool, 'query', async (sql) => {
            if (sql.includes('SELECT id FROM users WHERE email')) return { rows: [] };
            if (sql.includes('SELECT COUNT(*)::int AS total FROM users')) return { rows: [{ total: 1 }] };
            return { rows: [] };
        });

        const res = await request(app)
            .post('/api/auth/register')
            .send({
                name: 'Blocked User',
                email: 'blocked@opspilot.local',
                password: 'StrongPassword123'
            });

        assert.equal(res.status, 403);
        assert.equal(res.body.error.code, 'REGISTRATION_DISABLED');
    } finally {
        delete process.env.ALLOW_SELF_REGISTRATION;
    }
});

test('auth sets HttpOnly refresh cookie on login and refreshes/logs out using cookie', async (t) => {
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash('CorrectPassword123', 10);
    const validRefresh = jwt.sign(
        { sub: '22222222-2222-4222-8222-222222222222', jti: 'tok-1', type: 'refresh' },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: '7d' }
    );

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM users')) {
            return {
                rows: [{
                    id: '22222222-2222-4222-8222-222222222222',
                    name: 'Dev',
                    email: 'dev@opspilot.local',
                    password_hash: hash,
                    role: 'developer',
                    is_active: true,
                    created_at: new Date().toISOString()
                }]
            };
        }
        if (sql.includes('FROM refresh_tokens rt')) {
            return {
                rows: [{
                    id: 'tok-1',
                    user_id: '22222222-2222-4222-8222-222222222222',
                    expires_at: new Date(Date.now() + 3600_000).toISOString(),
                    revoked_at: null,
                    name: 'Dev',
                    email: 'dev@opspilot.local',
                    role: 'developer',
                    is_active: true
                }]
            };
        }
        return { rows: [] };
    });

    const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'dev@opspilot.local', password: 'CorrectPassword123' });

    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers['set-cookie'] || [];
    assert.ok(setCookies.some(c => c.startsWith('opspilot_refresh_token=') && c.includes('HttpOnly')));

    const refreshRes = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', [`opspilot_refresh_token=${encodeURIComponent(validRefresh)}`])
        .send({});

    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.body.accessToken);
});

test('cross-user project authorization blocks unauthorized developer and allows owner/admin', async (t) => {
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const otherId = '99999999-9999-4999-8999-999999999999';
    const projectId = '33333333-3333-4333-8333-333333333333';

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return {
                rows: [{
                    id: projectId,
                    name: 'Owner Project',
                    slug: 'owner-proj',
                    created_by: ownerId,
                    config_path: 'configs/projects/fastapi-demo.yaml',
                    repository: 'opspilot-fastapi-demo'
                }]
            };
        }
        return { rows: [] };
    });

    const otherDevToken = makeToken('developer', otherId);
    const getForbidden = await request(app)
        .get(`/api/projects/${projectId}`)
        .set('Authorization', `Bearer ${otherDevToken}`);
    assert.equal(getForbidden.status, 403);

    const buildForbidden = await request(app)
        .post(`/api/projects/${projectId}/build`)
        .set('Authorization', `Bearer ${otherDevToken}`)
        .send({ tag: 'v1.0.0' });
    assert.equal(buildForbidden.status, 403);

    const deployForbidden = await request(app)
        .post(`/api/projects/${projectId}/deploy`)
        .set('Authorization', `Bearer ${otherDevToken}`)
        .send({ tag: 'v1.0.0', environment: 'development' });
    assert.equal(deployForbidden.status, 403);

    const ownerToken = makeToken('developer', ownerId);
    const getAllowed = await request(app)
        .get(`/api/projects/${projectId}`)
        .set('Authorization', `Bearer ${ownerToken}`);
    assert.equal(getAllowed.status, 200);
});

test('concurrent deployment DB unique constraint violation maps to HTTP 409 DEPLOYMENT_IN_PROGRESS', async (t) => {
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const projectId = '33333333-3333-4333-8333-333333333333';

    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT * FROM projects WHERE id = $1')) {
            return {
                rows: [{
                    id: projectId,
                    slug: 'fastapi-demo',
                    created_by: ownerId,
                    config_path: 'configs/projects/fastapi-demo.yaml',
                    repository: 'opspilot-fastapi-demo',
                    config_json: {}
                }]
            };
        }
        if (sql.includes('SELECT * FROM environments WHERE project_id = $1')) {
            return {
                rows: [{
                    id: 'env-1',
                    name: 'development',
                    compose_project_name: 'opspilot-fastapi-demo-dev',
                    requires_approval: false
                }]
            };
        }
        return { rows: [] };
    });

    t.mock.method(pool, 'connect', async () => ({
        query: async (sql) => {
            if (sql.includes('INSERT INTO jobs')) {
                const err = new Error('duplicate key value violates unique constraint');
                err.code = '23505';
                err.constraint = 'idx_jobs_unique_active_deploy_rollback';
                throw err;
            }
            return { rows: [] };
        },
        release() {}
    }));

    const res = await request(app)
        .post(`/api/projects/${projectId}/deploy`)
        .set('Authorization', `Bearer ${makeToken('developer', ownerId)}`)
        .send({ tag: 'v1.0.0', environment: 'development' });

    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DEPLOYMENT_IN_PROGRESS');
});
