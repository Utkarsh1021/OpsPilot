
const path = require('node:path');

const PROJECT_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const IMAGE_REFERENCE_PATTERN =
    /^(opspilot-[a-z0-9][a-z0-9._/-]*):[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function createComposeCommand({
    projectName,
    composeFile,
    service,
    action = 'up',
    imageReference
}) {
    if (
        typeof projectName !== 'string' ||
        !PROJECT_NAME_PATTERN.test(projectName)
    ) {
        throw new Error('Invalid Compose project name.');
    }

    if (
        typeof composeFile !== 'string' ||
        !composeFile.trim()
    ) {
        throw new Error('Compose file path is required.');
    }

    if (!['config', 'up', 'ps'].includes(action)) {
        throw new Error('Unsupported Compose action.');
    }

    if (
        action !== 'ps' &&
        (
            typeof imageReference !== 'string' ||
            !IMAGE_REFERENCE_PATTERN.test(imageReference)
        )
    ) {
        throw new Error('A valid OpsPilot image reference is required.');
    }

    if (
        service !== undefined &&
        (
            typeof service !== 'string' ||
            !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(service)
        )
    ) {
        throw new Error('Invalid Compose service name.');
    }

    if ((action === 'up' || action === 'ps') && !service) {
        throw new Error('Compose service is required for deployment.');
    }

    const args = [
        'compose',
        '--project-name',
        projectName,
        '--file',
        path.resolve(composeFile)
    ];

    if (action === 'config') {
        args.push('config', '--quiet');
    }

    if (action === 'up') {
        args.push('up', '--detach', '--no-build', '--pull', 'never', service);
    }

    if (action === 'ps') {
        args.push('ps', '--status', 'running', '--quiet', service);
    }

    return {
        command: 'docker',
        args,
        env: action === 'ps'
            ? {}
            : {
                OPSPILOT_IMAGE: imageReference
            }
    };
}

module.exports = {
    createComposeCommand
};