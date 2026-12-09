const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { REPO_ROOT } = require('../config/env');
const { resolveInsideRepo } = require('../utils/paths');

const IMPORT_BASE_REL = 'apps/imported';
const MAX_IMPORT_FILES = 2000;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // 20 MB decoded payload limit
const GITHUB_PATH_PATTERN = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,120}$/;

function execFileAsync(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        execFile(command, args, { encoding: 'utf8', shell: false, ...options }, (error, stdout, stderr) => {
            if (error) {
                const detail = (stderr || stdout || error.message || '').trim();
                reject(new Error(detail || `${command} failed`));
                return;
            }
            resolve({ stdout, stderr });
        });
    });
}

function sanitizeSlug(raw) {
    const cleaned = String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/\.git$/i, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return cleaned || 'imported-app';
}

function validateGithubUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw new Error('Invalid GitHub repository URL.');
    }

    if (parsed.protocol !== 'https:') {
        throw new Error('GitHub URL must use HTTPS (e.g. https://github.com/owner/repo).');
    }

    if (!['github.com', 'www.github.com'].includes(parsed.hostname.toLowerCase())) {
        throw new Error('Only github.com repository URLs are supported.');
    }

    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('GitHub URL must not include credentials, query parameters, or fragments.');
    }

    const match = GITHUB_PATH_PATTERN.exec(parsed.pathname);
    if (!match) {
        throw new Error('GitHub URL must point to a repository: https://github.com/<owner>/<repo>');
    }

    const owner = match[1];
    const repo = match[2];
    return {
        owner,
        repo,
        cloneUrl: `https://github.com/${owner}/${repo}.git`
    };
}

function validateBranchName(branch) {
    if (!branch) return null;
    const trimmed = String(branch).trim();
    if (!trimmed) return null;
    if (!BRANCH_PATTERN.test(trimmed) || trimmed.includes('..') || trimmed.startsWith('-')) {
        throw new Error('Invalid branch name.');
    }
    return trimmed;
}

function getImportedSourcePaths(slug) {
    const safeSlug = sanitizeSlug(slug);
    const relPath = `${IMPORT_BASE_REL}/${safeSlug}`;
    const importRoot = resolveInsideRepo(IMPORT_BASE_REL, {
        mustExist: false,
        baseDir: REPO_ROOT,
        boundaryDir: REPO_ROOT
    });
    const absPath = resolveInsideRepo(relPath, {
        mustExist: false,
        baseDir: REPO_ROOT,
        boundaryDir: importRoot
    });
    return { slug: safeSlug, relPath, absPath, importRoot };
}

function removeDirectorySafe(dirPath) {
    if (dirPath && fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
    }
}

function copyFilteredDirectory(srcDir, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules') {
            continue;
        }
        const srcEntry = path.join(srcDir, entry.name);
        const destEntry = path.join(destDir, entry.name);
        if (entry.isSymbolicLink()) {
            throw new Error(`Symbolic links are not permitted in imported projects: ${entry.name}`);
        }
        if (entry.isDirectory()) {
            copyFilteredDirectory(srcEntry, destEntry);
        } else if (entry.isFile()) {
            fs.copyFileSync(srcEntry, destEntry);
        }
    }
}

async function importFromGithub({ githubUrl, branch, subdirectory, targetAbsDir }, deps = {}) {
    const { cloneUrl } = validateGithubUrl(githubUrl);
    const safeBranch = validateBranchName(branch);
    const cloneFn = deps.execFileFn || execFileAsync;

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-gh-'));
    const cloneDir = path.join(tempRoot, 'repo');

    try {
        const args = ['clone', '--depth', '1', '--single-branch'];
        if (safeBranch) {
            args.push('--branch', safeBranch);
        }
        args.push(cloneUrl, cloneDir);

        await cloneFn('git', args, { timeout: 60000 });

        let sourceDir = cloneDir;
        if (subdirectory && String(subdirectory).trim()) {
            const subRel = String(subdirectory).trim().replace(/\\/g, '/').replace(/^\/+/, '');
            sourceDir = resolveInsideRepo(subRel, {
                mustExist: true,
                baseDir: cloneDir,
                boundaryDir: cloneDir
            });
            if (!fs.statSync(sourceDir).isDirectory()) {
                throw new Error(`Subdirectory is not a directory: ${subRel}`);
            }
        }

        copyFilteredDirectory(sourceDir, targetAbsDir);
    } finally {
        removeDirectorySafe(tempRoot);
    }
}

function normalizeRelativeFilePath(rawPath) {
    const normalized = String(rawPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/^\.\//, '');
    if (!normalized) {
        throw new Error('Imported file path cannot be empty.');
    }
    const segments = normalized.split('/');
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
        throw new Error(`Invalid relative file path: ${rawPath}`);
    }
    return segments.join('/');
}

function importFromFiles({ files, targetAbsDir }) {
    if (!Array.isArray(files) || files.length === 0) {
        throw new Error('Provide at least one application file to import.');
    }
    if (files.length > MAX_IMPORT_FILES) {
        throw new Error(`Too many files (${files.length}). Maximum allowed is ${MAX_IMPORT_FILES}.`);
    }

    fs.mkdirSync(targetAbsDir, { recursive: true });
    let totalBytes = 0;

    for (const item of files) {
        if (!item || typeof item.path !== 'string' || typeof item.contentBase64 !== 'string') {
            throw new Error('Each imported file must include path and contentBase64.');
        }

        const relPath = normalizeRelativeFilePath(item.path);
        const topSegs = relPath.split('/');
        if (topSegs.includes('.git') || topSegs.includes('node_modules')) {
            continue;
        }

        const buffer = Buffer.from(item.contentBase64, 'base64');
        totalBytes += buffer.length;
        if (totalBytes > MAX_TOTAL_BYTES) {
            throw new Error('Imported project exceeds the 20 MB total size limit.');
        }

        const destAbs = resolveInsideRepo(relPath, {
            mustExist: false,
            baseDir: targetAbsDir,
            boundaryDir: targetAbsDir
        });
        fs.mkdirSync(path.dirname(destAbs), { recursive: true });
        fs.writeFileSync(destAbs, buffer);
    }
}

module.exports = {
    IMPORT_BASE_REL,
    sanitizeSlug,
    validateGithubUrl,
    validateBranchName,
    getImportedSourcePaths,
    removeDirectorySafe,
    importFromGithub,
    importFromFiles
};
