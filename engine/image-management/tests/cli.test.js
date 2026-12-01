const test = require('node:test');
const assert = require('node:assert/strict');

const { runCli } = require('../src/cli');

test('lists OpsPilot images', async () => {
    const output = [];

    const exitCode = await runCli({
        args: ['list'],
        listImages: async () => [
            {
                repository: 'opspilot-taskflow',
                tag: 'engine-test-1'
            }
        ],
        stdout: value => output.push(value),
        stderr: () => {}
    });

    assert.equal(exitCode, 0);
    assert.equal(output[0][0].repository, 'opspilot-taskflow');
    assert.equal(output[1], 'Total images: 1');
});

test('handles an empty image inventory', async () => {
    const output = [];

    const exitCode = await runCli({
        args: ['list'],
        listImages: async () => [],
        stdout: value => output.push(value),
        stderr: () => {}
    });

    assert.equal(exitCode, 0);
    assert.equal(output[0], 'No OpsPilot images found.');
});

test('inspects an image successfully', async () => {
    const output = [];
    const expected = {
        imageId: 'sha256:123456',
        architecture: 'amd64'
    };

    const exitCode = await runCli({
        args: ['inspect', 'opspilot-taskflow:test'],
        inspectImage: async reference => {
            assert.equal(reference, 'opspilot-taskflow:test');
            return expected;
        },
        stdout: value => output.push(value),
        stderr: () => {}
    });

    assert.equal(exitCode, 0);
    assert.equal(output[0], JSON.stringify(expected, null, 2));
});

test('rejects inspect without an image reference', async () => {
    const errors = [];

    const exitCode = await runCli({
        args: ['inspect'],
        stdout: () => {},
        stderr: value => errors.push(value)
    });

    assert.equal(exitCode, 1);
    assert.match(errors[0], /Usage/);
});

test('rejects invalid commands', async () => {
    const errors = [];

    const exitCode = await runCli({
        args: ['delete'],
        stdout: () => {},
        stderr: value => errors.push(value)
    });

    assert.equal(exitCode, 1);
    assert.match(errors[0], /Usage/);
});

test('handles invalid image references', async () => {
    const errors = [];

    const exitCode = await runCli({
        args: ['inspect', 'ubuntu:latest'],
        inspectImage: async () => {
            throw new Error('Invalid OpsPilot image reference.');
        },
        stdout: () => {},
        stderr: value => errors.push(value)
    });

    assert.equal(exitCode, 1);
    assert.match(errors[0], /Invalid OpsPilot image reference/);
});

test('handles Docker CLI failures', async () => {
    const errors = [];

    const exitCode = await runCli({
        args: ['list'],
        listImages: async () => {
            throw new Error('Docker daemon unavailable.');
        },
        stdout: () => {},
        stderr: value => errors.push(value)
    });

    assert.equal(exitCode, 1);
    assert.match(errors[0], /Docker daemon unavailable/);
});
