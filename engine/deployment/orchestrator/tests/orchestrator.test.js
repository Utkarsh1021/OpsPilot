const test = require('node:test');
const assert = require('node:assert/strict');

const {
    deployProject
} = require('../src/orchestrator');

const CONFIG = 'configs/projects/fastapi-demo.yaml';
const TAG = 'release-20261202';
const IMAGE = 'opspilot-fastapi-demo:release-20261202';

const successfulLifecycle = {
    status: 'success',
    project: 'FastAPI Demo',
    slug: 'fastapi-demo',
    image: IMAGE,
    inspection: {
        imageId: 'sha256:123456'
    }
};

const successfulDeployment = {
    status: 'success',
    stage: 'health',
    project: 'FastAPI Demo',
    health: {
        status: 'healthy'
    }
};

test('completes the complete deployment workflow', async () => {
    let lifecycleOptions;
    let deploymentOptions;

    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async options => {
            lifecycleOptions = options;
            return successfulLifecycle;
        },

        deploy: async options => {
            deploymentOptions = options;
            return successfulDeployment;
        }
    });

    assert.equal(result.status, 'success');
    assert.equal(result.stage, 'complete');
    assert.equal(result.image, IMAGE);

    assert.deepEqual(lifecycleOptions, {
        configPath: CONFIG,
        tag: TAG
    });

    assert.deepEqual(deploymentOptions, {
        configPath: CONFIG,
        imageReference: IMAGE
    });

    assert.equal(result.deployment.status, 'success');
});

test('does not deploy when image lifecycle fails', async () => {
    let deploymentCalled = false;

    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async () => ({
            status: 'failed',
            stage: 'build',
            error: 'Docker build failed'
        }),

        deploy: async () => {
            deploymentCalled = true;
            return successfulDeployment;
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'image-lifecycle');
    assert.equal(deploymentCalled, false);
});

test('does not deploy when image inspection fails', async () => {
    let deploymentCalled = false;

    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async () => ({
            status: 'failed',
            stage: 'inspection',
            error: 'Image inspection failed'
        }),

        deploy: async () => {
            deploymentCalled = true;
            return successfulDeployment;
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'image-lifecycle');
    assert.equal(deploymentCalled, false);
});

test('reports deployment failure', async () => {
    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async () => successfulLifecycle,

        deploy: async () => ({
            status: 'failed',
            stage: 'health',
            error: 'Health verification failed'
        })
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'deployment');
    assert.equal(result.image, IMAGE);
    assert.equal(result.deployment.stage, 'health');
});

test('handles lifecycle execution errors', async () => {
    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async () => {
            throw new Error('Docker daemon unavailable');
        },

        deploy: async () => {
            assert.fail('Deployment must not execute');
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'image-lifecycle');
    assert.equal(result.error, 'Docker daemon unavailable');
});

test('handles deployment execution errors', async () => {
    const result = await deployProject({
        configPath: CONFIG,
        tag: TAG,

        runLifecycle: async () => successfulLifecycle,

        deploy: async () => {
            throw new Error('Compose execution failed');
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'deployment');
    assert.equal(result.error, 'Compose execution failed');
});

test('rejects a missing configuration path', async () => {
    await assert.rejects(
        deployProject({
            configPath: '',
            tag: TAG
        }),
        /Project configuration path is required/
    );
});

test('rejects a missing release tag', async () => {
    await assert.rejects(
        deployProject({
            configPath: CONFIG
        }),
        /explicit release tag/
    );
});

test('rejects the latest tag', async () => {
    await assert.rejects(
        deployProject({
            configPath: CONFIG,
            tag: 'latest'
        }),
        /latest tag is not allowed/
    );
});

test('rejects invalid release tags', async () => {
    await assert.rejects(
        deployProject({
            configPath: CONFIG,
            tag: 'release;rm-rf'
        }),
        /explicit release tag/
    );
});