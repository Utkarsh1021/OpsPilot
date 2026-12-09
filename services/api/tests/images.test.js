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

test('GET /api/images requires authentication and enqueues image_list job with HTTP 202', async (t) => {
    const unauthRes = await request(app).get('/api/images');
    assert.equal(unauthRes.status, 401);

    const inserted = [];
    t.mock.method(pool, 'connect', async () => ({
        query: async (sql, params) => {
            inserted.push({ sql, params });
            return { rows: [] };
        },
        release() {}
    }));

    const token = makeToken('viewer');
    const res = await request(app)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

    assert.equal(res.status, 202);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'queued');
    assert.ok(res.body.jobId);
    assert.ok(inserted.some(q => q.sql.includes("VALUES ($1, 'image_list', 'queued'")));
});

test('GET /api/images deduplicates active queued/running image_list job', async (t) => {
    const existingId = '22222222-2222-4222-8222-222222222222';
    t.mock.method(pool, 'connect', async () => ({
        query: async (sql) => {
            if (sql.includes("WHERE type = 'image_list' AND status IN ('queued', 'running')")) {
                return { rows: [{ id: existingId, status: 'running' }] };
            }
            return { rows: [] };
        },
        release() {}
    }));

    const token = makeToken('viewer');
    const res = await request(app)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);

    assert.equal(res.status, 202);
    assert.equal(res.body.jobId, existingId);
    assert.equal(res.body.status, 'running');
    assert.equal(res.body.deduplicated, true);
});

test('POST /api/images/cleanup enforces RBAC, defaults dryRun to true, and supports explicit dryRun: false', async (t) => {
    const devToken = makeToken('developer');
    const forbiddenRes = await request(app)
        .post('/api/images/cleanup')
        .set('Authorization', `Bearer ${devToken}`)
        .send({});
    assert.equal(forbiddenRes.status, 403);

    const inserted = [];
    const audits = [];
    t.mock.method(pool, 'connect', async () => ({
        query: async (sql, params) => {
            inserted.push({ sql, params });
            return { rows: [] };
        },
        release() {}
    }));
    t.mock.method(pool, 'query', async (sql, params) => {
        if (sql.includes('INSERT INTO audit_logs')) {
            audits.push(params);
        }
        return { rows: [] };
    });

    const devopsToken = makeToken('devops');
    const dryRes = await request(app)
        .post('/api/images/cleanup')
        .set('Authorization', `Bearer ${devopsToken}`)
        .send({});

    assert.equal(dryRes.status, 202);
    assert.equal(dryRes.body.dryRun, true);
    assert.equal(dryRes.body.status, 'queued');
    assert.ok(dryRes.body.jobId);
    const dryInsert = inserted.find(q => q.sql.includes("VALUES ($1, 'image_cleanup', 'queued'"));
    assert.equal(JSON.parse(dryInsert.params[1]).dryRun, true);
    assert.equal(audits.length, 1);

    const adminToken = makeToken('admin');
    const liveRes = await request(app)
        .post('/api/images/cleanup')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ dryRun: false, keepReferences: ['opspilot-api:v1'] });

    assert.equal(liveRes.status, 202);
    assert.equal(liveRes.body.dryRun, false);
    const liveInsert = inserted.filter(q => q.sql.includes("VALUES ($1, 'image_cleanup', 'queued'"))[1];
    assert.equal(JSON.parse(liveInsert.params[1]).dryRun, false);
    assert.deepEqual(JSON.parse(liveInsert.params[1]).keepReferences, ['opspilot-api:v1']);
});
