const { execFile } = require('node:child_process');

const {
    deployCompose,
    resolveComposeContext
} = require('../../docker-compose/src/deploy');
const {
    inspectOpsPilotImage
} = require('../../../image-management/src/images');
const {
    validatePreviousImageReferenceFormat
} = require('./discovery');

async function executeRollback({
    configPath,
    previousImage,
    previousImageId = null,
    projectName,
    baseUrl,
    deploy = deployCompose,
    inspectImage = inspectOpsPilotImage,
    execFileImpl = execFile,
    healthVerifier,
    healthAttempts = 10,
    healthIntervalMs = 2000,
    healthTimeoutMs = 3000
}) {
    const startedAt = new Date();
    const startTime = Date.now();

    const buildRollbackResult = (outcome, details = {}) => ({
        outcome,
        targetImage: previousImage || null,
        targetImageId: previousImageId || null,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        deployment: null,
        health: null,
        error: null,
        ...details
    });

    if (!configPath || typeof configPath !== 'string' || !configPath.trim()) {
        return buildRollbackResult('rollback_unavailable', {
            error: 'Project configuration path is required for rollback.'
        });
    }

    let expectedRepository;
    let resolvedProjectName = projectName;

    try {
        const context = resolveComposeContext({
            configPath,
            imageReference: previousImage,
            projectName,
            baseUrl
        });
        expectedRepository = context.expectedRepository;
        resolvedProjectName = context.projectName;
    } catch (error) {
        return buildRollbackResult('rollback_unavailable', {
            error: error.message
        });
    }

    const formatValidation = validatePreviousImageReferenceFormat({
        imageReference: previousImage,
        expectedRepository
    });

    if (!formatValidation.valid) {
        return buildRollbackResult('rollback_unavailable', {
            error: formatValidation.error
        });
    }

    let inspected;
    try {
        inspected = await inspectImage(previousImage, { execFileImpl });
    } catch (error) {
        return buildRollbackResult('rollback_unavailable', {
            error: `Rollback image cannot be inspected locally: ${error.message}`
        });
    }

    if (
        previousImageId &&
        inspected?.imageId &&
        inspected.imageId !== previousImageId
    ) {
        return buildRollbackResult('rollback_unavailable', {
            error: `Rollback image '${previousImage}' digest mismatch against previous deployment.`
        });
    }

    let deployment;
    try {
        const deployOptions = {
            configPath,
            imageReference: previousImage,
            projectName: resolvedProjectName,
            baseUrl,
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
        return buildRollbackResult('rollback_failed', {
            targetImageId: inspected?.imageId || previousImageId,
            error: error.message
        });
    }

    if (!deployment || deployment.status !== 'success') {
        return buildRollbackResult('rollback_failed', {
            targetImageId: inspected?.imageId || previousImageId,
            stage: deployment?.stage || 'deploy',
            deployment: deployment || null,
            health: deployment?.health || null,
            error: deployment?.error || 'Rollback deployment failed.'
        });
    }

    return buildRollbackResult('rolled_back', {
        targetImageId: inspected?.imageId || previousImageId,
        deployment,
        health: deployment.health || null
    });
}

module.exports = {
    executeRollback
};
