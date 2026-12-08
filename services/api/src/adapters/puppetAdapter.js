const fs = require('node:fs');
const path = require('node:path');
const { runSafeCommand } = require('./commandRunner');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

const PUPPET_ROOT = path.join(REPO_ROOT, 'infrastructure/puppet');

function listPuppetManifests() {
    const manifestsDir = path.join(PUPPET_ROOT, 'manifests');
    const modulesDir = path.join(PUPPET_ROOT, 'modules');

    const manifests = fs.existsSync(manifestsDir)
        ? fs.readdirSync(manifestsDir).filter(f => f.endsWith('.pp')).map(f => `infrastructure/puppet/manifests/${f}`)
        : [];

    const modules = fs.existsSync(modulesDir)
        ? fs.readdirSync(modulesDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
        : [];

    return { manifests, modules };
}

async function runPuppetAction({
    manifestPath = 'infrastructure/puppet/manifests/site.pp',
    action = 'validate',
    execFileImpl
}) {
    const resolved = resolveInsideRepo(manifestPath, {
        mustExist: true,
        baseDir: REPO_ROOT,
        boundaryDir: PUPPET_ROOT
    });

    if (action === 'validate') {
        const res = await runSafeCommand('puppet', ['parser', 'validate', resolved], {
            cwd: PUPPET_ROOT,
            timeoutMs: 30000,
            execFileImpl
        });
        return {
            action,
            manifestPath,
            valid: true,
            stdout: res.stdout
        };
    }

    if (action === 'noop') {
        const res = await runSafeCommand(
            'puppet',
            ['apply', '--noop', `--modulepath=${path.join(PUPPET_ROOT, 'modules')}`, resolved],
            { cwd: PUPPET_ROOT, timeoutMs: 60000, execFileImpl }
        );
        return {
            action,
            manifestPath,
            stdout: res.stdout,
            stderr: res.stderr
        };
    }

    if (action === 'apply') {
        const res = await runSafeCommand(
            'puppet',
            ['apply', `--modulepath=${path.join(PUPPET_ROOT, 'modules')}`, resolved],
            { cwd: PUPPET_ROOT, timeoutMs: 120000, execFileImpl }
        );
        return {
            action,
            manifestPath,
            applied: true,
            stdout: res.stdout,
            stderr: res.stderr
        };
    }

    throw new Error(`Unsupported Puppet action: ${action}`);
}

module.exports = {
    listPuppetManifests,
    runPuppetAction
};
