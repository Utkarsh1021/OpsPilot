const test = require('node:test');
const assert = require('node:assert/strict');

const {
    executeRollback
} = require('../src/rollback');

const CONFIG = 'configs/projects/fastapi-demo.yaml';
const PREV_IMAGE = 'opspilot-fastapi-demo:release-1';
const PREV_ID = 'sha256:prev111';

test('executes rollback successfully and verifies restored health', async () => {
    let deployedWith = null;

    const result = await executeRollback({
        configPath: CONFIG,
        previousImage: PREV_IMAGE,
        previousImageId: PREV_ID,
        inspectImage: async () => ({
            imageId: PREV_ID,
            repoDigests: []
        }),
        deploy: async (options) => {
            deployedWith = options;
            return {
                status: 'success',
                stage: 'health',
                health: { status: 'healthy', checks: [{ endpoint: '/health', status: 'healthy' }] }
            };
        }
    });

    assert.equal(result.outcome, 'rolled_back');
    assert.equal(result.targetImage, PREV_IMAGE);
    assert.equal(result.targetImageId, PREV_ID);
    assert.equal(deployedWith.imageReference, PREV_IMAGE);
    assert.equal(result.health.status, 'healthy');
});

test('returns rollback_unavailable when previous image is invalid or missing', async () => {
    const result = await executeRollback({
        configPath: CONFIG,
        previousImage: 'opspilot-fastapi-demo:latest'
    });

    assert.equal(result.outcome, 'rollback_unavailable');
    assert.match(result.error, /mutable latest tag/);
});

test('returns rollback_unavailable when previous image is missing locally', async () => {
    const result = await executeRollback({
        configPath: CONFIG,
        previousImage: PREV_IMAGE,
        inspectImage: async () => {
            throw new Error('Image not found');
        },
        deploy: async () => {
            assert.fail('deploy must not be called when rollback image is missing');
        }
    });

    assert.equal(result.outcome, 'rollback_unavailable');
    assert.match(result.error, /cannot be inspected locally/);
});

test('returns rollback_failed when rollback deploy command fails', async () => {
    const result = await executeRollback({
        configPath: CONFIG,
        previousImage: PREV_IMAGE,
        previousImageId: PREV_ID,
        inspectImage: async () => ({ imageId: PREV_ID }),
        deploy: async () => ({
            status: 'failed',
            stage: 'deploy',
            error: 'Compose up failed'
        })
    });

    assert.equal(result.outcome, 'rollback_failed');
    assert.equal(result.stage, 'deploy');
    assert.match(result.error, /Compose up failed/);
});

test('returns rollback_failed when rollback health verification fails', async () => {
    const result = await executeRollback({
        configPath: CONFIG,
        previousImage: PREV_IMAGE,
        previousImageId: PREV_ID,
        inspectImage: async () => ({ imageId: PREV_ID }),
        deploy: async () => ({
            status: 'failed',
            stage: 'health',
            health: { status: 'unhealthy' },
            error: 'Application health verification failed.'
        })
    });

    assert.equal(result.outcome, 'rollback_failed');
    assert.equal(result.stage, 'health');
    assert.equal(result.health.status, 'unhealthy');
});
