const { execFile } = require('node:child_process');

const IMAGE_FILTER = 'opspilot-*';

function executeDocker(args, execFileImpl = execFile) {
    return new Promise((resolve, reject) => {
        execFileImpl(
            'docker',
            args,
            {
                encoding: 'utf8',
                maxBuffer: 10 * 1024 * 1024,
                shell: false
            },
            (error, stdout, stderr) => {
                if (error) {
                    error.stderr = stderr;
                    reject(error);
                    return;
                }

                resolve(stdout);
            }
        );
    });
}

async function listOpsPilotImages({
    execFileImpl = execFile
} = {}) {
    const output = await executeDocker(
        [
            'image',
            'ls',
            '--filter',
            `reference=${IMAGE_FILTER}`,
            '--format',
            '{{json .}}'
        ],
        execFileImpl
    );

    if (!output.trim()) {
        return [];
    }

    return output
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .map((image) => ({
            repository: image.Repository,
            tag: image.Tag,
            imageId: image.ID,
            created: image.CreatedAt,
            size: image.Size
        }));
}

async function inspectOpsPilotImage(
    imageReference,
    { execFileImpl = execFile } = {}
) {
    if (
        typeof imageReference !== 'string' ||
        !/^(opspilot-[a-z0-9][a-z0-9._/-]*):[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(imageReference)
    ) {
        throw new Error('Invalid OpsPilot image reference.');
    }

    const output = await executeDocker(
        ['image', 'inspect', imageReference],
        execFileImpl
    );

    const images = JSON.parse(output);

    if (!Array.isArray(images) || images.length !== 1) {
        throw new Error('Unexpected Docker image inspection response.');
    }

    const image = images[0];

    return {
        imageId: image.Id,
        repositoryTags: image.RepoTags || [],
        created: image.Created,
        architecture: image.Architecture,
        operatingSystem: image.Os,
        sizeBytes: image.Size,
        workingDirectory: image.Config?.WorkingDir || null,
        command: image.Config?.Cmd || null,
        entrypoint: image.Config?.Entrypoint || null,
        exposedPorts: image.Config?.ExposedPorts || {}
    };
}

module.exports = {
    listOpsPilotImages,
    inspectOpsPilotImage
};
