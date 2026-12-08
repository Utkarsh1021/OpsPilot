
const test = require('node:test');
const assert = require('node:assert/strict');
const IMAGE_REFERENCE =
    'opspilot-fastapi-demo:release-20261202';
const {
    deployCompose
} = require('../src/deploy');

const CONFIG = 'configs/projects/fastapi-demo.yaml';

function createMockExecFile({
    failAt = null
} = {}) {
    const calls = [];

    const execFileImpl = (command, args, options, callback) => {
        calls.push({ command, args, options });

        const isValidation = args.includes('config');

        if (
            (failAt === 'validation' && isValidation) ||
            (failAt === 'deploy' && !isValidation)
        ) {
            callback(
                new Error(`Mock ${failAt} failure`),
                '',
                'Mock Docker error'
            );
            return;
        }

        callback(null, '', '');
    };

    return { execFileImpl, calls };
}

function createHealthyVerifier() {
    const calls = [];

    const healthVerifier = async options => {
        calls.push(options);

        return {
            status: 'healthy',
            checks: [
                {
                    endpoint: '/health',
                    status: 'healthy',
                    httpStatus: 200,
                    attempts: 1
                }
            ]
        };
    };

    return { healthVerifier, calls };
}

test('validates, deploys and verifies application health', async () => {
    const mock = createMockExecFile();
    const health = createHealthyVerifier();

    const result = await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier: health.healthVerifier
    });

    assert.equal(result.status, 'success');
    assert.equal(result.stage, 'health');
    assert.equal(result.projectName, 'opspilot-fastapi-demo');

    assert.equal(mock.calls.length, 2);
    assert.ok(mock.calls[0].args.includes('config'));
    assert.ok(mock.calls[1].args.includes('up'));

    assert.equal(health.calls.length, 1);
    assert.equal(
        health.calls[0].baseUrl,
        'http://127.0.0.1:8001'
    );
    assert.deepEqual(
        health.calls[0].endpoints,
        ['/health']
    );

    assert.equal(result.health.status, 'healthy');
    // Verify the exact image is passed to both Compose commands.
    assert.equal(
        mock.calls[0].options.env.OPSPILOT_IMAGE,
        IMAGE_REFERENCE
    );

    assert.equal(
        mock.calls[1].options.env.OPSPILOT_IMAGE,
        IMAGE_REFERENCE
    );

// Verify existing environment variables are preserved.
    assert.equal(
        mock.calls[1].options.env.PATH,
        process.env.PATH
    );
});

test('does not deploy when Compose validation fails', async () => {
    const mock = createMockExecFile({
        failAt: 'validation'
    });
    const health = createHealthyVerifier();

    const result = await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier: health.healthVerifier
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'validation');
    assert.equal(mock.calls.length, 1);
    assert.equal(health.calls.length, 0);
});

test('does not verify health when deployment fails', async () => {
    const mock = createMockExecFile({
        failAt: 'deploy'
    });
    const health = createHealthyVerifier();

    const result = await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier: health.healthVerifier
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'deploy');
    assert.equal(mock.calls.length, 2);
    assert.equal(health.calls.length, 0);
});

test('reports failed health verification', async () => {
    const mock = createMockExecFile();

    const healthVerifier = async () => ({
        status: 'unhealthy',
        checks: [
            {
                endpoint: '/health',
                status: 'unhealthy',
                httpStatus: 503,
                attempts: 10
            }
        ]
    });

    const result = await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'health');
    assert.equal(
        result.error,
        'Application health verification failed.'
    );
    assert.equal(result.health.status, 'unhealthy');
    assert.equal(
        mock.calls[0].options.env.OPSPILOT_IMAGE,
        IMAGE_REFERENCE
    );

    assert.equal(
        mock.calls[1].options.env.OPSPILOT_IMAGE,
        IMAGE_REFERENCE
    );

    assert.equal(
        mock.calls[1].options.env.NODE_ENV,
        process.env.NODE_ENV
    );
});

test('reports health verifier errors', async () => {
    const mock = createMockExecFile();

    const result = await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier: async () => {
            throw new Error('Health service unavailable');
        }
    });

    assert.equal(result.status, 'failed');
    assert.equal(result.stage, 'health');
    assert.equal(result.error, 'Health service unavailable');
});

test('does not invoke a shell', async () => {
    const mock = createMockExecFile();
    const health = createHealthyVerifier();

    await deployCompose({
        imageReference: IMAGE_REFERENCE,
        configPath: CONFIG,
        execFileImpl: mock.execFileImpl,
        healthVerifier: health.healthVerifier
    });

    for (const call of mock.calls) {
        assert.equal(call.options.shell, false);
    }
});

test('rejects missing configuration paths', async () => {
    await assert.rejects(
        () => deployCompose({
            configPath: ''
        }),
        /Project configuration path is required/
    );
});

test('rejects configuration paths outside the repository', async () => {
    await assert.rejects(
        () => deployCompose({
            configPath: '../../outside.yaml'
        }),
        /must be inside the OpsPilot repository/
    );
});

test('rejects an image belonging to another project', async () => {
    const mock = createMockExecFile();

    await assert.rejects(
        () => deployCompose({
            configPath: CONFIG,
            imageReference: 'opspilot-taskflow:release-20261202',
            execFileImpl: mock.execFileImpl
        }),
        /must belong to project repository/
    );

    assert.equal(mock.calls.length, 0);
});

test('rejects a missing image reference', async () => {
    const mock = createMockExecFile();

    await assert.rejects(
        () => deployCompose({
            configPath: CONFIG,
            execFileImpl: mock.execFileImpl
        }),
        /must belong to project repository/
    );

    assert.equal(mock.calls.length, 0);
});

test('supports environment-specific baseUrl override for health verification', async () => {
    const mock = createMockExecFile();
    let verifiedBaseUrl = null;

    const result = await deployCompose({
        configPath: CONFIG,
        imageReference: 'opspilot-fastapi-demo:v1.2.3',
        baseUrl: 'http://127.0.0.1:8099',
        execFileImpl: mock.execFileImpl,
        healthVerifier: async (opts) => {
            verifiedBaseUrl = opts.baseUrl;
            return {
                status: 'healthy',
                attempts: 1,
                results: [{ endpoint: '/health', statusCode: 200, ok: true }]
            };
        }
    });

    assert.equal(result.status, 'success');
    assert.equal(verifiedBaseUrl, 'http://127.0.0.1:8099');
});

test('rejects unsafe baseUrl overrides containing credentials', async () => {
    const mock = createMockExecFile();

    await assert.rejects(
        () => deployCompose({
            configPath: CONFIG,
            imageReference: 'opspilot-fastapi-demo:v1.2.3',
            baseUrl: 'http://user:pass@127.0.0.1:8099',
            execFileImpl: mock.execFileImpl
        }),
        /Unsafe health baseUrl/
    );
});