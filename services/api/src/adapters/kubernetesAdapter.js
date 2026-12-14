const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { runSafeCommand } = require('./commandRunner');

const K8S_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PROTECTED_NAMESPACES = new Set([
    'kube-system',
    'kube-public',
    'kube-node-lease',
    'default',
    'opspilot-monitoring'
]);

function assertSafeName(value, label) {
    if (typeof value !== 'string' || !K8S_NAME_PATTERN.test(value)) {
        throw new Error(`Invalid Kubernetes ${label}: ${value}`);
    }
}

async function getKubernetesOverview({ namespace = null, execFileImpl } = {}) {
    if (namespace) {
        assertSafeName(namespace, 'namespace');
    }

    const kubeconfigPath = process.env.KUBECONFIG;
    if (!execFileImpl && kubeconfigPath && !fs.existsSync(kubeconfigPath)) {
        return {
            configured: false,
            available: false,
            error: `Kubernetes kubeconfig not found at ${kubeconfigPath}.`,
            namespaces: [],
            deployments: [],
            pods: [],
            services: [],
            configMaps: [],
            secrets: []
        };
    }

    try {
        const nsOut = await runSafeCommand('kubectl', ['get', 'namespaces', '-o', 'json'], {
            timeoutMs: 10000,
            execFileImpl
        });
        const namespaces = (JSON.parse(nsOut.stdout).items || []).map(item => ({
            name: item.metadata?.name,
            status: item.status?.phase,
            createdAt: item.metadata?.creationTimestamp
        }));

        const scopeArgs = namespace ? ['-n', namespace] : ['--all-namespaces'];

        const [depOut, podOut, svcOut, cmOut, secOut] = await Promise.all([
            runSafeCommand('kubectl', ['get', 'deployments', ...scopeArgs, '-o', 'json'], { timeoutMs: 10000, execFileImpl }),
            runSafeCommand('kubectl', ['get', 'pods', ...scopeArgs, '-o', 'json'], { timeoutMs: 10000, execFileImpl }),
            runSafeCommand('kubectl', ['get', 'services', ...scopeArgs, '-o', 'json'], { timeoutMs: 10000, execFileImpl }),
            runSafeCommand('kubectl', ['get', 'configmaps', ...scopeArgs, '-o', 'json'], { timeoutMs: 10000, execFileImpl }),
            runSafeCommand('kubectl', ['get', 'secrets', ...scopeArgs, '-o', 'json'], { timeoutMs: 10000, execFileImpl })
        ]);

        const deployments = (JSON.parse(depOut.stdout).items || []).map(d => ({
            name: d.metadata?.name,
            namespace: d.metadata?.namespace,
            replicas: d.spec?.replicas ?? 0,
            readyReplicas: d.status?.readyReplicas ?? 0,
            availableReplicas: d.status?.availableReplicas ?? 0,
            updatedReplicas: d.status?.updatedReplicas ?? 0,
            images: (d.spec?.template?.spec?.containers || []).map(c => c.image)
        }));

        const pods = (JSON.parse(podOut.stdout).items || []).map(p => ({
            name: p.metadata?.name,
            namespace: p.metadata?.namespace,
            phase: p.status?.phase,
            nodeName: p.spec?.nodeName || null,
            restarts: (p.status?.containerStatuses || []).reduce((acc, cs) => acc + (cs.restartCount || 0), 0),
            ready: (p.status?.containerStatuses || []).every(cs => cs.ready)
        }));

        const services = (JSON.parse(svcOut.stdout).items || []).map(s => ({
            name: s.metadata?.name,
            namespace: s.metadata?.namespace,
            type: s.spec?.type,
            clusterIP: s.spec?.clusterIP,
            ports: (s.spec?.ports || []).map(p => `${p.port}:${p.targetPort}/${p.protocol}`)
        }));

        const configMaps = (JSON.parse(cmOut.stdout).items || []).map(cm => ({
            name: cm.metadata?.name,
            namespace: cm.metadata?.namespace,
            keys: Object.keys(cm.data || {})
        }));

        // Never expose secret data values — only metadata references
        const secrets = (JSON.parse(secOut.stdout).items || []).map(sec => ({
            name: sec.metadata?.name,
            namespace: sec.metadata?.namespace,
            type: sec.type || 'Opaque'
        }));

        return {
            configured: true,
            available: true,
            namespaces,
            deployments,
            pods,
            services,
            configMaps,
            secrets
        };
    } catch (error) {
        const msg = error.message || '';
        const notConfigured = /kubeconfig|no configuration has been provided|ECONNREFUSED.*8080/i.test(msg) && !process.env.KUBECONFIG;
        return {
            configured: !notConfigured,
            available: false,
            error: msg,
            namespaces: [],
            deployments: [],
            pods: [],
            services: [],
            configMaps: [],
            secrets: []
        };
    }
}

async function getRolloutStatus({ namespace, deployment, execFileImpl } = {}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(deployment, 'deployment');

    const res = await runSafeCommand(
        'kubectl',
        ['rollout', 'status', `deployment/${deployment}`, '-n', namespace, '--timeout=15s'],
        { timeoutMs: 20000, execFileImpl }
    );

    return {
        namespace,
        deployment,
        output: res.stdout.trim()
    };
}

async function rollbackDeployment({ namespace, deployment, execFileImpl } = {}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(deployment, 'deployment');

    if (PROTECTED_NAMESPACES.has(namespace)) {
        throw new Error(`Namespace '${namespace}' is protected against automated mutations.`);
    }

    const undo = await runSafeCommand(
        'kubectl',
        ['rollout', 'undo', `deployment/${deployment}`, '-n', namespace],
        { timeoutMs: 30000, execFileImpl }
    );

    const status = await runSafeCommand(
        'kubectl',
        ['rollout', 'status', `deployment/${deployment}`, '-n', namespace, '--timeout=120s'],
        { timeoutMs: 130000, execFileImpl }
    );

    return {
        namespace,
        deployment,
        undoOutput: undo.stdout.trim(),
        statusOutput: status.stdout.trim()
    };
}

function applyManifestStdin(manifestJson, { spawnImpl = spawn } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawnImpl('kubectl', ['apply', '-f', '-'], {
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk.toString(); });
        child.stderr.on('data', chunk => { stderr += chunk.toString(); });
        child.on('error', reject);
        child.on('close', code => {
            if (code !== 0) {
                reject(new Error(stderr.trim() || `kubectl apply exited with code ${code}`));
                return;
            }
            resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
        });
        child.stdin.write(JSON.stringify(manifestJson));
        child.stdin.end();
    });
}

async function applyKubernetesWorkload({
    namespace,
    name,
    image,
    port = 8000,
    replicas = 1,
    configMapName = null,
    secretName = null,
    spawnImpl = spawn
}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(name, 'deployment');

    if (PROTECTED_NAMESPACES.has(namespace)) {
        throw new Error(`Namespace '${namespace}' is protected against automated mutations.`);
    }
    if (typeof image !== 'string' || !/^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(image)) {
        throw new Error(`Invalid container image reference: ${image}`);
    }
    const numericPort = Number(port);
    const numericReplicas = Number(replicas);
    if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
        throw new Error('Invalid container port.');
    }
    if (!Number.isInteger(numericReplicas) || numericReplicas < 1 || numericReplicas > 20) {
        throw new Error('Replicas must be between 1 and 20.');
    }

    const envFrom = [];
    if (configMapName) {
        assertSafeName(configMapName, 'configMap');
        envFrom.push({ configMapRef: { name: configMapName } });
    }
    if (secretName) {
        assertSafeName(secretName, 'secret');
        envFrom.push({ secretRef: { name: secretName } });
    }

    const manifestList = {
        apiVersion: 'v1',
        kind: 'List',
        items: [
            {
                apiVersion: 'apps/v1',
                kind: 'Deployment',
                metadata: { name, namespace, labels: { app: name, 'managed-by': 'opspilot' } },
                spec: {
                    replicas: numericReplicas,
                    selector: { matchLabels: { app: name } },
                    template: {
                        metadata: { labels: { app: name } },
                        spec: {
                            containers: [
                                {
                                    name,
                                    image,
                                    ports: [{ containerPort: numericPort }],
                                    ...(envFrom.length > 0 ? { envFrom } : {})
                                }
                            ]
                        }
                    }
                }
            },
            {
                apiVersion: 'v1',
                kind: 'Service',
                metadata: { name, namespace, labels: { app: name, 'managed-by': 'opspilot' } },
                spec: {
                    type: 'ClusterIP',
                    selector: { app: name },
                    ports: [{ port: numericPort, targetPort: numericPort, protocol: 'TCP' }]
                }
            }
        ]
    };

    const result = await applyManifestStdin(manifestList, { spawnImpl });
    return {
        namespace,
        name,
        image,
        replicas: numericReplicas,
        port: numericPort,
        output: result.stdout
    };
}

async function getCurrentDeploymentImage({ namespace, deployment, execFileImpl } = {}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(deployment, 'deployment');
    try {
        const out = await runSafeCommand(
            'kubectl',
            ['get', 'deployment', deployment, '-n', namespace, '-o', 'json'],
            { timeoutMs: 10000, execFileImpl }
        );
        const parsed = JSON.parse(out.stdout || '{}');
        const containers = parsed.spec?.template?.spec?.containers || [];
        return containers[0]?.image || null;
    } catch {
        return null;
    }
}

async function deployToKubernetes({
    namespace = 'opspilot',
    name,
    image,
    port = 8000,
    replicas = 1,
    execFileImpl,
    spawnImpl = spawn
} = {}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(name, 'deployment');

    const startedAt = Date.now();
    const previousImage = await getCurrentDeploymentImage({ namespace, deployment: name, execFileImpl });

    try {
        const applyResult = await applyKubernetesWorkload({
            namespace,
            name,
            image,
            port,
            replicas,
            spawnImpl
        });
        const rollout = await getRolloutStatus({ namespace, deployment: name, execFileImpl });
        return {
            status: 'success',
            stage: 'completed',
            image,
            previousImage,
            namespace,
            deployment: name,
            durationMs: Date.now() - startedAt,
            deploymentInfo: applyResult,
            rolloutOutput: rollout.output
        };
    } catch (error) {
        if (previousImage && previousImage !== image) {
            const rbStart = new Date().toISOString();
            const rbStartMs = Date.now();
            try {
                const rb = await rollbackDeployment({ namespace, deployment: name, execFileImpl });
                return {
                    status: 'rolled_back',
                    stage: 'rollback',
                    image,
                    previousImage,
                    namespace,
                    deployment: name,
                    durationMs: Date.now() - startedAt,
                    error: error.message,
                    rollback: {
                        outcome: 'rolled_back',
                        targetImage: previousImage,
                        durationMs: Date.now() - rbStartMs,
                        startedAt: rbStart,
                        completedAt: new Date().toISOString(),
                        health: { healthy: true, output: rb.statusOutput }
                    }
                };
            } catch (rbErr) {
                return {
                    status: 'rollback_failed',
                    stage: 'rollback',
                    image,
                    previousImage,
                    namespace,
                    deployment: name,
                    durationMs: Date.now() - startedAt,
                    error: error.message,
                    rollback: {
                        outcome: 'rollback_failed',
                        targetImage: previousImage,
                        durationMs: Date.now() - rbStartMs,
                        startedAt: rbStart,
                        completedAt: new Date().toISOString(),
                        error: rbErr.message
                    }
                };
            }
        }

        return {
            status: 'failed',
            stage: 'deploying',
            image,
            previousImage,
            namespace,
            deployment: name,
            durationMs: Date.now() - startedAt,
            error: error.message
        };
    }
}

async function rollbackKubernetesDeployment({
    namespace = 'opspilot',
    deployment,
    previousImage = null,
    execFileImpl
} = {}) {
    assertSafeName(namespace, 'namespace');
    assertSafeName(deployment, 'deployment');

    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    try {
        const rb = await rollbackDeployment({ namespace, deployment, execFileImpl });
        return {
            outcome: 'rolled_back',
            targetImage: previousImage,
            durationMs: Date.now() - startMs,
            startedAt,
            completedAt: new Date().toISOString(),
            health: { healthy: true, output: rb.statusOutput }
        };
    } catch (error) {
        return {
            outcome: 'rollback_failed',
            targetImage: previousImage,
            durationMs: Date.now() - startMs,
            startedAt,
            completedAt: new Date().toISOString(),
            error: error.message
        };
    }
}

module.exports = {
    PROTECTED_NAMESPACES,
    getKubernetesOverview,
    getRolloutStatus,
    rollbackDeployment,
    applyKubernetesWorkload,
    getCurrentDeploymentImage,
    deployToKubernetes,
    rollbackKubernetesDeployment
};
