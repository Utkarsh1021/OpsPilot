const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
let YAML;
try {
    YAML = require('yaml');
} catch {
    YAML = require('../../api/node_modules/yaml');
}
const { getConfig, REPO_ROOT } = require('../../api/src/config/env');
const { resolveInsideRepo } = require('../../api/src/utils/paths');
const { redactSecrets } = require('../../api/src/utils/redact');
const { recordAuditEvent } = require('../../api/src/utils/audit');
const {
    listOpsPilotImages,
    cleanupUnusedOpsPilotImages,
    runImageLifecycle,
    runDeploymentTransaction,
    executeRollback
} = require('../../api/src/adapters/dockerAdapter');
const {
    runTerraformAction
} = require('../../api/src/adapters/terraformAdapter');
const {
    runAnsiblePlaybook
} = require('../../api/src/adapters/ansibleAdapter');
const {
    runPuppetAction
} = require('../../api/src/adapters/puppetAdapter');
const {
    getKubernetesOverview,
    getRolloutStatus,
    rollbackDeployment,
    applyKubernetesWorkload,
    deployToKubernetes,
    rollbackKubernetesDeployment
} = require('../../api/src/adapters/kubernetesAdapter');
const {
    getHelmStatus,
    rollbackHelmRelease,
    installOrUpgradeHelmRelease
} = require('../../api/src/adapters/helmAdapter');
const {
    triggerJenkinsJob
} = require('../../api/src/adapters/jenkinsAdapter');
const {
    evaluateProjectNagiosHealth
} = require('../../api/src/adapters/nagiosAdapter');

async function appendJobLog(pool, jobId, level, source, message) {
    await pool.query(
        `INSERT INTO job_logs (job_id, level, source, message)
         VALUES ($1, $2, $3, $4)`,
        [jobId, level, source, redactSecrets(String(message))]
    );
}

/**
 * Ensure project YAML config exists on the worker filesystem, materializing it from
 * job.payload.configJson or PostgreSQL projects.config_json if absent.
 */
async function ensureProjectConfigMaterialized(pool, job) {
    const configPath = job?.payload?.configPath;
    if (!configPath) {
        return;
    }

    const targetAbs = resolveInsideRepo(configPath, {
        mustExist: false,
        baseDir: REPO_ROOT,
        boundaryDir: path.join(REPO_ROOT, 'configs/projects')
    });

    if (fs.existsSync(targetAbs)) {
        // Verify symlink safety when file already exists
        resolveInsideRepo(configPath, {
            mustExist: true,
            baseDir: REPO_ROOT,
            boundaryDir: path.join(REPO_ROOT, 'configs/projects')
        });
        return;
    }

    let configJson = job.payload.configJson || null;
    if (!configJson && job.project_id) {
        const projRes = await pool.query('SELECT config_json FROM projects WHERE id = $1', [job.project_id]);
        configJson = projRes.rows[0]?.config_json || null;
    }

    if (configJson && typeof configJson === 'object') {
        fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
        fs.writeFileSync(targetAbs, YAML.stringify(configJson), 'utf8');
    }
}

async function handleBuildJob(pool, job, deps = {}) {
    const lifecycleFn = deps.runImageLifecycle || runImageLifecycle;
    const { buildId, configPath, tag, imageReference } = job.payload;

    if (!deps.runImageLifecycle) {
        await ensureProjectConfigMaterialized(pool, job);
    }

    await pool.query("UPDATE builds SET status = 'running' WHERE id = $1", [buildId]);
    await appendJobLog(pool, job.id, 'info', 'worker', `Starting Docker build for ${imageReference}`);

    const result = await lifecycleFn({ configPath, tag });

    if (result.status !== 'success') {
        await pool.query(
            `UPDATE builds
             SET status = 'failed',
                 error_message = $1,
                 duration_ms = $2,
                 completed_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [
                redactSecrets(result.error || 'Build failed'),
                result.build?.durationMs || null,
                buildId
            ]
        );
        await appendJobLog(pool, job.id, 'error', 'docker-build', result.error || 'Build failed');
        throw new Error(result.error || 'Docker build failed');
    }

    await pool.query(
        `UPDATE builds
         SET status = 'succeeded',
             image_id = $1,
             repo_digests = $2::jsonb,
             duration_ms = $3,
             completed_at = CURRENT_TIMESTAMP
         WHERE id = $4`,
        [
            result.inspection?.imageId || null,
            JSON.stringify(result.inspection?.repoDigests || []),
            result.build?.durationMs || null,
            buildId
        ]
    );
    await appendJobLog(pool, job.id, 'info', 'docker-build', `Build succeeded: ${imageReference} (${result.inspection?.imageId || 'no-id'})`);

    return result;
}

async function handleDeployJob(pool, job, deps = {}) {
    const deployTxFn = deps.runDeploymentTransaction || runDeploymentTransaction;
    if (!deps.runDeploymentTransaction) {
        await ensureProjectConfigMaterialized(pool, job);
    }
    const {
        deploymentId,
        configPath,
        configJson,
        projectSlug,
        deploymentTarget = 'compose',
        tag,
        imageReference,
        environment,
        composeProjectName,
        baseUrl,
        healthCheck
    } = job.payload;

    await pool.query(
        "UPDATE deployments SET status = 'running', stage = 'deploying', started_at = CURRENT_TIMESTAMP WHERE id = $1",
        [deploymentId]
    );
    await appendJobLog(
        pool,
        job.id,
        'info',
        'worker',
        `Starting ${deploymentTarget === 'kubernetes' ? 'Kubernetes' : 'transactional Docker Compose'} deployment (${environment}) for tag ${tag}`
    );

    let txResult;
    if (deploymentTarget === 'kubernetes') {
        const k8sFn = deps.deployToKubernetes || deployToKubernetes;
        const namespace = configJson?.spec?.deployment?.kubernetes?.namespace || getConfig().integrations.kubernetesNamespace || 'opspilot';
        const workloadName = projectSlug || configJson?.metadata?.slug || composeProjectName;
        let port = 8000;
        if (baseUrl) {
            try {
                const parsedPort = Number(new URL(baseUrl).port);
                if (Number.isInteger(parsedPort) && parsedPort > 0) port = parsedPort;
            } catch {
                // Keep default port 8000
            }
        }
        const k8sResult = await k8sFn({
            namespace,
            name: workloadName,
            image: imageReference,
            port,
            replicas: 1
        });
        txResult = {
            ...k8sResult,
            deployment: {
                health: k8sResult.rolloutOutput
                    ? { healthy: k8sResult.status === 'success', target: 'kubernetes', namespace, deployment: workloadName, output: k8sResult.rolloutOutput }
                    : null
            }
        };
    } else {
        txResult = await deployTxFn({
            configPath,
            tag,
            environment,
            projectName: composeProjectName,
            baseUrl: baseUrl || undefined,
            ...(healthCheck?.attempts ? { healthAttempts: healthCheck.attempts } : {}),
            ...(healthCheck?.intervalMs ? { healthIntervalMs: healthCheck.intervalMs } : {}),
            ...(healthCheck?.timeoutMs ? { healthTimeoutMs: healthCheck.timeoutMs } : {})
        });
    }

    await pool.query(
        `UPDATE deployments
         SET status = $1,
             stage = $2,
             image_id = $3,
             previous_image_reference = $4,
             previous_image_id = $5,
             health_result = $6::jsonb,
             duration_ms = $7,
             error_message = $8,
             completed_at = CURRENT_TIMESTAMP
         WHERE id = $9`,
        [
            txResult.status,
            txResult.stage,
            txResult.imageId || null,
            txResult.previousImage || null,
            txResult.previousImageId || null,
            txResult.deployment?.health ? JSON.stringify(txResult.deployment.health) : null,
            txResult.durationMs || null,
            txResult.error ? redactSecrets(txResult.error) : null,
            deploymentId
        ]
    );

    if (txResult.rollback) {
        const rb = txResult.rollback;
        const rollbackRecordId = crypto.randomUUID();
        const rollbackId = `rbk_${Date.now()}_${rollbackRecordId.slice(0, 8)}`;

        await pool.query(
            `INSERT INTO rollbacks (
                id, rollback_id, deployment_id, project_id, environment_id, job_id,
                failed_image_reference, target_image_reference, target_image_id,
                outcome, health_result, duration_ms, error_message, triggered_by,
                started_at, completed_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16)`,
            [
                rollbackRecordId,
                rollbackId,
                deploymentId,
                job.project_id,
                job.environment_id,
                job.id,
                txResult.image || null,
                rb.targetImage || null,
                rb.targetImageId || null,
                rb.outcome,
                rb.health ? JSON.stringify(rb.health) : null,
                rb.durationMs || 0,
                rb.error ? redactSecrets(rb.error) : null,
                job.requested_by,
                rb.startedAt || new Date().toISOString(),
                rb.completedAt || new Date().toISOString()
            ]
        );
        await appendJobLog(
            pool,
            job.id,
            rb.outcome === 'rolled_back' ? 'warn' : 'error',
            'rollback',
            `Rollback outcome: ${rb.outcome} (target: ${rb.targetImage || 'none'}). ${rb.error || ''}`
        );
    }

    if (txResult.status !== 'success') {
        await appendJobLog(pool, job.id, 'error', 'deploy', txResult.error || `Deployment ended with status ${txResult.status}`);
        throw new Error(txResult.error || `Deployment failed with status: ${txResult.status}`);
    }

    if (configJson?.spec?.monitoring?.nagios?.postDeployCheck === true) {
        const nagiosFn = deps.evaluateProjectNagiosHealth || evaluateProjectNagiosHealth;
        try {
            const nagiosResult = await nagiosFn({
                project: { slug: projectSlug, config_json: configJson }
            });
            const mergedHealth = {
                ...(txResult.deployment?.health || {}),
                nagios: nagiosResult
            };
            await pool.query(
                'UPDATE deployments SET health_result = $1::jsonb WHERE id = $2',
                [JSON.stringify(redactSecrets(mergedHealth)), deploymentId]
            );
            const logLevel = nagiosResult.status === 'CRITICAL'
                ? 'error'
                : (['WARNING', 'UNKNOWN', 'UNAVAILABLE', 'NOT_CONFIGURED'].includes(nagiosResult.status) ? 'warn' : 'info');
            await appendJobLog(pool, job.id, logLevel, 'nagios', nagiosResult.message);

            if (nagiosResult.status === 'CRITICAL' && !nagiosResult.remediation?.enabled) {
                await appendJobLog(
                    pool,
                    job.id,
                    'warn',
                    'nagios',
                    'Automatic remediation is disabled; manual operator review required.'
                );
            }
            txResult.nagiosHealth = nagiosResult;
        } catch (nagiosErr) {
            await appendJobLog(pool, job.id, 'warn', 'nagios', `Post-deploy Nagios check error (non-blocking): ${nagiosErr.message}`);
        }
    }

    await appendJobLog(pool, job.id, 'info', 'deploy', `Deployment succeeded: ${txResult.image}`);
    return txResult;
}

async function handleRollbackJob(pool, job, deps = {}) {
    const rollbackFn = deps.executeRollback || executeRollback;
    if (!deps.executeRollback) {
        await ensureProjectConfigMaterialized(pool, job);
    }
    const {
        rollbackRecordId,
        rollbackId,
        deploymentId,
        projectSlug,
        configJson,
        deploymentTarget = 'compose',
        configPath,
        previousImage,
        previousImageId,
        failedImage,
        composeProjectName,
        baseUrl
    } = job.payload;

    await appendJobLog(pool, job.id, 'info', 'rollback', `Starting manual ${deploymentTarget} rollback to ${previousImage}`);

    let result;
    if (deploymentTarget === 'kubernetes') {
        const k8sRbFn = deps.rollbackKubernetesDeployment || rollbackKubernetesDeployment;
        const namespace = configJson?.spec?.deployment?.kubernetes?.namespace || getConfig().integrations.kubernetesNamespace || 'opspilot';
        const workloadName = projectSlug || configJson?.metadata?.slug || composeProjectName;
        result = await k8sRbFn({
            namespace,
            deployment: workloadName,
            previousImage
        });
    } else {
        result = await rollbackFn({
            configPath,
            previousImage,
            previousImageId,
            projectName: composeProjectName,
            baseUrl: baseUrl || undefined
        });
    }

    await pool.query(
        `INSERT INTO rollbacks (
            id, rollback_id, deployment_id, project_id, environment_id, job_id,
            failed_image_reference, target_image_reference, target_image_id,
            outcome, health_result, duration_ms, error_message, triggered_by,
            started_at, completed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16)`,
        [
            rollbackRecordId || crypto.randomUUID(),
            rollbackId,
            deploymentId,
            job.project_id,
            job.environment_id,
            job.id,
            failedImage || null,
            result.targetImage || previousImage,
            result.targetImageId || previousImageId || null,
            result.outcome,
            result.health ? JSON.stringify(result.health) : null,
            result.durationMs || 0,
            result.error ? redactSecrets(result.error) : null,
            job.requested_by,
            result.startedAt,
            result.completedAt
        ]
    );

    if (result.outcome !== 'rolled_back') {
        await appendJobLog(pool, job.id, 'error', 'rollback', result.error || `Rollback failed (${result.outcome})`);
        throw new Error(result.error || `Rollback outcome: ${result.outcome}`);
    }

    await appendJobLog(pool, job.id, 'info', 'rollback', `Manual rollback to ${previousImage} succeeded.`);
    return result;
}

async function handleInfraJob(pool, job, deps = {}) {
    const { runId, provider, action, target, options = {} } = job.payload;

    await pool.query("UPDATE infrastructure_runs SET status = 'running', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [runId]);
    await appendJobLog(pool, job.id, 'info', provider, `Executing ${provider}:${action} (${target || 'default'})`);

    let summary;
    try {
        switch (provider) {
            case 'terraform': {
                const fn = deps.runTerraformAction || runTerraformAction;
                summary = await fn({
                    workspacePath: target || 'infrastructure/terraform/docker-lab',
                    action,
                    varFile: options.varFile || null
                });
                break;
            }
            case 'ansible': {
                const fn = deps.runAnsiblePlaybook || runAnsiblePlaybook;
                summary = await fn({
                    playbookPath: target || 'infrastructure/ansible/playbooks/setup.yml',
                    checkOnly: action === 'syntax-check'
                });
                break;
            }
            case 'puppet': {
                const fn = deps.runPuppetAction || runPuppetAction;
                summary = await fn({
                    manifestPath: target || 'infrastructure/puppet/manifests/site.pp',
                    action
                });
                break;
            }
            case 'kubernetes': {
                if (action === 'status') {
                    const fn = deps.getKubernetesOverview || getKubernetesOverview;
                    summary = await fn({ namespace: options.namespace || null });
                } else if (action === 'rollout_status') {
                    const fn = deps.getRolloutStatus || getRolloutStatus;
                    summary = await fn({ namespace: options.namespace || 'opspilot', deployment: target || 'taskflow-backend' });
                } else if (action === 'rollback') {
                    const fn = deps.rollbackDeployment || rollbackDeployment;
                    summary = await fn({ namespace: options.namespace || 'opspilot', deployment: target || 'taskflow-backend' });
                } else if (action === 'apply_workload') {
                    const fn = deps.applyKubernetesWorkload || applyKubernetesWorkload;
                    summary = await fn({
                        namespace: options.namespace || 'opspilot',
                        name: target,
                        image: options.image,
                        port: options.port || 8000,
                        replicas: options.replicas || 1,
                        configMapName: options.configMapName || null,
                        secretName: options.secretName || null
                    });
                } else {
                    throw new Error(`Unsupported Kubernetes action: ${action}`);
                }
                break;
            }
            case 'helm': {
                if (action === 'status') {
                    const fn = deps.getHelmStatus || getHelmStatus;
                    summary = await fn();
                } else if (action === 'install' || action === 'upgrade') {
                    const fn = deps.installOrUpgradeHelmRelease || installOrUpgradeHelmRelease;
                    summary = await fn({
                        releaseName: target,
                        chartPath: options.chartPath || 'infrastructure/helm/opspilot',
                        namespace: options.namespace || 'default',
                        createNamespace: action === 'install'
                    });
                } else if (action === 'rollback') {
                    const fn = deps.rollbackHelmRelease || rollbackHelmRelease;
                    summary = await fn({
                        releaseName: target,
                        namespace: options.namespace || 'default',
                        revision: options.revision
                    });
                } else {
                    throw new Error(`Unsupported Helm action: ${action}`);
                }
                break;
            }
            case 'jenkins': {
                const fn = deps.triggerJenkinsJob || triggerJenkinsJob;
                summary = await fn(target, options.parameters || {}, {
                    trackBuild: options.trackBuild !== false
                });
                break;
            }
            default:
                throw new Error(`Unsupported infrastructure provider: ${provider}`);
        }

        await pool.query(
            `UPDATE infrastructure_runs
             SET status = 'succeeded',
                 summary = $1::jsonb,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [JSON.stringify(redactSecrets(summary)), runId]
        );
        await appendJobLog(pool, job.id, 'info', provider, `Completed ${provider}:${action} successfully.`);
        return summary;
    } catch (error) {
        await pool.query(
            `UPDATE infrastructure_runs
             SET status = 'failed',
                 summary = $1::jsonb,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [JSON.stringify({ error: redactSecrets(error.message) }), runId]
        );
        await appendJobLog(pool, job.id, 'error', provider, `Failed ${provider}:${action}: ${error.message}`);
        throw error;
    }
}

async function handleImageListJob(pool, job, deps = {}) {
    const listFn = deps.listOpsPilotImages || listOpsPilotImages;
    await appendJobLog(pool, job.id, 'info', 'docker', 'Listing OpsPilot managed Docker images...');

    try {
        const images = await listFn();
        const normalized = Array.isArray(images) ? images : [];
        await appendJobLog(pool, job.id, 'info', 'docker', `Found ${normalized.length} OpsPilot Docker image(s).`);
        return { images: normalized };
    } catch (error) {
        await appendJobLog(pool, job.id, 'error', 'docker', `Failed to list OpsPilot Docker images: ${error.message}`);
        throw error;
    }
}

async function handleImageCleanupJob(pool, job, deps = {}) {
    const cleanupFn = deps.cleanupUnusedOpsPilotImages || cleanupUnusedOpsPilotImages;
    const auditFn = deps.recordAuditEvent || recordAuditEvent;
    const { dryRun = true, keepReferences = [] } = job.payload || {};
    const effectiveDryRun = dryRun !== false;

    await appendJobLog(
        pool,
        job.id,
        'info',
        'docker',
        `Starting OpsPilot Docker image cleanup (dryRun=${effectiveDryRun})`
    );

    let result;
    try {
        result = await cleanupFn({
            dryRun: effectiveDryRun,
            keepReferences: Array.isArray(keepReferences) ? keepReferences : []
        });
    } catch (error) {
        await appendJobLog(pool, job.id, 'error', 'docker', `Docker image cleanup failed: ${error.message}`);
        throw error;
    }

    const summary = {
        dryRun: Boolean(result.dryRun),
        candidates: Array.isArray(result.candidates) ? result.candidates : [],
        removed: Array.isArray(result.removed) ? result.removed : [],
        skipped: Array.isArray(result.skipped) ? result.skipped : [],
        failed: Array.isArray(result.failed) ? result.failed : []
    };

    await appendJobLog(
        pool,
        job.id,
        summary.failed.length > 0 ? 'warn' : 'info',
        'docker',
        `Image cleanup completed (dryRun=${summary.dryRun}): ${summary.candidates.length} candidate(s), ${summary.removed.length} removed, ${summary.skipped.length} skipped, ${summary.failed.length} failed.`
    );

    try {
        await auditFn({
            userId: job.requested_by || null,
            action: 'images.cleanup.completed',
            resourceType: 'docker_images',
            resourceId: job.id,
            status: summary.failed.length > 0 ? 'partial' : 'success',
            metadata: {
                dryRun: summary.dryRun,
                candidates: summary.candidates,
                removedCount: summary.removed.length,
                skippedCount: summary.skipped.length,
                failedCount: summary.failed.length
            },
            dbPool: pool
        });
    } catch (auditError) {
        await appendJobLog(
            pool,
            job.id,
            'warn',
            'audit',
            `Audit logging failed after completed image cleanup: ${auditError.message}`
        );
    }

    return summary;
}

async function processJob(pool, job, deps = {}) {
    switch (job.type) {
        case 'build':
            return handleBuildJob(pool, job, deps);
        case 'deploy':
            return handleDeployJob(pool, job, deps);
        case 'rollback':
            return handleRollbackJob(pool, job, deps);
        case 'image_list':
            return handleImageListJob(pool, job, deps);
        case 'image_cleanup':
            return handleImageCleanupJob(pool, job, deps);
        default:
            if (job.type.startsWith('infra_')) {
                return handleInfraJob(pool, job, deps);
            }
            throw new Error(`Unsupported job type: ${job.type}`);
    }
}

module.exports = {
    processJob,
    appendJobLog
};
