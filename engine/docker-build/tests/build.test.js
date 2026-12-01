const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
    runDockerBuild
} = require('../src/build');

function createMockSpawn(exitCode = 0) {
    const calls = [];

    function spawnMock(command, args, options) {
        calls.push({ command, args, options });

        const child = new EventEmitter();

        setImmediate(() => {
            child.emit('close', exitCode, null);
        });

        return child;
    }

    return { spawnMock, calls };
}

test('returns structured metadata for a successful TaskFlow build', async () => {
    const { spawnMock, calls } = createMockSpawn(0);

    const result = await runDockerBuild({
        configPath: 'configs/projects/taskflow.yaml',
        tag: 'test-1',
        spawnImpl: spawnMock
    });

    assert.equal(result.project, 'TaskFlow');
    assert.equal(result.slug, 'taskflow');
    assert.equal(result.runtime, 'node');
    assert.equal(result.image, 'opspilot-taskflow:test-1');
    assert.equal(result.status, 'success');
    assert.equal(result.exitCode, 0);

    assert.ok(Date.parse(result.startedAt));
    assert.ok(Date.parse(result.completedAt));
    assert.ok(result.durationMs >= 0);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'docker');
    assert.equal(calls[0].args[0], 'build');
    assert.equal(calls[0].options.shell, false);
});

test('returns structured metadata for a successful FastAPI build', async () => {
    const { spawnMock, calls } = createMockSpawn(0);

    const result = await runDockerBuild({
        configPath: 'configs/projects/fastapi-demo.yaml',
        spawnImpl: spawnMock
    });

    assert.equal(result.project, 'FastAPI Demo');
    assert.equal(result.slug, 'fastapi-demo');
    assert.equal(result.runtime, 'python');
    assert.equal(result.image, 'opspilot-fastapi-demo:latest');
    assert.equal(result.status, 'success');
    assert.equal(result.exitCode, 0);
    assert.equal(calls.length, 1);
});

test('rejects a missing project configuration without running Docker', () => {
    const { spawnMock, calls } = createMockSpawn(0);

    assert.throws(
        () => runDockerBuild({
            configPath: 'configs/projects/does-not-exist.yaml',
            spawnImpl: spawnMock
        })
    );

    assert.equal(calls.length, 0);
});

test('returns failure metadata when Docker exits unsuccessfully', async () => {
    const { spawnMock } = createMockSpawn(1);

    await assert.rejects(
        runDockerBuild({
            configPath: 'configs/projects/taskflow.yaml',
            spawnImpl: spawnMock
        }),
        (error) => {
            assert.match(error.message, /exit code 1/);
            assert.equal(error.buildResult.status, 'failed');
            assert.equal(error.buildResult.exitCode, 1);
            assert.equal(error.buildResult.image, 'opspilot-taskflow:latest');

            return true;
        }
    );
});

test('does not invoke a shell when executing Docker', async () => {
    const { spawnMock, calls } = createMockSpawn(0);

    await runDockerBuild({
        configPath: 'configs/projects/taskflow.yaml',
        spawnImpl: spawnMock
    });

    assert.equal(calls[0].options.shell, false);
});
