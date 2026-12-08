const test = require('node:test');
const assert = require('node:assert/strict');

const {
    listOpsPilotImages,
    inspectOpsPilotImage,
    cleanupUnusedOpsPilotImages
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

test('cleanupUnusedOpsPilotImages preserves running and protected images', async () => {
    const calls = [];
    const execFileImpl = (cmd, args, opts, cb) => {
        calls.push({ cmd, args, opts });
        if (args[0] === 'image' && args[1] === 'ls') {
            cb(null, [
                JSON.stringify({ Repository: 'opspilot-fastapi-demo', Tag: 'v1', ID: 'id1', CreatedAt: 'now', Size: '100MB' }),
                JSON.stringify({ Repository: 'opspilot-fastapi-demo', Tag: 'v2', ID: 'id2', CreatedAt: 'now', Size: '100MB' }),
                JSON.stringify({ Repository: 'opspilot-taskflow', Tag: 'old', ID: 'id3', CreatedAt: 'now', Size: '200MB' }),
                JSON.stringify({ Repository: 'postgres', Tag: '16-alpine', ID: 'id4', CreatedAt: 'now', Size: '80MB' })
            ].join('\n'), '');
            return;
        }
        if (args[0] === 'ps') {
            cb(null, 'opspilot-fastapi-demo:v1\npostgres:16-alpine\n', '');
            return;
        }
        if (args[0] === 'image' && args[1] === 'rm') {
            cb(null, `Untagged: ${args[2]}\n`, '');
            return;
        }
        cb(new Error(`Unexpected command: ${args.join(' ')}`), '', '');
    };

    const result = await cleanupUnusedOpsPilotImages({
        keepReferences: ['opspilot-fastapi-demo:v2'],
        execFileImpl
    });

    assert.deepEqual(result.candidates, ['opspilot-taskflow:old']);
    assert.deepEqual(result.removed, ['opspilot-taskflow:old']);
    assert.equal(result.skipped.length, 2);
    assert.equal(calls.filter(c => c.args[1] === 'rm').length, 1);
});

test('cleanupUnusedOpsPilotImages supports dryRun, protects stopped containers by image ID, handles shared tags, and ignores unrelated images', async () => {
    const calls = [];
    const execFileImpl = (cmd, args, opts, cb) => {
        calls.push({ cmd, args, opts });
        if (args[0] === 'image' && args[1] === 'ls') {
            cb(null, [
                JSON.stringify({ Repository: 'opspilot-api', Tag: 'v1', ID: 'sha256:111111111111', CreatedAt: 'now', Size: '100MB' }),
                JSON.stringify({ Repository: 'opspilot-api', Tag: 'v1-alias', ID: 'sha256:111111111111', CreatedAt: 'now', Size: '100MB' }),
                JSON.stringify({ Repository: 'opspilot-worker', Tag: 'v1', ID: 'sha256:222222222222', CreatedAt: 'now', Size: '120MB' }),
                JSON.stringify({ Repository: 'opspilot-worker', Tag: 'stale', ID: 'sha256:333333333333', CreatedAt: 'now', Size: '120MB' }),
                JSON.stringify({ Repository: 'nginx', Tag: '1.27-alpine', ID: 'sha256:999999999999', CreatedAt: 'now', Size: '40MB' })
            ].join('\n'), '');
            return;
        }
        if (args[0] === 'ps' && args.includes('-q')) {
            // Includes both running and stopped container IDs
            cb(null, 'cont-running-1\ncont-stopped-2\n', '');
            return;
        }
        if (args[0] === 'ps') {
            cb(null, 'opspilot-api:v1\nsome-stopped-tag\nnginx:1.27-alpine\n', '');
            return;
        }
        if (args[0] === 'inspect') {
            // cont-stopped-2 uses sha256:222222222222 even though its tag wasn't opspilot-worker:v1
            cb(null, 'sha256:111111111111\nsha256:222222222222\n', '');
            return;
        }
        if (args[0] === 'image' && args[1] === 'rm') {
            cb(null, `Untagged: ${args[2]}\n`, '');
            return;
        }
        cb(new Error(`Unexpected command: ${args.join(' ')}`), '', '');
    };

    const dryResult = await cleanupUnusedOpsPilotImages({
        dryRun: true,
        execFileImpl
    });

    assert.equal(dryResult.dryRun, true);
    assert.deepEqual(dryResult.candidates, ['opspilot-worker:stale']);
    assert.deepEqual(dryResult.removed, []);
    // opspilot-api:v1, opspilot-api:v1-alias (shared ID), and opspilot-worker:v1 (stopped container ID) are all skipped
    assert.equal(dryResult.skipped.length, 3);
    assert.ok(dryResult.skipped.every(s => s.reason === 'in_use'));
    assert.equal(calls.filter(c => c.args[1] === 'rm').length, 0);

    const liveResult = await cleanupUnusedOpsPilotImages({
        dryRun: false,
        execFileImpl
    });
    assert.equal(liveResult.dryRun, false);
    assert.deepEqual(liveResult.removed, ['opspilot-worker:stale']);
    assert.equal(calls.filter(c => c.args[1] === 'rm').length, 1);
    assert.equal(calls.find(c => c.args[1] === 'rm').args[2], 'opspilot-worker:stale');
});
