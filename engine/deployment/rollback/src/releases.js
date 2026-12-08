const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_STORE_ROOT = path.resolve(
    __dirname,
    '../../../../.opspilot/releases'
);

const activeLocks = new Set();

function validateSlug(slug) {
    if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        throw new Error('Invalid project slug for release tracking.');
    }
}

function validateEnvironment(environment) {
    if (
        typeof environment !== 'string' ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(environment)
    ) {
        throw new Error('Invalid environment name for release tracking.');
    }
}

function getLockKey(slug, environment = 'development') {
    validateSlug(slug);
    validateEnvironment(environment);
    return `${slug}:${environment}`;
}

function acquireDeploymentLock({ slug, environment = 'development' }) {
    const key = getLockKey(slug, environment);

    if (activeLocks.has(key)) {
        throw new Error(
            `Concurrent deployment already in progress for ${slug} (${environment}).`
        );
    }

    activeLocks.add(key);
    return key;
}

function releaseDeploymentLock(lockKey) {
    activeLocks.delete(lockKey);
}

function getStoreFilePath({
    slug,
    environment = 'development',
    storeRoot = DEFAULT_STORE_ROOT,
    storePath
}) {
    validateSlug(slug);
    validateEnvironment(environment);

    if (storePath) {
        return path.resolve(storePath);
    }

    return path.join(path.resolve(storeRoot), slug, `${environment}.json`);
}

function readReleaseStore(filePath) {
    if (!fs.existsSync(filePath)) {
        return {
            deployments: [],
            rollbacks: []
        };
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
        return {
            deployments: [],
            rollbacks: []
        };
    }

    const parsed = JSON.parse(raw);
    return {
        deployments: Array.isArray(parsed.deployments) ? parsed.deployments : [],
        rollbacks: Array.isArray(parsed.rollbacks) ? parsed.rollbacks : []
    };
}

function writeReleaseStoreAtomic(filePath, data) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });

    const tmpFile = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, filePath);
}

function createReleaseId(prefix = 'rel') {
    const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
    const shortId = crypto.randomUUID().slice(0, 8);
    return `${prefix}_${timestamp}_${shortId}`;
}

function recordDeployment(entry, options = {}) {
    const environment = entry.environment || options.environment || 'development';
    const filePath = getStoreFilePath({
        slug: entry.slug,
        environment,
        storeRoot: options.storeRoot,
        storePath: options.storePath
    });

    const store = readReleaseStore(filePath);

    const record = {
        releaseId: entry.releaseId || createReleaseId('rel'),
        project: entry.project,
        slug: entry.slug,
        environment,
        tag: entry.tag,
        imageReference: entry.imageReference || null,
        imageId: entry.imageId || null,
        repoDigests: Array.isArray(entry.repoDigests) ? entry.repoDigests : [],
        previousImageReference: entry.previousImageReference || null,
        previousImageId: entry.previousImageId || null,
        status: entry.status,
        stage: entry.stage || 'complete',
        startedAt: entry.startedAt,
        completedAt: entry.completedAt,
        durationMs: entry.durationMs,
        health: entry.health || null,
        rollback: entry.rollback || null,
        error: entry.error || null
    };

    store.deployments.unshift(record);

    if (record.rollback) {
        store.rollbacks.unshift({
            rollbackId: createReleaseId('rbk'),
            releaseId: record.releaseId,
            project: record.project,
            slug: record.slug,
            environment,
            failedImageReference: record.imageReference,
            targetImageReference: record.rollback.targetImage || null,
            targetImageId: record.rollback.targetImageId || null,
            outcome: record.rollback.outcome,
            startedAt: record.rollback.startedAt,
            completedAt: record.rollback.completedAt,
            durationMs: record.rollback.durationMs,
            health: record.rollback.health || null,
            error: record.rollback.error || null
        });
    }

    writeReleaseStoreAtomic(filePath, store);
    return record;
}

function getDeploymentHistory({
    slug,
    environment = 'development',
    limit = 50,
    offset = 0,
    storeRoot,
    storePath
}) {
    const filePath = getStoreFilePath({
        slug,
        environment,
        storeRoot,
        storePath
    });

    const store = readReleaseStore(filePath);
    const items = store.deployments.slice(offset, offset + limit);

    return {
        total: store.deployments.length,
        limit,
        offset,
        items
    };
}

function getRollbackHistory({
    slug,
    environment = 'development',
    limit = 50,
    offset = 0,
    storeRoot,
    storePath
}) {
    const filePath = getStoreFilePath({
        slug,
        environment,
        storeRoot,
        storePath
    });

    const store = readReleaseStore(filePath);
    const items = store.rollbacks.slice(offset, offset + limit);

    return {
        total: store.rollbacks.length,
        limit,
        offset,
        items
    };
}

function getLatestRelease({
    slug,
    environment = 'development',
    storeRoot,
    storePath
}) {
    const filePath = getStoreFilePath({
        slug,
        environment,
        storeRoot,
        storePath
    });

    const store = readReleaseStore(filePath);
    return store.deployments.find(item => item.status === 'success') || null;
}

module.exports = {
    acquireDeploymentLock,
    releaseDeploymentLock,
    createReleaseId,
    recordDeployment,
    getDeploymentHistory,
    getRollbackHistory,
    getLatestRelease,
    getStoreFilePath
};
