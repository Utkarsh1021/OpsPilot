const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    acquireDeploymentLock,
    releaseDeploymentLock,
    recordDeployment,
    getDeploymentHistory,
    getRollbackHistory,
    getLatestRelease
} = require('../src/releases');

test('records deployment and rollback history with pagination', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-releases-'));

    try {
        recordDeployment({
            project: 'FastAPI Demo',
            slug: 'fastapi-demo',
            environment: 'staging',
            tag: 'v1.0.0',
            imageReference: 'opspilot-fastapi-demo:v1.0.0',
            imageId: 'sha256:111',
            status: 'success',
            stage: 'complete',
            startedAt: '2026-12-02T10:00:00.000Z',
            completedAt: '2026-12-02T10:00:10.000Z',
            durationMs: 10000
        }, { storeRoot: tmpDir });

        recordDeployment({
            project: 'FastAPI Demo',
            slug: 'fastapi-demo',
            environment: 'staging',
            tag: 'v2.0.0',
            imageReference: 'opspilot-fastapi-demo:v2.0.0',
            imageId: 'sha256:222',
            previousImageReference: 'opspilot-fastapi-demo:v1.0.0',
            previousImageId: 'sha256:111',
            status: 'rolled_back',
            stage: 'rollback',
            startedAt: '2026-12-02T10:05:00.000Z',
            completedAt: '2026-12-02T10:05:20.000Z',
            durationMs: 20000,
            rollback: {
                outcome: 'rolled_back',
                targetImage: 'opspilot-fastapi-demo:v1.0.0',
                targetImageId: 'sha256:111',
                startedAt: '2026-12-02T10:05:10.000Z',
                completedAt: '2026-12-02T10:05:20.000Z',
                durationMs: 10000
            },
            error: 'Health verification failed'
        }, { storeRoot: tmpDir });

        const history = getDeploymentHistory({
            slug: 'fastapi-demo',
            environment: 'staging',
            limit: 1,
            offset: 0,
            storeRoot: tmpDir
        });

        assert.equal(history.total, 2);
        assert.equal(history.items.length, 1);
        assert.equal(history.items[0].status, 'rolled_back');

        const rollbacks = getRollbackHistory({
            slug: 'fastapi-demo',
            environment: 'staging',
            storeRoot: tmpDir
        });

        assert.equal(rollbacks.total, 1);
        assert.equal(rollbacks.items[0].targetImageReference, 'opspilot-fastapi-demo:v1.0.0');

        const latest = getLatestRelease({
            slug: 'fastapi-demo',
            environment: 'staging',
            storeRoot: tmpDir
        });

        assert.equal(latest.tag, 'v1.0.0');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('prevents concurrent deployments for the same project and environment', () => {
    const lockKey = acquireDeploymentLock({
        slug: 'fastapi-demo',
        environment: 'production'
    });

    try {
        assert.throws(
            () => acquireDeploymentLock({
                slug: 'fastapi-demo',
                environment: 'production'
            }),
            /Concurrent deployment already in progress/
        );

        // Different environment is allowed concurrently
        const stagingLock = acquireDeploymentLock({
            slug: 'fastapi-demo',
            environment: 'staging'
        });
        releaseDeploymentLock(stagingLock);
    } finally {
        releaseDeploymentLock(lockKey);
    }

    // Re-acquiring after release succeeds
    const nextLock = acquireDeploymentLock({
        slug: 'fastapi-demo',
        environment: 'production'
    });
    releaseDeploymentLock(nextLock);
});
