const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluatePlatformIntegrations } = require('../src/services/integrationStatus');

function makeResultMap(evaluation) {
    return Object.fromEntries(evaluation.items.map((item) => [item.key, item]));
}

test('Docker Compose project marks Kubernetes and Jenkins as not_required', () => {
    const projects = [
        {
            id: 'p1',
            name: 'FastAPI Demo',
            deployment_target: 'compose',
            source_path: 'apps/fastapi-demo',
            config_json: {
                spec: {
                    build: { dockerfile: 'Dockerfile' },
                    deployment: { targets: ['compose'] }
                }
            }
        }
    ];

    const evaluation = evaluatePlatformIntegrations({
        projects,
        selectedProjectId: 'p1',
        workerStatus: {
            worker: { available: true, workerId: 'worker-1' },
            docker: { available: true, serverVersion: '27.0.0' },
            kubernetes: { configured: false, available: false },
            helm: { installed: false, available: false }
        },
        jenkins: { configured: false, available: false, authenticated: false, jobs: [] },
        prometheus: { available: true, healthyTargets: 2, activeTargetCount: 2 },
        grafana: { available: true, version: '11.2.2' },
        nagios: { available: true, authenticated: false },
        integrationsConfig: {
            jenkinsUrl: 'http://host.docker.internal:8080',
            jenkinsUser: '',
            jenkinsToken: '',
            prometheusUrl: 'http://prometheus:9090',
            grafanaUrl: 'http://grafana:3000',
            nagiosUrl: 'http://host.docker.internal:8082/nagios4/',
            nagiosUser: '',
            nagiosPassword: ''
        },
        checkFs: false
    });

    const byKey = makeResultMap(evaluation);
    assert.equal(byKey.docker.status, 'connected');
    assert.equal(byKey.kubernetes.status, 'not_required');
    assert.equal(byKey.jenkins.status, 'not_required');
    assert.equal(byKey.nagios.status, 'not_configured');
    assert.equal(byKey.helm.status, 'not_required');
});

test('Kubernetes project reports connected when verified, not_configured without kubeconfig, and unavailable when unreachable', () => {
    const k8sProject = {
        id: 'p2',
        name: 'TaskFlow K8s',
        deployment_target: 'kubernetes',
        source_path: 'apps/backend-node',
        config_json: {
            spec: {
                build: { dockerfile: 'Dockerfile' },
                deployment: { targets: ['compose', 'kubernetes'] }
            }
        }
    };

    const connected = makeResultMap(evaluatePlatformIntegrations({
        projects: [k8sProject],
        selectedProjectId: 'p2',
        workerStatus: {
            worker: { available: true },
            docker: { available: true },
            kubernetes: { configured: true, available: true, namespaces: [{ name: 'opspilot' }], pods: [{ name: 'p1' }] },
            helm: { installed: false, available: false }
        },
        checkFs: false
    }));
    assert.equal(connected.kubernetes.status, 'connected');

    const notConfigured = makeResultMap(evaluatePlatformIntegrations({
        projects: [k8sProject],
        selectedProjectId: 'p2',
        workerStatus: {
            worker: { available: true },
            docker: { available: true },
            kubernetes: { configured: false, available: false, error: 'kubeconfig missing' },
            helm: { installed: false, available: false }
        },
        checkFs: false
    }));
    assert.equal(notConfigured.kubernetes.status, 'not_configured');

    const unavailable = makeResultMap(evaluatePlatformIntegrations({
        projects: [k8sProject],
        selectedProjectId: 'p2',
        workerStatus: {
            worker: { available: true },
            docker: { available: true },
            kubernetes: { configured: true, available: false, error: 'connection refused' },
            helm: { installed: false, available: false }
        },
        checkFs: false
    }));
    assert.equal(unavailable.kubernetes.status, 'unavailable');
});

test('Project requiring Jenkins reports connected when API and worker verify, not_configured without creds, and unavailable if worker cannot reach Jenkins', () => {
    const jenkinsProject = {
        id: 'p3',
        name: 'OpsPilot CI',
        deployment_target: 'compose',
        source_path: '.',
        config_json: {
            spec: {
                build: { dockerfile: 'Dockerfile' },
                deployment: { targets: ['compose'] },
                ci: { provider: 'jenkins', jenkinsfile: 'Jenkinsfile' }
            }
        }
    };

    const credsConfig = {
        jenkinsUrl: 'http://host.docker.internal:8080',
        jenkinsUser: 'admin',
        jenkinsToken: 'token-123'
    };

    const connected = makeResultMap(evaluatePlatformIntegrations({
        projects: [jenkinsProject],
        selectedProjectId: 'p3',
        workerStatus: {
            worker: { available: true },
            docker: { available: true },
            kubernetes: { configured: false, available: false },
            jenkins: { available: true, authenticated: true, url: 'http://host.docker.internal:8080' }
        },
        jenkins: { configured: true, available: true, authenticated: true, jobs: [{ name: 'OpsPilot-CI-CD' }] },
        integrationsConfig: credsConfig,
        checkFs: false
    }));
    assert.equal(connected.jenkins.status, 'connected');

    const notConfigured = makeResultMap(evaluatePlatformIntegrations({
        projects: [jenkinsProject],
        selectedProjectId: 'p3',
        workerStatus: { worker: { available: true }, docker: { available: true } },
        jenkins: { configured: false, available: false, authenticated: false, jobs: [] },
        integrationsConfig: { jenkinsUrl: 'http://host.docker.internal:8080', jenkinsUser: '', jenkinsToken: '' },
        checkFs: false
    }));
    assert.equal(notConfigured.jenkins.status, 'not_configured');

    const workerUnreachable = makeResultMap(evaluatePlatformIntegrations({
        projects: [jenkinsProject],
        selectedProjectId: 'p3',
        workerStatus: {
            worker: { available: true },
            docker: { available: true },
            jenkins: { available: false, url: 'http://host.docker.internal:8080', error: 'Connection refused' }
        },
        jenkins: { configured: true, available: true, authenticated: true, jobs: [{ name: 'OpsPilot-CI-CD' }] },
        integrationsConfig: credsConfig,
        checkFs: false
    }));
    assert.equal(workerUnreachable.jenkins.status, 'unavailable');
    assert.match(workerUnreachable.jenkins.detail, /Worker cannot reach Jenkins/);
});
