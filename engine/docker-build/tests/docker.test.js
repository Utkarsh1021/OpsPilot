const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
    createDockerBuildCommand
} = require('../src/docker');

test('creates a Docker build command with the default latest tag', () => {
    const result = createDockerBuildCommand({
        repository: 'opspilot-taskflow',
        dockerfile: 'apps/backend-node/Dockerfile',
        context: 'apps/backend-node'
    });

    assert.equal(result.command, 'docker');

    assert.deepEqual(result.args, [
        'build',
        '--file',
        path.resolve('apps/backend-node/Dockerfile'),
        '--tag',
        'opspilot-taskflow:latest',
        path.resolve('apps/backend-node')
    ]);
});

test('supports a custom image tag', () => {
    const result = createDockerBuildCommand({
        repository: 'opspilot-fastapi-demo',
        tag: 'dev-1',
        dockerfile: 'apps/fastapi-demo/Dockerfile',
        context: 'apps/fastapi-demo'
    });

    assert.equal(
        result.args[result.args.indexOf('--tag') + 1],
        'opspilot-fastapi-demo:dev-1'
    );
});

test('rejects an invalid image repository', () => {
    assert.throws(
        () => createDockerBuildCommand({
            repository: 'Invalid Repository',
            dockerfile: 'Dockerfile',
            context: '.'
        }),
        /Invalid Docker image repository/
    );
});

test('rejects an invalid image tag', () => {
    assert.throws(
        () => createDockerBuildCommand({
            repository: 'opspilot-taskflow',
            tag: 'invalid tag',
            dockerfile: 'Dockerfile',
            context: '.'
        }),
        /Invalid Docker image tag/
    );
});

test('rejects a missing Dockerfile path', () => {
    assert.throws(
        () => createDockerBuildCommand({
            repository: 'opspilot-taskflow',
            context: '.'
        }),
        /Dockerfile path is required/
    );
});

test('rejects a missing build context', () => {
    assert.throws(
        () => createDockerBuildCommand({
            repository: 'opspilot-taskflow',
            dockerfile: 'Dockerfile'
        }),
        /Docker build context is required/
    );
});

test('keeps paths containing spaces as individual arguments', () => {
    const result = createDockerBuildCommand({
        repository: 'opspilot-taskflow',
        dockerfile: 'sample application/Dockerfile',
        context: 'sample application'
    });

    assert.equal(
        result.args[result.args.indexOf('--file') + 1],
        path.resolve('sample application/Dockerfile')
    );

    assert.equal(result.args.at(-1), path.resolve('sample application'));
});
