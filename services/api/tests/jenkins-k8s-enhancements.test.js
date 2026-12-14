const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
    getJenkinsBuildStatus,
    getJenkinsQueueItem,
    triggerJenkinsJob
} = require('../src/adapters/jenkinsAdapter');
const {
    deployToKubernetes,
    rollbackKubernetesDeployment
} = require('../src/adapters/kubernetesAdapter');
const { detectProjectFromSource } = require('../src/services/projectDiscovery');

test('getJenkinsQueueItem and getJenkinsBuildStatus parse Jenkins API responses', async () => {
    const fetchImpl = async (url) => {
        if (url.includes('/queue/item/42/api/json')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    blocked: false,
                    buildable: false,
                    stuck: false,
                    cancelled: false,
                    executable: { number: 15, url: 'http://localhost:8080/job/OpsPilot-CI-CD/15/' }
                })
            };
        }
        if (url.includes('/job/OpsPilot-CI-CD/15/api/json')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    number: 15,
                    building: false,
                    result: 'SUCCESS',
                    duration: 12450,
                    estimatedDuration: 15000,
                    timestamp: 1700000000000,
                    url: 'http://localhost:8080/job/OpsPilot-CI-CD/15/',
                    fullDisplayName: 'OpsPilot-CI-CD #15'
                })
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const queue = await getJenkinsQueueItem('http://localhost:8080/queue/item/42/', { fetchImpl });
    assert.equal(queue.id, 42);
    assert.equal(queue.executable.number, 15);

    const build = await getJenkinsBuildStatus('OpsPilot-CI-CD', '15', { fetchImpl });
    assert.equal(build.buildNumber, 15);
    assert.equal(build.result, 'SUCCESS');
    assert.equal(build.building, false);
});

test('triggerJenkinsJob resolves queue item to buildNumber when trackBuild is enabled', async () => {
    const prevUser = process.env.JENKINS_USER;
    const prevToken = process.env.JENKINS_API_TOKEN;
    process.env.JENKINS_USER = 'admin';
    process.env.JENKINS_API_TOKEN = 'secret-token';

    try {
        const fetchImpl = async (url, options = {}) => {
            if (url.endsWith('/crumbIssuer/api/json')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ crumbRequestField: 'Jenkins-Crumb', crumb: 'crumb-1' })
                };
            }
            if (url.endsWith('/job/OpsPilot-Feature-Validation/build') && options.method === 'POST') {
                return {
                    ok: true,
                    status: 201,
                    headers: { get: (k) => (k.toLowerCase() === 'location' ? 'http://localhost:8080/queue/item/99/' : null) }
                };
            }
            if (url.includes('/queue/item/99/api/json')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        executable: { number: 7, url: 'http://localhost:8080/job/OpsPilot-Feature-Validation/7/' }
                    })
                };
            }
            throw new Error(`Unexpected URL: ${url}`);
        };

        const res = await triggerJenkinsJob('OpsPilot-Feature-Validation', {}, {
            fetchImpl,
            trackBuild: true,
            pollAttempts: 1,
            pollIntervalMs: 0
        });
        assert.equal(res.triggered, true);
        assert.equal(res.queueId, 99);
        assert.equal(res.buildNumber, 7);
    } finally {
        process.env.JENKINS_USER = prevUser;
        process.env.JENKINS_API_TOKEN = prevToken;
    }
});

test('deployToKubernetes applies workload, verifies rollout, and rollbackKubernetesDeployment executes rollout undo', async () => {
    const execFileImpl = (cmd, args, opts, cb) => {
        if (args[0] === 'get' && args[1] === 'deployment') {
            cb(
                null,
                JSON.stringify({
                    spec: { template: { spec: { containers: [{ image: 'opspilot-demo:v1' }] } } }
                }),
                ''
            );
            return;
        }
        if (args[0] === 'rollout' && args[1] === 'status') {
            cb(null, 'deployment "demo" successfully rolled out\n', '');
            return;
        }
        if (args[0] === 'rollout' && args[1] === 'undo') {
            cb(null, 'deployment.apps/demo rolled back\n', '');
            return;
        }
        cb(new Error(`Unexpected args: ${args.join(' ')}`));
    };

    const spawnImpl = () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdin = {
            write: () => {},
            end: () => {
                process.nextTick(() => {
                    child.stdout.emit('data', Buffer.from('deployment.apps/demo configured\n'));
                    child.emit('close', 0);
                });
            }
        };
        return child;
    };

    const deployRes = await deployToKubernetes({
        namespace: 'opspilot',
        name: 'demo',
        image: 'opspilot-demo:v2',
        port: 8000,
        replicas: 1,
        execFileImpl,
        spawnImpl
    });
    assert.equal(deployRes.status, 'success');
    assert.equal(deployRes.previousImage, 'opspilot-demo:v1');

    const rbRes = await rollbackKubernetesDeployment({
        namespace: 'opspilot',
        deployment: 'demo',
        previousImage: 'opspilot-demo:v1',
        execFileImpl
    });
    assert.equal(rbRes.outcome, 'rolled_back');
    assert.equal(rbRes.targetImage, 'opspilot-demo:v1');
});

test('detectProjectFromSource detects Jenkinsfile when present in project root', () => {
    const discovery = detectProjectFromSource('.');
    assert.ok(discovery.detectedFiles.jenkinsfile);
    assert.equal(discovery.suggestedConfig.spec.ci?.provider, 'jenkins');
});
