const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'opspilot-unit-test-access-secret';
process.env.JWT_REFRESH_SECRET = 'opspilot-unit-test-refresh-secret';

const pool = require('../src/config/db');
const { createApp } = require('../src/app');

const app = createApp();

function makeToken(role = 'developer', userId = '11111111-1111-4111-8111-111111111111') {
    return jwt.sign(
        { sub: userId, email: `${role}@opspilot.local`, name: role, role, type: 'access' },
        process.env.JWT_SECRET,
        { expiresIn: '15m' }
    );
}

test('GET /api/health returns 200 without authentication', async () => {
    const res = await request(app).get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'healthy');
});

test('GET /metrics returns Prometheus exposition metrics', async () => {
    const res = await request(app).get('/metrics');
    assert.equal(res.status, 200);
    assert.match(res.text, /opspilot_api_requests_total/);
});

test('POST /api/auth/register assigns admin to first user and returns tokens', async (t) => {
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('SELECT id FROM users WHERE email')) {
            return { rows: [] };
        }
        if (sql.includes('SELECT COUNT(*)::int AS total FROM users')) {
            return { rows: [{ total: 0 }] };
        }
        if (sql.includes('INSERT INTO users')) {
            return {
                rows: [{
                    id: '11111111-1111-4111-8111-111111111111',
                    name: 'First Admin',
                    email: 'admin@opspilot.local',
                    role: 'admin',
                    is_active: true,
                    created_at: new Date().toISOString()
                }]
            };
        }
        if (sql.includes('INSERT INTO refresh_tokens') || sql.includes('INSERT INTO audit_logs')) {
            return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
    });

    const res = await request(app)
        .post('/api/auth/register')
        .send({
            name: 'First Admin',
            email: 'admin@opspilot.local',
            password: 'StrongPassword123'
        });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'admin');
    assert.ok(res.body.accessToken);
    assert.ok(res.body.refreshToken);
});

test('POST /api/auth/login authenticates valid user and rejects wrong password', async (t) => {
    const hash = await bcrypt.hash('CorrectPassword123', 10);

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
        return { rows: [] };
    });

    const badRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'dev@opspilot.local', password: 'WrongPassword' });
    assert.equal(badRes.status, 401);

    const okRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'dev@opspilot.local', password: 'CorrectPassword123' });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.body.accessToken);
});

test('RBAC blocks viewer from triggering builds and blocks developer from approving', async () => {
    const viewerToken = makeToken('viewer');
    const devToken = makeToken('developer');

    const buildRes = await request(app)
        .post('/api/projects/11111111-1111-4111-8111-111111111111/build')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({ tag: 'v1.0.0' });
    assert.equal(buildRes.status, 403);

    const approveRes = await request(app)
        .post('/api/approvals/11111111-1111-4111-8111-111111111111/approve')
        .set('Authorization', `Bearer ${devToken}`)
        .send({ note: 'self approve' });
    assert.equal(approveRes.status, 403);

    const usersRes = await request(app)
        .get('/api/users')
        .set('Authorization', `Bearer ${devToken}`);
    assert.equal(usersRes.status, 403);
});

test('POST /api/auth/refresh rotates refresh token and rejects revoked tokens', async (t) => {
    const refreshToken = jwt.sign(
        { sub: '11111111-1111-4111-8111-111111111111', jti: 'tok-1', type: 'refresh' },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: '7d' }
    );

    let callCount = 0;
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM refresh_tokens rt')) {
            callCount += 1;
            return {
                rows: [{
                    id: 'tok-1',
                    user_id: '11111111-1111-4111-8111-111111111111',
                    expires_at: new Date(Date.now() + 60000).toISOString(),
                    revoked_at: callCount > 1 ? new Date().toISOString() : null,
                    name: 'Admin',
                    email: 'admin@opspilot.local',
                    role: 'admin',
                    is_active: true
                }]
            };
        }
        return { rows: [] };
    });

    const okRes = await request(app)
        .post('/api/auth/refresh')
        .send({ refreshToken });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.body.accessToken);
    assert.ok(okRes.body.refreshToken);

    const revokedRes = await request(app)
        .post('/api/auth/refresh')
        .send({ refreshToken });
    assert.equal(revokedRes.status, 401);
    assert.equal(revokedRes.body.error.code, 'REVOKED_REFRESH_TOKEN');
});
