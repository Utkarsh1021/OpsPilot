const {
    runImageLifecycle
} = require('../../../image-lifecycle/src/lifecycle');

const {
    deployCompose
} = require('../../docker-compose/src/deploy');

const RELEASE_TAG_PATTERN =
    /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

async function deployProject({
    configPath,
    tag,
    runLifecycle = runImageLifecycle,
    deploy = deployCompose
}) {
    if (
        typeof configPath !== 'string' ||
        !configPath.trim()
    ) {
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

    const createResult = (status, stage, details = {}) => ({
        status,
        stage,
        configPath,
        tag,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        ...details
    });

    // Stage 1: Build and inspect the versioned image.
    let lifecycle;

    try {
        lifecycle = await runLifecycle({
            configPath,
            tag
        });
    } catch (error) {
        return createResult('failed', 'image-lifecycle', {
            error: error.message
        });
    }

    if (
        !lifecycle ||
        lifecycle.status !== 'success' ||
        typeof lifecycle.image !== 'string' ||
        !lifecycle.image.trim()
    ) {
        return createResult('failed', 'image-lifecycle', {
            error: lifecycle?.error ||
                'Image lifecycle did not produce a valid image.',
            lifecycle: lifecycle || null
        });
    }

    // Stage 2: Deploy the exact image returned by the lifecycle engine.
    let deployment;

    try {
        deployment = await deploy({
            configPath,
            imageReference: lifecycle.image
        });
    } catch (error) {
        return createResult('failed', 'deployment', {
            image: lifecycle.image,
            lifecycle,
            error: error.message
        });
    }

    if (!deployment || deployment.status !== 'success') {
        return createResult('failed', 'deployment', {
            image: lifecycle.image,
            lifecycle,
            deployment: deployment || null,
            error: deployment?.error ||
                'Application deployment was unsuccessful.'
        });
    }

    // Stage 3: Return the consolidated release result.
    return createResult('success', 'complete', {
        project: lifecycle.project,
        slug: lifecycle.slug,
        image: lifecycle.image,
        lifecycle,
        deployment
    });
}

const {
    runDeploymentTransaction
} = require('./transaction');

module.exports = {
    deployProject,
    runDeploymentTransaction
};