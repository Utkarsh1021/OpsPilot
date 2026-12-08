const test = require('node:test');
const assert = require('node:assert/strict');

const {
    discoverPreviousImage,
    validatePreviousImageReferenceFormat
} = require('../src/discovery');

function createDiscoveryExecMock({
    psStdout = '',
    containers = [],
    inspectedImage = null,
    psError = null,
    inspectContainerError = null
} = {}) {
    const calls = [];

    const execFileImpl = (command, args, options, callback) => {
        calls.push({ command, args, options });

        if (args[0] === 'compose' && args.includes('ps')) {
            if (psError) {
                callback(psError, '', 'compose ps failed');
                return;
            }
            callback(null, psStdout, '');
            return;
        }

        if (args[0] === 'inspect') {
            if (inspectContainerError) {
                callback(inspectContainerError, '', 'docker inspect failed');
                return;
            }
            callback(null, JSON.stringify(containers), '');
            return;
        }

        if (args[0] === 'image' && args[1] === 'inspect') {
            if (!inspectedImage) {
                callback(new Error('No such image'), '', 'No such image');
                return;
            }
            callback(null, JSON.stringify([inspectedImage]), '');
            return;
        }

        callback(new Error(`Unexpected command: ${command} ${args.join(' ')}`), '', '');
    };

    return { execFileImpl, calls };
}

test('discovers valid previous image across multiple identical replicas', async () => {
    const { execFileImpl, calls } = createDiscoveryExecMock({
        psStdout: 'container-1\ncontainer-2\n',
        containers: [
            { Config: { Image: 'opspilot-fastapi-demo:v1.0.0' }, Image: 'sha256:aaa111' },
            { Config: { Image: 'opspilot-fastapi-demo:v1.0.0' }, Image: 'sha256:aaa111' }
        ],
        inspectedImage: {
            Id: 'sha256:aaa111',
            RepoTags: ['opspilot-fastapi-demo:v1.0.0'],
            RepoDigests: ['opspilot-fastapi-demo@sha256:digest111'],
            Created: '2026-12-01T10:00:00Z',
            Architecture: 'amd64',
            Os: 'linux',
            Size: 123456,
            Config: {}
        }
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'found');
    assert.equal(result.imageReference, 'opspilot-fastapi-demo:v1.0.0');
    assert.equal(result.imageId, 'sha256:aaa111');
    assert.deepEqual(result.repoDigests, ['opspilot-fastapi-demo@sha256:digest111']);
    assert.equal(result.replicaCount, 2);
    assert.deepEqual(result.containerIds, ['container-1', 'container-2']);
    for (const call of calls) {
        assert.equal(call.options.shell, false);
    }
});

test('returns none when no running containers exist', async () => {
    const { execFileImpl, calls } = createDiscoveryExecMock({
        psStdout: '\n'
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'none');
    assert.equal(result.imageReference, null);
    assert.equal(result.replicaCount, 0);
    assert.equal(calls.length, 1);
});

test('rejects mutable latest tag as previous image', async () => {
    const { execFileImpl } = createDiscoveryExecMock({
        psStdout: 'container-1\n',
        containers: [
            { Config: { Image: 'opspilot-fastapi-demo:latest' }, Image: 'sha256:aaa111' }
        ]
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'invalid');
    assert.match(result.error, /mutable latest tag/);
});

test('rejects previous image belonging to a different repository', async () => {
    const { execFileImpl } = createDiscoveryExecMock({
        psStdout: 'container-1\n',
        containers: [
            { Config: { Image: 'opspilot-taskflow:v1.0.0' }, Image: 'sha256:aaa111' }
        ]
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'invalid');
    assert.match(result.error, /does not match expected repository/);
});

test('rejects inconsistent image digests across running replicas', async () => {
    const { execFileImpl } = createDiscoveryExecMock({
        psStdout: 'container-1\ncontainer-2\n',
        containers: [
            { Config: { Image: 'opspilot-fastapi-demo:v1.0.0' }, Image: 'sha256:aaa111' },
            { Config: { Image: 'opspilot-fastapi-demo:v1.0.0' }, Image: 'sha256:bbb222' }
        ]
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'invalid');
    assert.match(result.error, /do not share a single image reference and digest/);
});

test('rejects previous image when local tag was overwritten to a different digest', async () => {
    const { execFileImpl } = createDiscoveryExecMock({
        psStdout: 'container-1\n',
        containers: [
            { Config: { Image: 'opspilot-fastapi-demo:v1.0.0' }, Image: 'sha256:aaa111' }
        ],
        inspectedImage: {
            Id: 'sha256:different999',
            RepoTags: ['opspilot-fastapi-demo:v1.0.0'],
            RepoDigests: [],
            Created: '2026-12-01T10:00:00Z',
            Architecture: 'amd64',
            Os: 'linux',
            Size: 123456,
            Config: {}
        }
    });

    const result = await discoverPreviousImage({
        projectName: 'opspilot-fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        service: 'fastapi-demo',
        expectedRepository: 'opspilot-fastapi-demo',
        execFileImpl
    });

    assert.equal(result.status, 'invalid');
    assert.match(result.error, /no longer matches the running container image digest/);
});

test('validates previous image reference format directly', () => {
    assert.equal(
        validatePreviousImageReferenceFormat({
            imageReference: 'opspilot-fastapi-demo:rel-1',
            expectedRepository: 'opspilot-fastapi-demo'
        }).valid,
        true
    );

    assert.equal(
        validatePreviousImageReferenceFormat({
            imageReference: 'nginx:alpine',
            expectedRepository: 'opspilot-fastapi-demo'
        }).valid,
        false
    );
});
