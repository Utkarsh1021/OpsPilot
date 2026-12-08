const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    runDeploymentTransaction
} = require('../src/transaction');
const {
    getDeploymentHistory,
    getRollbackHistory
} = require('../../rollback/src/releases');

const CONFIG = 'configs/projects/fastapi-demo.yaml';
const TAG = 'release-20261202';
const IMAGE = 'opspilot-fastapi-demo:release-20261202';
const PREV_IMAGE = 'opspilot-fastapi-demo:release-20261201';

function createTempStore() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-tx-'));
}

function makeLifecycleSuccess() {
    return async () => ({
        status: 'success',
        project: 'FastAPI Demo',
        slug: 'fastapi-demo',
        runtime: 'python',
        image: IMAGE,
        inspection: {
            imageId: 'sha256:new222',
            repoDigests: ['opspilot-fastapi-demo@sha256:newdigest']
        }
    });
}

function makeComposeContext() {
    return async () => ({
        valid: true,
        project: 'FastAPI Demo',
        slug: 'fastapi-demo',
        projectName: 'opspilot-fastapi-demo',
        composeFile: '/repo/apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo'
    });
}

test('1. completes successful transactional deployment and commits release metadata', async () => {
    const tmpDir = createTempStore();
    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'found',
                imageReference: PREV_IMAGE,
                imageId: 'sha256:prev111',
                containerIds: ['c1'],
                replicaCount: 1
            }),
            deploy: async () => ({
                status: 'success',
                stage: 'health',
                health: { status: 'healthy', checks: [] }
            })
        });

        assert.equal(result.status, 'success');
        assert.equal(result.stage, 'complete');
        assert.equal(result.image, IMAGE);
        assert.equal(result.previousImage, PREV_IMAGE);
        assert.ok(result.releaseId);

        const history = getDeploymentHistory({ slug: 'fastapi-demo', storeRoot: tmpDir });
        assert.equal(history.total, 1);
        assert.equal(history.items[0].status, 'success');
        assert.equal(history.items[0].imageId, 'sha256:new222');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('2. handles failed image build without validating Compose or deploying', async () => {
    const tmpDir = createTempStore();
    let validateCalled = false;
    let deployCalled = false;

    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: async () => ({
                status: 'failed',
                stage: 'build',
                error: 'Docker build failed with exit code 1'
            }),
            validateCompose: async () => {
                validateCalled = true;
            },
            deploy: async () => {
                deployCalled = true;
            }
        });

        assert.equal(result.status, 'failed');
        assert.equal(result.stage, 'image-lifecycle');
        assert.equal(validateCalled, false);
        assert.equal(deployCalled, false);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('3. handles failed image inspection without deploying', async () => {
    const tmpDir = createTempStore();
    let deployCalled = false;

    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: async () => ({
                status: 'failed',
                stage: 'inspection',
                image: IMAGE,
                error: 'Image inspect failed'
            }),
            validateCompose: makeComposeContext(),
            deploy: async () => {
                deployCalled = true;
            }
        });

        assert.equal(result.status, 'failed');
        assert.equal(result.stage, 'inspection');
        assert.equal(deployCalled, false);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('4. stops on invalid Compose configuration before touching running containers', async () => {
    const tmpDir = createTempStore();
    let deployCalled = false;

    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: async () => {
                throw new Error('Compose config invalid');
            },
            deploy: async () => {
                deployCalled = true;
            }
        });

        assert.equal(result.status, 'failed');
        assert.equal(result.stage, 'compose-validation');
        assert.equal(deployCalled, false);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('5. triggers rollback on deployment command failure when previous image exists', async () => {
    const tmpDir = createTempStore();
    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'found',
                imageReference: PREV_IMAGE,
                imageId: 'sha256:prev111',
                containerIds: ['c1'],
                replicaCount: 1
            }),
            deploy: async ({ imageReference }) => {
                if (imageReference === IMAGE) {
                    return {
                        status: 'failed',
                        stage: 'deploy',
                        error: 'docker compose up failed'
                    };
                }
                return {
                    status: 'success',
                    stage: 'health',
                    health: { status: 'healthy' }
                };
            },
            rollback: async ({ previousImage }) => ({
                outcome: 'rolled_back',
                targetImage: previousImage,
                targetImageId: 'sha256:prev111',
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 10,
                health: { status: 'healthy' }
            })
        });

        assert.equal(result.status, 'rolled_back');
        assert.equal(result.rollback.outcome, 'rolled_back');
        assert.equal(result.rollback.targetImage, PREV_IMAGE);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('6 & 7. triggers automatic rollback on health verification failure and records rollback history', async () => {
    const tmpDir = createTempStore();
    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'found',
                imageReference: PREV_IMAGE,
                imageId: 'sha256:prev111',
                containerIds: ['c1'],
                replicaCount: 1
            }),
            deploy: async ({ imageReference }) => {
                if (imageReference === IMAGE) {
                    return {
                        status: 'failed',
                        stage: 'health',
                        health: { status: 'unhealthy' },
                        error: 'Application health verification failed.'
                    };
                }
                return {
                    status: 'success',
                    stage: 'health',
                    health: { status: 'healthy' }
                };
            },
            rollback: async ({ previousImage, previousImageId }) => ({
                outcome: 'rolled_back',
                targetImage: previousImage,
                targetImageId: previousImageId,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 25,
                health: { status: 'healthy' }
            })
        });

        assert.equal(result.status, 'rolled_back');
        assert.equal(result.stage, 'rollback');
        assert.equal(result.rollback.outcome, 'rolled_back');

        const rollbacks = getRollbackHistory({ slug: 'fastapi-demo', storeRoot: tmpDir });
        assert.equal(rollbacks.total, 1);
        assert.equal(rollbacks.items[0].failedImageReference, IMAGE);
        assert.equal(rollbacks.items[0].targetImageReference, PREV_IMAGE);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('8. reports rollback_failed when rollback deployment fails', async () => {
    const tmpDir = createTempStore();
    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'found',
                imageReference: PREV_IMAGE,
                imageId: 'sha256:prev111',
                containerIds: ['c1'],
                replicaCount: 1
            }),
            deploy: async () => ({
                status: 'failed',
                stage: 'health',
                error: 'Unhealthy'
            }),
            rollback: async ({ previousImage }) => ({
                outcome: 'rollback_failed',
                stage: 'deploy',
                targetImage: previousImage,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 15,
                error: 'Rollback Compose command failed'
            })
        });

        assert.equal(result.status, 'rollback_failed');
        assert.equal(result.rollback.outcome, 'rollback_failed');
        assert.equal(result.rollback.stage, 'deploy');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('9. reports rollback_failed when rollback health verification fails', async () => {
    const tmpDir = createTempStore();
    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'found',
                imageReference: PREV_IMAGE,
                imageId: 'sha256:prev111',
                containerIds: ['c1'],
                replicaCount: 1
            }),
            deploy: async () => ({
                status: 'failed',
                stage: 'health',
                error: 'Unhealthy'
            }),
            rollback: async ({ previousImage }) => ({
                outcome: 'rollback_failed',
                stage: 'health',
                targetImage: previousImage,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 15,
                health: { status: 'unhealthy' },
                error: 'Restored application failed health verification'
            })
        });

        assert.equal(result.status, 'rollback_failed');
        assert.equal(result.rollback.stage, 'health');
        assert.equal(result.rollback.health.status, 'unhealthy');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('10. preserves failed first deployment when no previous image exists', async () => {
    const tmpDir = createTempStore();
    let rollbackCalled = false;

    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'none',
                imageReference: null,
                imageId: null,
                containerIds: [],
                replicaCount: 0,
                reason: 'No running containers found for Compose service.'
            }),
            deploy: async () => ({
                status: 'failed',
                stage: 'health',
                health: { status: 'unhealthy' },
                error: 'Application health verification failed.'
            }),
            rollback: async () => {
                rollbackCalled = true;
            }
        });

        assert.equal(result.status, 'rollback_unavailable');
        assert.equal(result.rollback.outcome, 'rollback_unavailable');
        assert.equal(rollbackCalled, false);
        assert.match(result.rollback.error, /preserving failed deployment/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('11. does not roll back when discovered previous image reference is invalid', async () => {
    const tmpDir = createTempStore();
    let rollbackCalled = false;

    try {
        const result = await runDeploymentTransaction({
            configPath: CONFIG,
            tag: TAG,
            storeRoot: tmpDir,
            runLifecycle: makeLifecycleSuccess(),
            validateCompose: makeComposeContext(),
            discoverPrevious: async () => ({
                status: 'invalid',
                imageReference: 'opspilot-fastapi-demo:latest',
                imageId: 'sha256:bad',
                containerIds: ['c1'],
                replicaCount: 1,
                error: 'Previous image cannot rely on the mutable latest tag.'
            }),
            deploy: async () => ({
                status: 'failed',
                stage: 'health',
                error: 'Health check failed'
            }),
            rollback: async () => {
                rollbackCalled = true;
            }
        });

        assert.equal(result.status, 'rollback_unavailable');
        assert.equal(result.rollback.outcome, 'rollback_unavailable');
        assert.equal(rollbackCalled, false);
        assert.match(result.rollback.error, /mutable latest tag/);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
