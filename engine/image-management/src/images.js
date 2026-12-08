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
            '--no-trunc',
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
        repoDigests: image.RepoDigests || [],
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

function normalizeImageId(id) {
    if (typeof id !== 'string') return '';
    return id.trim().toLowerCase().replace(/^sha256:/, '');
}

function isSameImageId(a, b) {
    const na = normalizeImageId(a);
    const nb = normalizeImageId(b);
    if (!na || !nb) return false;
    return na === nb || (na.length >= 12 && nb.length >= 12 && (na.startsWith(nb) || nb.startsWith(na)));
}

async function resolveContainerImageIds(execFileImpl) {
    try {
        const containerIdsOut = await executeDocker(['ps', '-a', '-q'], execFileImpl);
        const containerIds = containerIdsOut
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean);
        if (containerIds.length === 0) {
            return [];
        }
        const inspectOut = await executeDocker(
            ['inspect', '--format', '{{.Image}}', ...containerIds],
            execFileImpl
        );
        return inspectOut
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean);
    } catch (error) {
        if (/Unexpected command/i.test(error.message || '')) {
            return [];
        }
        throw error;
    }
}

async function cleanupUnusedOpsPilotImages({
    keepReferences = [],
    dryRun = false,
    execFileImpl = execFile
} = {}) {
    const [images, psOutput, inspectedContainerImageIds] = await Promise.all([
        listOpsPilotImages({ execFileImpl }),
        executeDocker(['ps', '-a', '--format', '{{.Image}}'], execFileImpl),
        resolveContainerImageIds(execFileImpl)
    ]);

    const activeRefs = new Set(
        psOutput
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
    );
    const activeIds = [...inspectedContainerImageIds];
    for (const ref of activeRefs) {
        if (ref.startsWith('sha256:') || /^[a-f0-9]{12,64}$/i.test(ref)) {
            activeIds.push(ref);
        }
    }

    const keepSet = new Set(Array.isArray(keepReferences) ? keepReferences : []);
    const opsPilotImages = images.filter(
        img => img.repository && img.repository.startsWith('opspilot-') && img.tag && img.tag !== '<none>'
    );

    // Propagate protection across all tags that share an immutable image ID
    const inUseImageIds = new Set();
    const protectedImageIds = new Set();

    for (const img of opsPilotImages) {
        const ref = `${img.repository}:${img.tag}`;
        const matchesActiveId = img.imageId && activeIds.some(id => isSameImageId(id, img.imageId));
        if (activeRefs.has(ref) || matchesActiveId) {
            if (img.imageId) inUseImageIds.add(normalizeImageId(img.imageId));
        }
        if (keepSet.has(ref) || (img.imageId && keepSet.has(img.imageId))) {
            if (img.imageId) protectedImageIds.add(normalizeImageId(img.imageId));
        }
    }

    const candidates = [];
    const skipped = [];

    for (const img of opsPilotImages) {
        const ref = `${img.repository}:${img.tag}`;
        const normId = normalizeImageId(img.imageId);
        const isInUse = activeRefs.has(ref) || (normId && inUseImageIds.has(normId));
        const isProtected = keepSet.has(ref) || (normId && protectedImageIds.has(normId));

        if (isInUse) {
            skipped.push({ reference: ref, imageId: img.imageId || null, reason: 'in_use' });
            continue;
        }
        if (isProtected) {
            skipped.push({ reference: ref, imageId: img.imageId || null, reason: 'protected' });
            continue;
        }
        candidates.push(ref);
    }

    const removed = [];
    const failed = [];

    if (!dryRun) {
        for (const ref of candidates) {
            try {
                await executeDocker(['image', 'rm', ref], execFileImpl);
                removed.push(ref);
            } catch (error) {
                failed.push({ reference: ref, error: error.message });
            }
        }
    }

    return {
        dryRun: Boolean(dryRun),
        candidates,
        removed,
        skipped,
        failed
    };
}

module.exports = {
    listOpsPilotImages,
    inspectOpsPilotImage,
    cleanupUnusedOpsPilotImages
};
