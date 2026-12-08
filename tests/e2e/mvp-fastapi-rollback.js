const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const {
    validateProjectConfig
} = require('../../engine/project-config/src/validate');
const {
    verifyHealth
} = require('../../engine/deployment/health/src/health');
const {
    runDeploymentTransaction
} = require('../../engine/deployment/orchestrator/src/transaction');
const {
    getDeploymentHistory,
    getRollbackHistory
} = require('../../engine/deployment/rollback/src/releases');

const CONFIG_PATH = 'configs/projects/fastapi-demo.yaml';
const ISOLATED_PROJECT_NAME = 'opspilot-fastapi-demo-e2e';
const COMPOSE_FILE = path.resolve(__dirname, '../../apps/fastapi-demo/docker-compose.yml');

function checkPortAvailable(port, host = '127.0.0.1') {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => {
            server.close(() => resolve(true));
        });
        server.listen(port, host);
    });
}

function runCommand(command, args, env = {}) {
    return new Promise((resolve, reject) => {
        execFile(
            command,
            args,
            {
                encoding: 'utf8',
                shell: false,
                env: { ...process.env, ...env }
            },
            (error, stdout, stderr) => {
                if (error) {
                    error.stdout = stdout;
                    error.stderr = stderr;
                    reject(error);
                    return;
                }
                resolve({ stdout, stderr });
            }
        );
    });
}

async function main() {
    console.log('1. Checking port 8001 availability...');
    const portFree = await checkPortAvailable(8001);
    assert.equal(portFree, true, 'Port 8001 must be available before isolated E2E validation');

    console.log('2. Validating project configuration...');
    const configValidation = validateProjectConfig(CONFIG_PATH);
    assert.equal(configValidation.valid, true, 'fastapi-demo.yaml must validate cleanly');

    const tempStore = fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-mvp-e2e-'));

    try {
        console.log('3. Executing initial real deployment (mvp-v1)...');
        const v1Result = await runDeploymentTransaction({
            configPath: CONFIG_PATH,
            tag: 'mvp-v1',
            environment: 'development',
            projectName: ISOLATED_PROJECT_NAME,
            storeRoot: tempStore,
            healthAttempts: 15,
            healthIntervalMs: 1000,
            healthTimeoutMs: 3000
        });

        assert.equal(v1Result.status, 'success', `Expected v1 success, got: ${v1Result.error}`);
        assert.equal(v1Result.image, 'opspilot-fastapi-demo:mvp-v1');
        assert.ok(v1Result.imageId, 'Expected inspected imageId');
        assert.equal(v1Result.deployment.health.status, 'healthy');
        console.log('   v1 deployed and verified healthy:', v1Result.image, v1Result.imageId);

        console.log('4. Executing v2 deployment with controlled health-check failure to trigger automatic rollback...');
        let healthCallCount = 0;
        const controlledHealthVerifier = async (options) => {
            healthCallCount += 1;
            if (healthCallCount === 1) {
                // Controlled health-check failure on new release mvp-v2-failing
                return {
                    status: 'unhealthy',
                    baseUrl: options.baseUrl,
                    startedAt: new Date().toISOString(),
                    completedAt: new Date().toISOString(),
                    durationMs: 1,
                    checks: [
                        {
                            endpoint: '/health',
                            url: `${options.baseUrl}/health`,
                            status: 'unhealthy',
                            attempts: 1,
                            httpStatus: 503,
                            durationMs: 1,
                            error: 'Controlled E2E health failure simulation'
                        }
                    ]
                };
            }
            // Real HTTP verification after rollback restores mvp-v1
            return verifyHealth(options);
        };

        const v2Result = await runDeploymentTransaction({
            configPath: CONFIG_PATH,
            tag: 'mvp-v2-failing',
            environment: 'development',
            projectName: ISOLATED_PROJECT_NAME,
            storeRoot: tempStore,
            healthVerifier: controlledHealthVerifier,
            healthAttempts: 15,
            healthIntervalMs: 1000,
            healthTimeoutMs: 3000
        });

        assert.equal(v2Result.status, 'rolled_back', `Expected rolled_back, got ${v2Result.status}: ${v2Result.error}`);
        assert.equal(v2Result.previousImage, 'opspilot-fastapi-demo:mvp-v1');
        assert.equal(v2Result.rollback.outcome, 'rolled_back');
        assert.equal(v2Result.rollback.targetImage, 'opspilot-fastapi-demo:mvp-v1');
        assert.equal(v2Result.rollback.health.status, 'healthy');
        console.log('   Rollback succeeded back to:', v2Result.rollback.targetImage);

        console.log('5. Checking persisted release and rollback history...');
        const deployments = getDeploymentHistory({
            slug: 'fastapi-demo',
            environment: 'development',
            storeRoot: tempStore
        });
        const rollbacks = getRollbackHistory({
            slug: 'fastapi-demo',
            environment: 'development',
            storeRoot: tempStore
        });

        assert.equal(deployments.total, 2);
        assert.equal(deployments.items[0].status, 'rolled_back');
        assert.equal(deployments.items[1].status, 'success');
        assert.equal(rollbacks.total, 1);
        assert.equal(rollbacks.items[0].outcome, 'rolled_back');
        assert.equal(rollbacks.items[0].targetImageReference, 'opspilot-fastapi-demo:mvp-v1');

        console.log('MVP E2E acceptance test PASSED!');
    } finally {
        console.log('6. Cleaning up isolated E2E Compose project...');
        try {
            await runCommand('docker', [
                'compose',
                '--project-name',
                ISOLATED_PROJECT_NAME,
                '--file',
                COMPOSE_FILE,
                'down'
            ], {
                OPSPILOT_IMAGE: 'opspilot-fastapi-demo:mvp-v1'
            });
        } catch (cleanupError) {
            console.error('Cleanup warning:', cleanupError.message);
        }
        fs.rmSync(tempStore, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error('MVP E2E acceptance test FAILED:', error);
    process.exit(1);
});
