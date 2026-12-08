const { execFile } = require('node:child_process');

const {
    createComposeCommand
} = require('../../docker-compose/src/compose');
const {
    executeCommand
} = require('../../docker-compose/src/deploy');
const {
    inspectOpsPilotImage
} = require('../../../image-management/src/images');

const EXPLICIT_IMAGE_PATTERN =
    /^(opspilot-[a-z0-9][a-z0-9._/-]*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/;

function validatePreviousImageReferenceFormat({
    imageReference,
    expectedRepository
}) {
    if (typeof imageReference !== 'string' || !imageReference.trim()) {
        return {
            valid: false,
            error: 'Previous image reference is missing.'
        };
    }

    const match = EXPLICIT_IMAGE_PATTERN.exec(imageReference.trim());

    if (!match) {
        return {
            valid: false,
            error: `Invalid previous image reference: ${imageReference}`
        };
    }

    const [, repository, tag] = match;

    if (expectedRepository && repository !== expectedRepository) {
        return {
            valid: false,
            error: `Previous image repository '${repository}' does not match expected repository '${expectedRepository}'.`
        };
    }

    if (tag.toLowerCase() === 'latest') {
        return {
            valid: false,
            error: 'Previous image cannot rely on the mutable latest tag.'
        };
    }

    return {
        valid: true,
        repository,
        tag
    };
}

async function discoverPreviousImage({
    projectName,
    composeFile,
    service,
    expectedRepository,
    execFileImpl = execFile,
    inspectImage = inspectOpsPilotImage
}) {
    const psCommand = createComposeCommand({
        projectName,
        composeFile,
        service,
        action: 'ps'
    });

    const psOutput = await executeCommand(
        psCommand.command,
        psCommand.args,
        execFileImpl,
        {
            OPSPILOT_IMAGE: `${expectedRepository || 'opspilot-discovery'}:discovery`,
            ...psCommand.env
        }
    );

    const containerIds = (psOutput.stdout || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);

    if (containerIds.length === 0) {
        return {
            status: 'none',
            imageReference: null,
            imageId: null,
            repoDigests: [],
            containerIds: [],
            replicaCount: 0,
            reason: 'No running containers found for Compose service.'
        };
    }

    const inspectOutput = await executeCommand(
        'docker',
        ['inspect', ...containerIds],
        execFileImpl
    );

    let containers;
    try {
        containers = JSON.parse(inspectOutput.stdout);
    } catch (error) {
        return {
            status: 'invalid',
            imageReference: null,
            imageId: null,
            repoDigests: [],
            containerIds,
            replicaCount: containerIds.length,
            error: `Unable to parse Docker container inspect output: ${error.message}`
        };
    }

    if (!Array.isArray(containers) || containers.length !== containerIds.length) {
        return {
            status: 'invalid',
            imageReference: null,
            imageId: null,
            repoDigests: [],
            containerIds,
            replicaCount: containerIds.length,
            error: 'Docker container inspection count did not match running containers.'
        };
    }

    const refs = containers.map(container => ({
        imageReference: container?.Config?.Image || null,
        imageId: container?.Image || null
    }));

    const uniqueRefs = new Set(refs.map(entry => entry.imageReference));
    const uniqueImageIds = new Set(refs.map(entry => entry.imageId));

    if (uniqueRefs.size !== 1 || uniqueImageIds.size !== 1) {
        return {
            status: 'invalid',
            imageReference: refs[0]?.imageReference || null,
            imageId: refs[0]?.imageId || null,
            repoDigests: [],
            containerIds,
            replicaCount: containerIds.length,
            error: 'Running service replicas do not share a single image reference and digest.'
        };
    }

    const imageReference = refs[0].imageReference;
    const containerImageId = refs[0].imageId;

    const formatValidation = validatePreviousImageReferenceFormat({
        imageReference,
        expectedRepository
    });

    if (!formatValidation.valid) {
        return {
            status: 'invalid',
            imageReference,
            imageId: containerImageId,
            repoDigests: [],
            containerIds,
            replicaCount: containerIds.length,
            error: formatValidation.error
        };
    }

    let inspectedImage;
    try {
        inspectedImage = await inspectImage(imageReference, { execFileImpl });
    } catch (error) {
        return {
            status: 'invalid',
            imageReference,
            imageId: containerImageId,
            repoDigests: [],
            containerIds,
            replicaCount: containerIds.length,
            error: `Previous image is not available or invalid locally: ${error.message}`
        };
    }

    if (
        containerImageId &&
        inspectedImage?.imageId &&
        containerImageId !== inspectedImage.imageId
    ) {
        return {
            status: 'invalid',
            imageReference,
            imageId: containerImageId,
            repoDigests: inspectedImage.repoDigests || [],
            containerIds,
            replicaCount: containerIds.length,
            error: `Previous image tag '${imageReference}' no longer matches the running container image digest.`
        };
    }

    return {
        status: 'found',
        imageReference,
        imageId: inspectedImage?.imageId || containerImageId,
        repoDigests: inspectedImage?.repoDigests || [],
        containerIds,
        replicaCount: containerIds.length,
        reason: null
    };
}

module.exports = {
    discoverPreviousImage,
    validatePreviousImageReferenceFormat
};
