const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT } = require('../config/env');

function isInsideDirectory(parent, target) {
    const relative = path.relative(parent, target);
    return (
        relative === '' ||
        (
            relative !== '..' &&
            !relative.startsWith(`..${path.sep}`) &&
            !path.isAbsolute(relative)
        )
    );
}

function resolveInsideRepo(relativePath, { mustExist = true, baseDir = REPO_ROOT, boundaryDir = REPO_ROOT } = {}) {
    if (typeof relativePath !== 'string' || !relativePath.trim()) {
        throw new Error('Path must be a non-empty string.');
    }

    const candidate = path.resolve(baseDir, relativePath);
    const boundary = path.resolve(boundaryDir);

    if (!isInsideDirectory(boundary, candidate)) {
        throw new Error(`Path escapes permitted repository boundary: ${relativePath}`);
    }

    if (mustExist) {
        if (!fs.existsSync(candidate)) {
            throw new Error(`Path does not exist: ${relativePath}`);
        }
        const realBoundary = fs.realpathSync(boundary);
        const realCandidate = fs.realpathSync(candidate);
        if (!isInsideDirectory(realBoundary, realCandidate)) {
            throw new Error(`Path resolves via symlink outside permitted boundary: ${relativePath}`);
        }
        return realCandidate;
    }

    return candidate;
}

module.exports = {
    isInsideDirectory,
    resolveInsideRepo
};
