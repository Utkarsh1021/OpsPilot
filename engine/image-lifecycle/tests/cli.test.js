
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '../../..');
const cliPath = path.join(
    projectRoot,
    'engine/image-lifecycle/src/cli.js'
);

test('displays usage instructions when arguments are missing', () => {
    const result = spawnSync(
        process.execPath,
        [cliPath],
        {
            cwd: projectRoot,
            encoding: 'utf8'
        }
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
});

test('handles a missing project configuration file', () => {
    const result = spawnSync(
        process.execPath,
        [
            cliPath,
            'configs/projects/nonexistent.yaml'
        ],
        {
            cwd: projectRoot,
            encoding: 'utf8'
        }
    );

    assert.equal(result.status, 1);
    assert.match(result.stdout, /"status": "failed"/);
});
