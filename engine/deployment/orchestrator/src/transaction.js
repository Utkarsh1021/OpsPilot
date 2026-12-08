const { execFile } = require('node:child_process');

const {
    runImageLifecycle
} = require('../../../image-lifecycle/src/lifecycle');
const {
    deployCompose,
    validateComposeConfig
} = require('../../docker-compose/src/deploy');
const {
    discoverPreviousImage
} = require('../../rollback/src/discovery');
const {
    executeRollback
} = require('../../rollback/src/rollback');
const {
    acquireDeploymentLock,
    releaseDeploymentLock,
    createReleaseId,
    recordDeployment
} = require('../../rollback/src/releases');

const RELEASE_TAG_PATTERN =
    /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

async function runDeploymentTransaction({
    configPath,
    tag,
    environment = 'development',
    projectName: customProjectName,
    baseUrl,
    runLifecycle = runImageLifecycle,
    validateCompose = validateComposeConfig,
    discoverPrevious = discoverPreviousImage,
    deploy = deployCompose,
    rollback = executeRollback,
    recordRelease = recordDeployment,
    storeRoot,
    storePath,
    execFileImpl = execFile,
    healthVerifier,
    healthAttempts = 10,
    healthIntervalMs = 2000,
    healthTimeoutMs = 3000
}) {
    if (typeof configPath !== 'string' || !configPath.trim()) {
        throw new Error('Project configuration path is required.');
    }

    if (
        typeof tag !== 'string' ||
        !RELEASE_TAG_PATTERN.test(tag) ||
        tag.toLowerCase() === 'latest'
    ) {
        throw new Error(
            'A valid, explicit release tag is required. The latest tag is not allowed.'
        );
    }

    const startedAt = new Date();
    const startTime = Date.now();
    const releaseId = createReleaseId('rel');

    let lockKey = null;
    let lifecycle = null;
    let composeContext = null;
    let previousDiscovery = null;

    const persistAndReturn = (result) => {
        const slug = result.slug || lifecycle?.slug || composeContext?.slug;
        const project = result.project || lifecycle?.project || composeContext?.project;

        let releaseRecord = null;
        if (slug && typeof recordRelease === 'function') {
            releaseRecord = recordRelease({
                releaseId,
                project: project || slug,
                slug,
                environment,
                tag,
                imageReference: result.image || null,
                imageId: result.imageId || null,
                repoDigests: result.repoDigests || [],
                previousImageReference: result.previousImage || null,
                previousImageId: result.previousImageId || null,
                status: result.status,
                stage: result.stage,
                startedAt: result.startedAt,
                completedAt: result.completedAt,
                durationMs: result.durationMs,
                health: result.deployment?.health || null,
                rollback: result.rollback || null,
                error: result.error || null
            }, {
                environment,
                storeRoot,
                storePath
            });
        }

        return {
            ...result,
            releaseId,
            release: releaseRecord
        };
    };

    const createResult = (status, stage, details = {}) => ({
        status,
        stage,
        configPath,
        environment,
        tag,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        ...details
    });

    try {
        // Stage 1: Build and inspect the versioned image.
        try {
            lifecycle = await runLifecycle({
                configPath,
                tag
            });
        } catch (error) {
            return persistAndReturn(
                createResult('failed', 'image-lifecycle', {
                    error: error.message
                })
            );
        }

        if (
            !lifecycle ||
            lifecycle.status !== 'success' ||
            typeof lifecycle.image !== 'string' ||
            !lifecycle.image.trim()
        ) {
            return persistAndReturn(
                createResult('failed', lifecycle?.stage === 'inspection' ? 'inspection' : 'image-lifecycle', {
                    project: lifecycle?.project || null,
                    slug: lifecycle?.slug || null,
                    image: lifecycle?.image || null,
                    lifecycle: lifecycle || null,
                    error: lifecycle?.error || 'Image lifecycle did not produce a valid image.'
                })
            );
        }

        const imageId = lifecycle.inspection?.imageId || null;
        const repoDigests = lifecycle.inspection?.repoDigests || [];

        if (lifecycle.slug) {
            lockKey = acquireDeploymentLock({
                slug: lifecycle.slug,
                environment
            });
        }

        // Stage 2: Validate Compose configuration before touching running containers.
        try {
            composeContext = await validateCompose({
                configPath,
                imageReference: lifecycle.image,
                projectName: customProjectName,
                baseUrl,
                execFileImpl
            });
        } catch (error) {
            return persistAndReturn(
                createResult('failed', 'compose-validation', {
                    project: lifecycle.project,
                    slug: lifecycle.slug,
                    image: lifecycle.image,
                    imageId,
                    repoDigests,
                    lifecycle,
                    error: error.message
                })
            );
        }

        if (!lockKey && composeContext?.slug) {
            lockKey = acquireDeploymentLock({
                slug: composeContext.slug,
                environment
            });
        }

        // Stage 3: Capture previous image from running container(s).
        try {
            previousDiscovery = await discoverPrevious({
                projectName: composeContext.projectName,
                composeFile: composeContext.composeFile,
                service: composeContext.service,
                expectedRepository: composeContext.expectedRepository,
                execFileImpl
            });
        } catch (error) {
            previousDiscovery = {
                status: 'invalid',
                imageReference: null,
                imageId: null,
                containerIds: [],
                replicaCount: 0,
                error: error.message
            };
        }

        const previousImage = previousDiscovery?.status === 'found'
            ? previousDiscovery.imageReference
            : null;
        const previousImageId = previousDiscovery?.status === 'found'
            ? previousDiscovery.imageId
            : null;

        // Stage 4: Deploy new version and verify health.
        let deployment;
        try {
            const deployOptions = {
                configPath,
                imageReference: lifecycle.image,
                projectName: composeContext.projectName,
                baseUrl,
                skipValidation: true,
                execFileImpl,
                healthAttempts,
                healthIntervalMs,
                healthTimeoutMs
            };

            if (healthVerifier) {
                deployOptions.healthVerifier = healthVerifier;
            }

            deployment = await deploy(deployOptions);
        } catch (error) {
            deployment = {
                status: 'failed',
                stage: 'deploy',
                error: error.message,
                health: null
            };
        }

        if (deployment && deployment.status === 'success') {
            return persistAndReturn(
                createResult('success', 'complete', {
                    project: lifecycle.project,
                    slug: lifecycle.slug,
                    image: lifecycle.image,
                    imageId,
                    repoDigests,
                    previousImage,
                    previousImageId,
                    previousDiscovery,
                    lifecycle,
                    deployment
                })
            );
        }

        // Stage 5: Deployment or health check failed.
        // If deployment failed during Compose up or health check:
        if (!previousImage) {
            // First deployment or invalid previous image: preserve failed deployment for diagnosis.
            const reason = previousDiscovery?.status === 'invalid'
                ? previousDiscovery.error
                : 'No valid previous deployment exists for rollback; preserving failed deployment for diagnosis.';

            const rollbackResult = {
                outcome: 'rollback_unavailable',
                targetImage: previousDiscovery?.imageReference || null,
                targetImageId: previousDiscovery?.imageId || null,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 0,
                deployment: null,
                health: null,
                error: reason
            };

            return persistAndReturn(
                createResult('rollback_unavailable', 'rollback', {
                    project: lifecycle.project,
                    slug: lifecycle.slug,
                    image: lifecycle.image,
                    imageId,
                    repoDigests,
                    previousImage: previousDiscovery?.imageReference || null,
                    previousImageId: previousDiscovery?.imageId || null,
                    previousDiscovery,
                    lifecycle,
                    deployment,
                    rollback: rollbackResult,
                    error: deployment?.error || 'Deployment failed and rollback is unavailable.'
                })
            );
        }

        const rollbackResult = await rollback({
            configPath,
            previousImage,
            previousImageId,
            projectName: composeContext.projectName,
            baseUrl,
            deploy,
            execFileImpl,
            healthVerifier,
            healthAttempts,
            healthIntervalMs,
            healthTimeoutMs
        });

        const finalStatus = rollbackResult.outcome === 'rolled_back'
            ? 'rolled_back'
            : rollbackResult.outcome === 'rollback_unavailable'
                ? 'rollback_unavailable'
                : 'rollback_failed';

        return persistAndReturn(
            createResult(finalStatus, 'rollback', {
                project: lifecycle.project,
                slug: lifecycle.slug,
                image: lifecycle.image,
                imageId,
                repoDigests,
                previousImage,
                previousImageId,
                previousDiscovery,
                lifecycle,
                deployment,
                rollback: rollbackResult,
                error: deployment?.error || rollbackResult.error || 'Deployment failed.'
            })
        );
    } finally {
        if (lockKey) {
            releaseDeploymentLock(lockKey);
        }
    }
}

module.exports = {
    runDeploymentTransaction
};
