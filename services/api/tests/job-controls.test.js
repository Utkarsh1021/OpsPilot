const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-access-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';

const pool = require('../src/config/db');
const { createApp } = require('../src/app');

function makeToken(role = 'developer', userId = '00000000-0000-0000-0000-000000000555') {
    return jwt.sign(
        { sub: userId, email: `${role}@opspilot.test`, role, name: `Test ${role}`, type: 'access' },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
    );
}

test('POST /api/jobs/:id/cancel cancels running jobs and updates linked build/deploy state', async (t) => {
    const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userId = '00000000-0000-0000-0000-000000000555';
    const queries = [];

    t.mock.method(pool, 'query', async (sql, params) => {
        queries.push({ sql, params });
        if (sql.includes('FROM jobs j') && sql.includes('WHERE j.id = $1')) {
            return {
                rows: [{ id: jobId, type: 'build', status: 'running', requested_by: userId, project_created_by: userId }]
            };
        }
        if (sql.includes("SET status = 'cancelled'") && sql.includes('WHERE id = $1')) {
            return { rows: [{ id: jobId, type: 'build', status: 'cancelled' }] };
        }
        return { rows: [] };
    });

    const app = createApp();
    const res = await request(app)
        .post(`/api/jobs/${jobId}/cancel`)
        .set('Authorization', `Bearer ${makeToken('developer', userId)}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.job.status, 'cancelled');
    assert.ok(queries.some((q) => q.sql.includes("UPDATE builds SET status = 'cancelled'")));
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO job_logs")));
});

test('POST /api/jobs/cancel-all cancels active jobs scoped to user or all for admin', async (t) => {
    const job1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes("UPDATE jobs j") && sql.includes("SET status = 'cancelled'")) {
            return { rows: [{ id: job1, type: 'image_list' }] };
        }
        return { rows: [] };
    });

    const app = createApp();
    const res = await request(app)
        .post('/api/jobs/cancel-all')
        .set('Authorization', `Bearer ${makeToken('admin')}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.cancelledCount, 1);
    assert.deepEqual(res.body.cancelledJobIds, [job1]);
});

test('POST /api/jobs/:id/retry retries failed jobs and prevents duplicate active execution', async (t) => {
    const origJobId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const userId = '00000000-0000-0000-0000-000000000555';

    // Case 1: Duplicate active job exists -> 409
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM jobs j') && sql.includes('WHERE j.id = $1')) {
            return {
                rows: [{
                    id: origJobId,
                    project_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                    type: 'build',
                    status: 'failed',
                    payload: { tag: 'v1.0.0' },
                    requested_by: userId,
                    project_created_by: userId,
                    repository: 'opspilot-demo',
                    runtime_language: 'node'
                }]
            };
        }
        if (sql.includes("status IN ('queued', 'running', 'awaiting_approval')")) {
            return { rows: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', status: 'running' }] };
        }
        return { rows: [] };
    });

    const app = createApp();
    const dupRes = await request(app)
        .post(`/api/jobs/${origJobId}/retry`)
        .set('Authorization', `Bearer ${makeToken('developer', userId)}`);
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.error.code, 'DUPLICATE_ACTIVE_JOB');

    // Case 2: No active duplicate -> 202 and inserts new queued job
    t.mock.restoreAll();
    t.mock.method(pool, 'query', async (sql) => {
        if (sql.includes('FROM jobs j') && sql.includes('WHERE j.id = $1')) {
            return {
                rows: [{
                    id: origJobId,
                    project_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                    type: 'build',
                    status: 'cancelled',
                    payload: { tag: 'v1.0.0' },
                    requested_by: userId,
                    project_created_by: userId,
                    repository: 'opspilot-demo',
                    runtime_language: 'node'
                }]
            };
        }
        return { rows: [] };
    });
    t.mock.method(pool, 'connect', async () => ({
        query: async (sql, params) => {
            if (sql.includes('INSERT INTO jobs')) {
                return { rows: [{ id: params[0], type: params[2], status: 'queued' }] };
            }
            return { rows: [] };
        },
        release() {}
    }));

    const okRes = await request(app)
        .post(`/api/jobs/${origJobId}/retry`)
        .set('Authorization', `Bearer ${makeToken('developer', userId)}`);
    assert.equal(okRes.status, 202);
    assert.equal(okRes.body.success, true);
    assert.ok(okRes.body.jobId);
    assert.equal(okRes.body.job.status, 'queued');
});
