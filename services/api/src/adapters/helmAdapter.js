const path = require('node:path');
const { runSafeCommand } = require('./commandRunner');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

const HELM_ROOT = path.join(REPO_ROOT, 'infrastructure/helm');
const RELEASE_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,51}[a-z0-9])?$/;
const NAMESPACE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

async function getHelmStatus({ execFileImpl } = {}) {
    try {
        const versionRes = await runSafeCommand('helm', ['version', '--short'], {
            timeoutMs: 5000,
            execFileImpl
        });
        const listRes = await runSafeCommand('helm', ['list', '--all-namespaces', '-o', 'json'], {
            timeoutMs: 10000,
            execFileImpl
        });
        const releases = listRes.stdout.trim() ? JSON.parse(listRes.stdout) : [];
        return {
            installed: true,
            available: true,
            version: versionRes.stdout.trim(),
            releases
        };
    } catch (error) {
        const notInstalled = error.code === 'ENOENT' || /not found/i.test(error.message);
        return {
            installed: !notInstalled,
            available: false,
            error: notInstalled ? 'Helm binary is not installed on this host.' : error.message,
            releases: []
        };
    }
}

async function rollbackHelmRelease({ releaseName, namespace, revision = null, execFileImpl }) {
    if (!RELEASE_NAME_PATTERN.test(releaseName) || !NAMESPACE_PATTERN.test(namespace)) {
        throw new Error('Invalid Helm release name or namespace.');
    }

    const args = ['rollback', releaseName];
    if (revision !== null && revision !== undefined) {
        if (!/^[1-9]\d*$/.test(String(revision))) {
            throw new Error('Invalid Helm revision.');
        }
        args.push(String(revision));
    }
    args.push('-n', namespace);

    const res = await runSafeCommand('helm', args, { timeoutMs: 120000, execFileImpl });
    return {
        releaseName,
        namespace,
        output: res.stdout.trim()
    };
}

async function installOrUpgradeHelmRelease({
    releaseName,
    chartPath = 'infrastructure/helm/opspilot',
    namespace = 'default',
    createNamespace = false,
    execFileImpl
}) {
    if (!RELEASE_NAME_PATTERN.test(releaseName) || !NAMESPACE_PATTERN.test(namespace)) {
        throw new Error('Invalid Helm release name or namespace.');
    }

    const resolvedChart = resolveInsideRepo(chartPath, {
        mustExist: true,
        baseDir: REPO_ROOT,
        boundaryDir: HELM_ROOT
    });

    const args = ['upgrade', '--install', releaseName, resolvedChart, '-n', namespace];
    if (createNamespace) {
        args.push('--create-namespace');
    }

    const res = await runSafeCommand('helm', args, { timeoutMs: 180000, execFileImpl });
    return {
        releaseName,
        namespace,
        chartPath,
        output: res.stdout.trim()
    };
}

module.exports = {
    getHelmStatus,
    rollbackHelmRelease,
    installOrUpgradeHelmRelease
};
