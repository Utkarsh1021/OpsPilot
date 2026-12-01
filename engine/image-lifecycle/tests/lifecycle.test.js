
const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runImageLifecycle
} = require('../src/lifecycle');

const successfulBuild = {
    project: 'TaskFlow',
    slug: 'taskflow',
    runtime: 'node',
    image: 'opspilot-taskflow:test-1',
    status: 'success',
    exitCode: 0
};

const imageDetails = {
    imageId: 'sha256:123456',
    architecture: 'amd64',
    operatingSystem: 'linux'
};

test('completes the image lifecycle successfully', async () => {
    let inspectedImage;

    const result = await runImageLifecycle({
        configPath: 'configs/projects/taskflow.yaml',
        tag: 'test-1',

        buildImage: async options => {
            assert.equal(
                options.configPath,
                'configs/projects/taskflow.yaml'
            );
            assert.equal(options.tag, 'test-1');
            return successfulBuild;
        },

        inspectImage: async image => {
            inspectedImage = image;
            return imageDetails;
        }
    });

    assert.equal(result.status, 'success');
    assert.equal(result.project, 'TaskFlow');
    assert.equal(result.image, 'opspilot-taskflow:test-1');
    assert.deepEqual(result.inspection, imageDetails);
    assert.equal(inspectedImage, successfulBuild.image);
});

test('does not inspect an image when the build fails', async () => {
    let inspectionCalled = false;

    const failedBuild = {
        status: 'failed',
        exitCode: 1
    };

    const result = await runImageLifecycle({
        configPath: 'configs/projects/taskflow.yaml',

        buildImage: async () => failedBuild,

        inspectImage: async () => {
            inspectionCalled = true;
            return imageDetails;
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'build');
    assert.equal(result.build, failedBuild);
    assert.equal(inspectionCalled, false);
});

test('handles Docker build execution errors', async () => {
    const result = await runImageLifecycle({
        configPath: 'configs/projects/taskflow.yaml',

        buildImage: async () => {
            throw new Error('Docker daemon unavailable.');
        },

        inspectImage: async () => {
            assert.fail('Inspection must not run after a build error.');
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'build');
    assert.match(result.error, /Docker daemon unavailable/);
});

test('preserves build details when image inspection fails', async () => {
    const result = await runImageLifecycle({
        configPath: 'configs/projects/taskflow.yaml',

        buildImage: async () => successfulBuild,

        inspectImage: async () => {
            throw new Error('Image inspection failed.');
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'inspection');
    assert.equal(result.build, successfulBuild);
    assert.equal(result.image, successfulBuild.image);
    assert.match(result.error, /Image inspection failed/);
});

test('rejects a missing project configuration path', async () => {
    await assert.rejects(
        runImageLifecycle({
            configPath: ''
        }),
        /project configuration path is required/
    );
});
