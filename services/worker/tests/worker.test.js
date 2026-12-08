const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    runOneCycle,
    recoverStaleJobs,
    publishWorkerHeartbeat,
    markWorkerOffline,
    startHeartbeatLoop,
    acquireWorkerSingletonLock,
    releaseWorkerSingletonLock
} = require('../src/worker');
const { checkWorkerToolchain } = require('../src/toolchain');

function createMockPool(job) {
    const queries = [];
    let claimed = false;

    const pool = {
        async connect() {
            return {
                async query(sql) {
                    queries.push(sql);
                    if (sql.includes("WHERE status = 'queued'")) {
                        if (claimed) return { rows: [] };
                        claimed = true;
                        return { rows: [job] };
                    }
                    if (sql.includes('UPDATE jobs')) {
                        return { rows: [{ ...job, status: 'running' }] };
                    }
                    return { rows: [] };
                },
                release() {}
            };
        },
        async query(sql, params) {
            queries.push({ sql, params });
            return { rows: [] };
        }
    };

    return { pool, queries };
}

test('worker executes build job and marks job and build succeeded', async () => {
    const job = {
        id: 'job-build-1',
        type: 'build',
        project_id: 'proj-1',
        requested_by: 'user-1',
        payload: {
            buildId: 'build-1',
            configPath: 'configs/projects/fastapi-demo.yaml',
            tag: 'v1.0.0',
            imageReference: 'opspilot-fastapi-demo:v1.0.0'
        }
    };

    const { pool, queries } = createMockPool(job);

    const processed = await runOneCycle(pool, {
        runImageLifecycle: async () => ({
            status: 'success',
            image: 'opspilot-fastapi-demo:v1.0.0',
            build: { durationMs: 1200 },
            inspection: { imageId: 'sha256:abc', repoDigests: [] }
        })
    });

    assert.equal(processed, true);
    assert.ok(queries.some(q => typeof q === 'object' && q.sql.includes("SET status = 'succeeded'") && q.sql.includes('UPDATE builds')));
    assert.ok(queries.some(q => typeof q === 'object' && q.sql.includes("SET status = 'succeeded'") && q.sql.includes('UPDATE jobs')));
});

test('worker records rollback when transactional deploy rolls back', async () => {
    const job = {
        id: 'job-dep-1',
        type: 'deploy',
        project_id: 'proj-1',
        environment_id: 'env-1',
        requested_by: 'user-1',
        payload: {
            deploymentId: 'dep-1',
            configPath: 'configs/projects/fastapi-demo.yaml',
            tag: 'v2.0.0',
            environment: 'staging',
            composeProjectName: 'opspilot-fastapi-demo-staging'
        }
    };

    const { pool, queries } = createMockPool(job);

    const processed = await runOneCycle(pool, {
        runDeploymentTransaction: async () => ({
            status: 'rolled_back',
            stage: 'rollback',
            image: 'opspilot-fastapi-demo:v2.0.0',
            imageId: 'sha256:new',
            previousImage: 'opspilot-fastapi-demo:v1.0.0',
            previousImageId: 'sha256:old',
            durationMs: 2500,
            error: 'Health verification failed.',
            rollback: {
                outcome: 'rolled_back',
                targetImage: 'opspilot-fastapi-demo:v1.0.0',
                targetImageId: 'sha256:old',
                durationMs: 1000,
                health: { status: 'healthy' }
            }
        })
    });

    assert.equal(processed, true);
    assert.ok(queries.some(q => typeof q === 'object' && q.sql.includes('INSERT INTO rollbacks')));
    assert.ok(queries.some(q => typeof q === 'object' && q.sql.includes("SET status = 'failed'") && q.sql.includes('UPDATE jobs')));
});

test('worker enforces jobTimeoutMs and recoverStaleJobs marks crashed running jobs failed', async () => {
    const job = {
        id: 'job-timeout-1',
        type: 'build',
        project_id: 'proj-1',
        requested_by: 'user-1',
        payload: {
            buildId: 'build-1',
            configPath: 'configs/projects/fastapi-demo.yaml',
            tag: 'v1.0.0',
            imageReference: 'opspilot-fastapi-demo:v1.0.0'
        }
    };

    const { pool, queries } = createMockPool(job);
    const processed = await runOneCycle(
        pool,
        {
            runImageLifecycle: () => new Promise(() => {})
        },
        { error: () => {}, warn: () => {}, info: () => {} },
        { jobTimeoutMs: 25 }
    );

    assert.equal(processed, true);
    assert.ok(queries.some(q => typeof q === 'object' && q.sql.includes("SET status = 'failed'") && /exceeded execution timeout/.test(q.params?.[0] || '')));

    const stalePool = {
        queries: [],
        async query(sql, params) {
            this.queries.push({ sql, params });
            if (sql.includes("WHERE status = 'running'") && sql.includes('RETURNING id')) {
                return { rows: [{ id: 'stale-job-1', type: 'deploy' }] };
            }
            return { rows: [] };
        }
    };

    const recovered = await recoverStaleJobs(stalePool, { warn: () => {} });
    assert.equal(recovered, 1);
    assert.ok(stalePool.queries.some(q => q.sql.includes('UPDATE deployments')));
});

test('worker publishes successful heartbeat with Docker status and container statistics', async () => {
    const queries = [];
    const pool = {
        async query(sql, params) {
            queries.push({ sql, params });
            return { rows: [] };
        }
    };

    const result = await publishWorkerHeartbeat(pool, {
        workerId: 'worker-test-1',
        hostname: 'worker-host',
        deps: {
            getDockerStatus: async () => ({
                available: true,
                serverVersion: '27.3.1',
                os: 'linux',
                arch: 'amd64',
                runningContainers: 2,
                containers: [
                    { id: 'c1', name: 'opspilot-api', image: 'opspilot-api:1.0', state: 'running', status: 'Up 1h', ports: '4000/tcp' },
                    { id: 'c2', name: 'opspilot-worker', image: 'opspilot-worker:1.0', state: 'running', status: 'Up 1h', ports: '' }
                ]
            }),
            getContainerStats: async () => ({
                available: true,
                stats: [
                    { container: 'opspilot-api', id: 'c1', cpuPercent: '0.50%', memoryUsage: '64MiB / 512MiB', memoryPercent: '12.5%', netIO: '1kB / 2kB', blockIO: '0B / 0B', pids: '12' }
                ]
            })
        },
        logger: { error: () => {}, warn: () => {}, info: () => {} }
    });

    assert.equal(result.ok, true);
    assert.equal(result.dockerAvailable, true);
    assert.equal(result.serverVersion, '27.3.1');
    assert.equal(result.runningContainers, 2);
    assert.equal(result.containerStats.length, 1);

    const upsert = queries.find(q => q.sql.includes('INSERT INTO worker_heartbeats'));
    assert.ok(upsert);
    assert.equal(upsert.params[0], 'worker-test-1');
    assert.equal(upsert.params[2], true);
    assert.equal(upsert.params[3], '27.3.1');
    assert.equal(upsert.params[6], 2);
    assert.equal(JSON.parse(upsert.params[8]).length, 1);
});

test('worker publishes heartbeat with sanitized error when Docker is unavailable', async () => {
    const queries = [];
    const pool = {
        async query(sql, params) {
            queries.push({ sql, params });
            return { rows: [] };
        }
    };

    const result = await publishWorkerHeartbeat(pool, {
        workerId: 'worker-test-2',
        deps: {
            getDockerStatus: async () => ({
                available: false,
                error: 'Cannot connect to Docker daemon token=supersecret123',
                runningContainers: 0,
                containers: []
            }),
            getContainerStats: async () => {
                throw new Error('should not be called when daemon unavailable');
            }
        },
        logger: { error: () => {}, warn: () => {}, info: () => {} }
    });

    assert.equal(result.ok, true);
    assert.equal(result.dockerAvailable, false);
    assert.equal(result.runningContainers, 0);
    assert.ok(!result.error.includes('supersecret123'));
    assert.match(result.error, /\[REDACTED\]/);

    const upsert = queries.find(q => q.sql.includes('INSERT INTO worker_heartbeats'));
    assert.ok(upsert);
    assert.equal(upsert.params[2], false);
    assert.match(upsert.params[9], /\[REDACTED\]/);
});

test('worker handles database failures during heartbeat and shutdown without crashing', async () => {
    const errors = [];
    const failingPool = {
        async query() {
            throw new Error('connection refused postgresql://opspilot:secret@db:5432/opspilot');
        }
    };

    const hbRes = await publishWorkerHeartbeat(failingPool, {
        workerId: 'worker-test-3',
        deps: {
            getDockerStatus: async () => ({ available: true, serverVersion: '27.3.1', runningContainers: 0, containers: [] }),
            getContainerStats: async () => ({ available: true, stats: [] })
        },
        logger: { error: (msg, meta) => errors.push({ msg, meta }), warn: () => {}, info: () => {} }
    });

    assert.equal(hbRes.ok, false);
    assert.ok(!hbRes.error.includes('secret'));
    assert.equal(errors.length, 1);

    const offlineOk = await markWorkerOffline(failingPool, 'worker-test-3', {
        error: (msg, meta) => errors.push({ msg, meta })
    });
    assert.equal(offlineOk, false);
    assert.equal(errors.length, 2);
});

test('worker heartbeat loop marks worker offline on graceful shutdown', async () => {
    const queries = [];
    const pool = {
        async query(sql, params) {
            queries.push({ sql, params });
            return { rows: [] };
        }
    };

    const stopHeartbeat = startHeartbeatLoop({
        pool,
        workerId: 'worker-loop-1',
        intervalMs: 5000,
        deps: {
            getDockerStatus: async () => ({ available: true, serverVersion: '27.3.1', runningContainers: 1, containers: [] }),
            getContainerStats: async () => ({ available: true, stats: [] })
        },
        logger: { error: () => {}, warn: () => {}, info: () => {} }
    });

    await new Promise(resolve => setTimeout(resolve, 30));
    await stopHeartbeat();

    assert.ok(queries.some(q => q.sql.includes('INSERT INTO worker_heartbeats')));
    assert.ok(queries.some(q => q.sql.includes("SET status = 'offline'") && q.params[0] === 'worker-loop-1'));
});

test('worker executes image_list job and handles Docker unavailable failure', async () => {
    const job = {
        id: 'job-img-list-1',
        type: 'image_list',
        requested_by: 'user-1',
        payload: {}
    };

    const { pool, queries } = createMockPool(job);
    const processed = await runOneCycle(pool, {
        listOpsPilotImages: async () => ([
            { repository: 'opspilot-fastapi-demo', tag: 'v1.0.0', imageId: 'sha256:aaa', created: 'now', size: '120MB' }
        ])
    });

    assert.equal(processed, true);
    const successUpdate = queries.find(q => typeof q === 'object' && q.sql.includes("SET status = 'succeeded'") && q.sql.includes('UPDATE jobs'));
    assert.ok(successUpdate);
    const parsedResult = JSON.parse(successUpdate.params[0]);
    assert.equal(parsedResult.images.length, 1);
    assert.equal(parsedResult.images[0].repository, 'opspilot-fastapi-demo');

    const failJob = {
        id: 'job-img-list-2',
        type: 'image_list',
        requested_by: 'user-1',
        payload: {}
    };
    const { pool: failPool, queries: failQueries } = createMockPool(failJob);
    const failProcessed = await runOneCycle(
        failPool,
        {
            listOpsPilotImages: async () => {
                throw new Error('Cannot connect to Docker daemon');
            }
        },
        { error: () => {}, warn: () => {}, info: () => {} }
    );

    assert.equal(failProcessed, true);
    const failedUpdate = failQueries.find(q => typeof q === 'object' && q.sql.includes("SET status = 'failed'") && q.sql.includes('UPDATE jobs'));
    assert.ok(failedUpdate);
    assert.match(failedUpdate.params[0], /Cannot connect to Docker daemon/);
});

test('worker executes image_cleanup job with dryRun default, explicit deletion, and resilient audit logging', async () => {
    const dryJob = {
        id: 'job-img-cleanup-dry',
        type: 'image_cleanup',
        requested_by: 'user-1',
        payload: { keepReferences: ['opspilot-api:v1'] }
    };

    let receivedOpts = null;
    const { pool: dryPool, queries: dryQueries } = createMockPool(dryJob);
    await runOneCycle(dryPool, {
        cleanupUnusedOpsPilotImages: async (opts) => {
            receivedOpts = opts;
            return {
                dryRun: opts.dryRun,
                candidates: ['opspilot-api:old'],
                removed: [],
                skipped: [{ reference: 'opspilot-api:v1', reason: 'protected' }],
                failed: []
            };
        },
        recordAuditEvent: async () => {}
    });

    assert.equal(receivedOpts.dryRun, true);
    const drySuccess = dryQueries.find(q => typeof q === 'object' && q.sql.includes("SET status = 'succeeded'") && q.sql.includes('UPDATE jobs'));
    assert.ok(drySuccess);
    assert.equal(JSON.parse(drySuccess.params[0]).dryRun, true);

    const liveJob = {
        id: 'job-img-cleanup-live',
        type: 'image_cleanup',
        requested_by: 'user-1',
        payload: { dryRun: false, keepReferences: [] }
    };
    const { pool: livePool, queries: liveQueries } = createMockPool(liveJob);
    await runOneCycle(livePool, {
        cleanupUnusedOpsPilotImages: async (opts) => {
            receivedOpts = opts;
            return {
                dryRun: false,
                candidates: ['opspilot-api:old'],
                removed: ['opspilot-api:old'],
                skipped: [],
                failed: []
            };
        },
        recordAuditEvent: async () => {
            throw new Error('audit DB unavailable');
        }
    });

    assert.equal(receivedOpts.dryRun, false);
    const liveSuccess = liveQueries.find(q => typeof q === 'object' && q.sql.includes("SET status = 'succeeded'") && q.sql.includes('UPDATE jobs'));
    assert.ok(liveSuccess);
    assert.deepEqual(JSON.parse(liveSuccess.params[0]).removed, ['opspilot-api:old']);
});

test('worker singleton advisory lock acquires, rejects duplicates, and releases cleanly', async () => {
    let locked = false;
    const client = {
        async query(sql) {
            if (sql.includes('pg_try_advisory_lock')) {
                if (locked) return { rows: [{ acquired: false }] };
                locked = true;
                return { rows: [{ acquired: true }] };
            }
            if (sql.includes('pg_advisory_unlock')) {
                locked = false;
                return { rows: [{ pg_advisory_unlock: true }] };
            }
            return { rows: [] };
        }
    };

    const first = await acquireWorkerSingletonLock(client, { logger: { warn: () => {} } });
    const duplicate = await acquireWorkerSingletonLock(client, { logger: { warn: () => {} } });
    assert.equal(first, true);
    assert.equal(duplicate, false);

    const released = await releaseWorkerSingletonLock(client, { logger: { warn: () => {} } });
    assert.equal(released, true);
    assert.equal(locked, false);
});

test('checkWorkerToolchain reports installed and missing CLI tools safely without shell', async () => {
    const toolchain = await checkWorkerToolchain({
        execFileImpl: (cmd, args, opts, cb) => {
            assert.equal(opts.shell, false);
            if (cmd === 'docker') {
                cb(null, 'Docker version 27.5.1, build abc\n', '');
                return;
            }
            if (cmd === 'terraform') {
                cb(null, JSON.stringify({ terraform_version: '1.9.8' }), '');
                return;
            }
            const err = new Error(`spawn ${cmd} ENOENT`);
            err.code = 'ENOENT';
            cb(err, '', '');
        }
    });

    assert.equal(toolchain.docker.installed, true);
    assert.equal(toolchain.terraform.installed, true);
    assert.equal(toolchain.terraform.version, '1.9.8');
    assert.equal(toolchain.kubectl.installed, false);
});
