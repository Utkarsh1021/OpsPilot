const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const IMAGE_REFERENCE =
    'opspilot-fastapi-demo:release-20261202';
const {
    createComposeCommand
} = require('../src/compose');

test('creates a Compose configuration validation command', () => {
    const result = createComposeCommand({
        imageReference: IMAGE_REFERENCE,
        projectName: 'opspilot-fastapi-demo',
        service: 'fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        action: 'config'
    });

    assert.equal(result.command, 'docker');

    assert.deepEqual(result.args, [
        'compose',
        '--project-name',
        'opspilot-fastapi-demo',
        '--file',
        path.resolve('apps/fastapi-demo/docker-compose.yml'),
        'config',
        '--quiet'
    ]);
});

test('creates a detached deployment command without building', () => {
    const result = createComposeCommand({
        imageReference: IMAGE_REFERENCE,
        projectName: 'opspilot-fastapi-demo',
        service: 'fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml'
    });

    assert.deepEqual(result.args.slice(-6), [
        'up',
        '--detach',
        '--no-build',
        '--pull',
        'never',
        'fastapi-demo'
    ]);

    assert.equal(
        result.env.OPSPILOT_IMAGE,
        IMAGE_REFERENCE
    );
});

test('rejects invalid project names', () => {
    assert.throws(
        () => createComposeCommand({
            imageReference: IMAGE_REFERENCE,
            projectName: 'Invalid Project!',
            service: 'fastapi-demo',
            composeFile: 'compose.yml'
        }),
        /Invalid Compose project name/
    );
});

test('rejects missing Compose file paths', () => {
    assert.throws(
        () => createComposeCommand({
            imageReference: IMAGE_REFERENCE,
            projectName: 'opspilot-demo',
            service: 'fastapi-demo',
            composeFile: ''
        }),
        /Compose file path is required/
    );
});

test('rejects unsupported Compose actions', () => {
    assert.throws(
        () => createComposeCommand({
            imageReference: IMAGE_REFERENCE,
            projectName: 'opspilot-demo',
            service: 'fastapi-demo',
            composeFile: 'compose.yml',
            action: 'down'
        }),
        /Unsupported Compose action/
    );
});

test('keeps paths containing spaces as individual arguments', () => {
    const result = createComposeCommand({
        imageReference: IMAGE_REFERENCE,
        projectName: 'opspilot-demo',
        service: 'fastapi-demo',
        composeFile: '/tmp/my application/compose.yml'
    });

    assert.equal(
        result.args[result.args.indexOf('--file') + 1],
        path.resolve('/tmp/my application/compose.yml')
    );
});
test('rejects deployment without a Compose service', () => {
    assert.throws(
        () => createComposeCommand({
            imageReference: IMAGE_REFERENCE,
            projectName: 'opspilot-demo',
            composeFile: 'compose.yml'
        }),
        /Compose service is required/
    );
});

test('creates a Compose ps discovery command without requiring imageReference', () => {
    const result = createComposeCommand({
        projectName: 'opspilot-fastapi-demo',
        service: 'fastapi-demo',
        composeFile: 'apps/fastapi-demo/docker-compose.yml',
        action: 'ps'
    });

    assert.equal(result.command, 'docker');
    assert.deepEqual(result.args.slice(-5), [
        'ps',
        '--status',
        'running',
        '--quiet',
        'fastapi-demo'
    ]);
    assert.deepEqual(result.env, {});
});
