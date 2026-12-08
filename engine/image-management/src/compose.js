const path = require('node:path');

const PROJECT_NAME_PATTERN =
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function createComposeCommand({
    projectName,
    composeFile,
    action = 'up'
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

    if (!['config', 'up'].includes(action)) {
        throw new Error('Unsupported Compose action.');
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
        args.push('up', '--detach', '--no-build');
    }

    return {
        command: 'docker',
        args
    };
}

module.exports = {
    createComposeCommand
};