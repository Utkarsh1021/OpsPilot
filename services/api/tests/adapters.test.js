const { test } = require('node:test');
const assert = require('node:assert/strict');

const { redactSecrets } = require('../src/utils/redact');
const { getDockerStatus } = require('../src/adapters/dockerAdapter');
const { getJenkinsStatus, triggerJenkinsJob, getJenkinsPipelineStages } = require('../src/adapters/jenkinsAdapter');
const { getKubernetesOverview, rollbackDeployment, applyKubernetesWorkload } = require('../src/adapters/kubernetesAdapter');
const { runTerraformAction } = require('../src/adapters/terraformAdapter');
const { runAnsiblePlaybook } = require('../src/adapters/ansibleAdapter');
const { runPuppetAction } = require('../src/adapters/puppetAdapter');
const { getHelmStatus, installOrUpgradeHelmRelease } = require('../src/adapters/helmAdapter');
const { getHostMetrics, checkPrometheus, queryPrometheus, checkNagios } = require('../src/adapters/monitoringAdapter');

test('redactSecrets masks tokens, passwords, and connection strings', () => {
    const raw = 'Authorization: Bearer abc.def.ghi DB_PASSWORD=supersecret postgresql://user:pass123@db:5432/app';
    const clean = redactSecrets(raw);
    assert.ok(!clean.includes('abc.def.ghi'));
    assert.ok(!clean.includes('supersecret'));
    assert.ok(!clean.includes('pass123'));
    assert.match(clean, /\[REDACTED\]/);
});

test('dockerAdapter parses Docker version and running containers without shell', async () => {
    const execFileImpl = (cmd, args, opts, cb) => {
        assert.equal(opts.shell, false);
        if (args[0] === 'version') {
            cb(null, JSON.stringify({ Version: '29.8.2', Os: 'linux', Arch: 'amd64' }), '');
            return;
        }
        cb(null, JSON.stringify({ ID: 'c1', Names: 'opspilot-nginx', Image: 'nginx:1.27-alpine', State: 'running', Status: 'Up 2 days', Ports: '127.0.0.1:80->80/tcp' }), '');
    };

    const status = await getDockerStatus({ execFileImpl });
    assert.equal(status.available, true);
    assert.equal(status.serverVersion, '29.8.2');
    assert.equal(status.runningContainers, 1);
});

test('jenkinsAdapter handles 401 auth required and CSRF crumb trigger', async () => {
    const status401 = await getJenkinsStatus({
        fetchImpl: async () => ({ status: 401, ok: false })
    });
    assert.equal(status401.available, true);
    assert.equal(status401.authenticated, false);

    process.env.JENKINS_USER = 'ci';
    process.env.JENKINS_API_TOKEN = 'tok';
    const requests = [];
    const triggered = await triggerJenkinsJob('opspilot-validation', {}, {
        fetchImpl: async (url, opts) => {
            requests.push({ url, opts });
            if (url.includes('crumbIssuer')) {
                return { ok: true, json: async () => ({ crumbRequestField: 'Jenkins-Crumb', crumb: 'xyz' }) };
            }
            return { ok: true, headers: { get: () => 'http://127.0.0.1:8080/queue/item/1/' } };
        }
    });
    delete process.env.JENKINS_USER;
    delete process.env.JENKINS_API_TOKEN;

    assert.equal(triggered.triggered, true);
    assert.equal(requests[1].opts.headers['Jenkins-Crumb'], 'xyz');
});

test('kubernetesAdapter protects system namespaces from mutations', async () => {
    await assert.rejects(
        rollbackDeployment({ namespace: 'kube-system', deployment: 'coredns' }),
        /protected against automated mutations/
    );

    const overview = await getKubernetesOverview({
        execFileImpl: (cmd, args, opts, cb) => {
            assert.equal(opts.shell, false);
            cb(null, JSON.stringify({ items: [] }), '');
        }
    });
    assert.equal(overview.available, true);
});

test('terraformAdapter detects drift when plan exits with code 2', async () => {
    const res = await runTerraformAction({
        workspacePath: 'infrastructure/terraform/docker-lab',
        action: 'plan',
        execFileImpl: (cmd, args, opts, cb) => {
            assert.equal(opts.shell, false);
            const err = new Error('Changes present');
            err.code = 2;
            cb(err, 'Plan: 1 to add, 0 to change, 0 to destroy.', '');
        }
    });

    assert.equal(res.driftDetected, true);
    assert.equal(res.hasChanges, true);
});

test('ansibleAdapter and puppetAdapter reject paths outside their directories', async () => {
    await assert.rejects(
        runAnsiblePlaybook({ playbookPath: 'apps/backend-node/package.json' }),
        /escapes permitted repository boundary/
    );
    await assert.rejects(
        runPuppetAction({ manifestPath: 'apps/backend-node/package.json' }),
        /escapes permitted repository boundary/
    );
});

test('helmAdapter reports not installed cleanly on ENOENT', async () => {
    const status = await getHelmStatus({
        execFileImpl: (cmd, args, opts, cb) => {
            const err = new Error('spawn helm ENOENT');
            err.code = 'ENOENT';
            cb(err, '', '');
        }
    });

    assert.equal(status.installed, false);
    assert.equal(status.available, false);
});

test('monitoringAdapter collects real host metrics and handles unreachable Prometheus/Nagios cleanly', async () => {
    const host = getHostMetrics();
    assert.ok(host.cpu.cores >= 1);
    assert.ok(host.memory.totalBytes > 0);

    const prom = await checkPrometheus({
        fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
    assert.equal(prom.available, false);

    const nagios = await checkNagios({
        fetchImpl: async () => ({ status: 401, ok: false })
    });
    assert.equal(nagios.available, true);
    assert.equal(nagios.authenticated, false);
});

test('jenkinsAdapter retrieves pipeline stages via wfapi', async () => {
    const stages = await getJenkinsPipelineStages('opspilot-validation', 'lastBuild', {
        fetchImpl: async () => ({
            ok: true,
            json: async () => ({
                id: '12',
                status: 'SUCCESS',
                durationMillis: 4500,
                stages: [{ id: '1', name: 'Checkout', status: 'SUCCESS', durationMillis: 200 }]
            })
        })
    });
    assert.equal(stages.available, true);
    assert.equal(stages.stages.length, 1);
    assert.equal(stages.stages[0].name, 'Checkout');
});

test('kubernetesAdapter applyKubernetesWorkload enforces protected namespaces and writes Deployment/Service JSON', async () => {
    await assert.rejects(
        applyKubernetesWorkload({ namespace: 'kube-system', name: 'demo', image: 'opspilot-fastapi-demo:v1' }),
        /protected against automated mutations/
    );

    const { EventEmitter } = require('node:events');
    let written = '';
    const res = await applyKubernetesWorkload({
        namespace: 'opspilot',
        name: 'fastapi-demo',
        image: 'opspilot-fastapi-demo:v1',
        port: 8000,
        replicas: 2,
        configMapName: 'app-cfg',
        secretName: 'app-sec',
        spawnImpl: (cmd, args, opts) => {
            assert.equal(cmd, 'kubectl');
            assert.equal(opts.shell, false);
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.stdin = {
                write: (chunk) => { written += chunk; },
                end: () => {
                    child.stdout.emit('data', 'deployment.apps/fastapi-demo configured\nservice/fastapi-demo configured');
                    child.emit('close', 0);
                }
            };
            return child;
        }
    });

    const parsed = JSON.parse(written);
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0].kind, 'Deployment');
    assert.equal(parsed.items[1].kind, 'Service');
    assert.equal(res.replicas, 2);
});

test('helmAdapter installOrUpgradeHelmRelease validates chart boundary and runs helm upgrade --install', async () => {
    await assert.rejects(
        installOrUpgradeHelmRelease({ releaseName: 'opspilot', chartPath: 'apps/backend-node', namespace: 'opspilot' }),
        /escapes permitted repository boundary/
    );

    const calls = [];
    const res = await installOrUpgradeHelmRelease({
        releaseName: 'opspilot',
        chartPath: 'infrastructure/helm/opspilot',
        namespace: 'opspilot-platform',
        createNamespace: true,
        execFileImpl: (cmd, args, opts, cb) => {
            calls.push({ cmd, args, opts });
            cb(null, 'Release "opspilot" has been upgraded.', '');
        }
    });

    assert.equal(calls[0].cmd, 'helm');
    assert.equal(calls[0].args[0], 'upgrade');
    assert.equal(calls[0].args[1], '--install');
    assert.ok(calls[0].args.includes('--create-namespace'));
    assert.match(res.output, /upgraded/);
});

test('monitoringAdapter queries PromQL and parses authenticated Nagios service status', async () => {
    const promData = await queryPrometheus({
        query: 'up',
        fetchImpl: async (url) => {
            assert.match(url, /\/api\/v1\/query\?query=up$/);
            return {
                ok: true,
                json: async () => ({ status: 'success', data: { resultType: 'vector', result: [{ metric: { job: 'api' }, value: [1, '1'] }] } })
            };
        }
    });
    assert.equal(promData.status, 'success');
    assert.equal(promData.result.length, 1);

    process.env.NAGIOS_USER = 'nagiosadmin';
    process.env.NAGIOS_PASSWORD = 'pw';
    const nagios = await checkNagios({
        fetchImpl: async (url) => {
            if (url.includes('statusjson.cgi')) {
                return {
                    ok: true,
                    json: async () => ({ data: { servicelist: { localhost: { HTTP: 2, Disk: 4 } } } })
                };
            }
            return { ok: true, status: 200 };
        }
    });
    delete process.env.NAGIOS_USER;
    delete process.env.NAGIOS_PASSWORD;

    assert.equal(nagios.available, true);
    assert.equal(nagios.authenticated, true);
    assert.equal(nagios.summary.totalServices, 2);
    assert.equal(nagios.summary.ok, 1);
    assert.equal(nagios.summary.warning, 1);
});
