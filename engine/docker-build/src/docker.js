const path = require('node:path');

const REPOSITORY_PATTERN = /^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/;
const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function createDockerBuildCommand({
    repository,
    tag = 'latest',
    dockerfile,
    context
}) {
    if (typeof repository !== 'string' || !REPOSITORY_PATTERN.test(repository)) {
        throw new Error('Invalid Docker image repository.');
    }

    if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
        throw new Error('Invalid Docker image tag.');
    }

    if (typeof dockerfile !== 'string' || !dockerfile.trim()) {
        throw new Error('Dockerfile path is required.');
    }

    if (typeof context !== 'string' || !context.trim()) {
        throw new Error('Docker build context is required.');
    }

    return {
        command: 'docker',
        args: [
            'build',
            '--file',
            path.resolve(dockerfile),
            '--tag',
            `${repository}:${tag}`,
            path.resolve(context)
        ]
    };
}

module.exports = {
    createDockerBuildCommand
};
