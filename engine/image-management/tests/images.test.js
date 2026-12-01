const test = require('node:test');
const assert = require('node:assert/strict');

const {
    listOpsPilotImages,
    inspectOpsPilotImage
} = require('../src/images');

function createMockExecFile(stdout, error = null) {
    const calls = [];

    function mock(command, args, options, callback) {
        calls.push({ command, args, options });

        callback(error, stdout, '');
    }

    return { mock, calls };
}

test('lists OpsPilot Docker images', async () => {
    const output = [
        JSON.stringify({
            Repository: 'opspilot-taskflow',
            Tag: 'engine-test-1',
            ID: '8e9cf3576e8e',
            CreatedAt: '2026-11-26',
            Size: '248MB'
        }),
        JSON.stringify({
            Repository: 'opspilot-fastapi-demo',
            Tag: 'engine-test-1',
            ID: 'fa8c33ed8e0d',
            CreatedAt: '2026-11-26',
            Size: '246MB'
        })
    ].join('\n');

    const { mock, calls } = createMockExecFile(output);

    const images = await listOpsPilotImages({
        execFileImpl: mock
    });

    assert.equal(images.length, 2);
    assert.equal(images[0].repository, 'opspilot-taskflow');
    assert.equal(images[0].tag, 'engine-test-1');
    assert.equal(images[1].repository, 'opspilot-fastapi-demo');

    assert.equal(calls[0].command, 'docker');
    assert.equal(calls[0].args[0], 'image');
    assert.equal(calls[0].options.shell, false);
});

test('returns an empty array when no OpsPilot images exist', async () => {
    const { mock } = createMockExecFile('');

    const images = await listOpsPilotImages({
        execFileImpl: mock
    });

    assert.deepEqual(images, []);
});

test('inspects an OpsPilot Docker image', async () => {
    const output = JSON.stringify([{
        Id: 'sha256:abc123',
        RepoTags: ['opspilot-taskflow:engine-test-1'],
        Created: '2026-11-26T10:00:00Z',
        Architecture: 'amd64',
        Os: 'linux',
        Size: 250000000,
        Config: {
            WorkingDir: '/app',
            Cmd: ['node', 'src/server.js'],
            Entrypoint: null,
            ExposedPorts: {
                '5000/tcp': {}
            }
        }
    }]);

    const { mock, calls } = createMockExecFile(output);

    const image = await inspectOpsPilotImage(
        'opspilot-taskflow:engine-test-1',
        { execFileImpl: mock }
    );

    assert.equal(image.imageId, 'sha256:abc123');
    assert.equal(image.architecture, 'amd64');
    assert.equal(image.operatingSystem, 'linux');
    assert.equal(image.workingDirectory, '/app');
    assert.deepEqual(image.command, ['node', 'src/server.js']);
    assert.ok(image.exposedPorts['5000/tcp']);

    assert.equal(calls[0].args[0], 'image');
    assert.equal(calls[0].args[1], 'inspect');
});

test('rejects image references outside the OpsPilot namespace', async () => {
    await assert.rejects(
        inspectOpsPilotImage('postgres:16-alpine'),
        /Invalid OpsPilot image reference/
    );
});

test('rejects malformed image references', async () => {
    await assert.rejects(
        inspectOpsPilotImage('opspilot-taskflow;rm -rf /:latest'),
        /Invalid OpsPilot image reference/
    );
});

test('propagates Docker CLI errors', async () => {
    const dockerError = new Error('Docker daemon unavailable');
    const { mock } = createMockExecFile('', dockerError);

    await assert.rejects(
        listOpsPilotImages({ execFileImpl: mock }),
        /Docker daemon unavailable/
    );
});
