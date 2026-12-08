const fs = require('node:fs');
const path = require('node:path');
const { runSafeCommand } = require('./commandRunner');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

const TERRAFORM_ROOT = path.join(REPO_ROOT, 'infrastructure/terraform');

function listTerraformWorkspaces() {
    if (!fs.existsSync(TERRAFORM_ROOT)) {
        return [];
    }
    return fs
        .readdirSync(TERRAFORM_ROOT, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => ({
            name: d.name,
            path: `infrastructure/terraform/${d.name}`,
            initialized: fs.existsSync(path.join(TERRAFORM_ROOT, d.name, '.terraform'))
        }));
}

function resolveWorkspaceDir(workspacePath = 'infrastructure/terraform/docker-lab') {
    return resolveInsideRepo(workspacePath, {
        mustExist: true,
        baseDir: REPO_ROOT,
        boundaryDir: TERRAFORM_ROOT
    });
}

async function runTerraformAction({
    workspacePath = 'infrastructure/terraform/docker-lab',
    action = 'plan',
    varFile = null,
    execFileImpl
}) {
    const cwd = resolveWorkspaceDir(workspacePath);
    const allowedActions = ['validate', 'plan', 'output', 'apply', 'destroy'];
    if (!allowedActions.includes(action)) {
        throw new Error(`Unsupported Terraform action: ${action}`);
    }

    const extraVars = [];
    if (varFile) {
        const resolvedVarFile = resolveInsideRepo(varFile, {
            mustExist: true,
            baseDir: cwd,
            boundaryDir: cwd
        });
        extraVars.push(`-var-file=${resolvedVarFile}`);
    }

    if (action === 'validate') {
        const res = await runSafeCommand('terraform', ['validate', '-no-color'], { cwd, execFileImpl });
        return { action, workspacePath, valid: true, stdout: res.stdout };
    }

    if (action === 'output') {
        const res = await runSafeCommand('terraform', ['output', '-json'], { cwd, execFileImpl });
        return {
            action,
            workspacePath,
            outputs: res.stdout.trim() ? JSON.parse(res.stdout) : {}
        };
    }

    if (action === 'plan') {
        try {
            const res = await runSafeCommand(
                'terraform',
                ['plan', '-no-color', '-input=false', '-detailed-exitcode', ...extraVars],
                { cwd, timeoutMs: 180000, execFileImpl }
            );
            return {
                action,
                workspacePath,
                driftDetected: false,
                hasChanges: false,
                stdout: res.stdout
            };
        } catch (error) {
            if (error.code === 2) {
                return {
                    action,
                    workspacePath,
                    driftDetected: true,
                    hasChanges: true,
                    stdout: error.stdout
                };
            }
            throw error;
        }
    }

    if (action === 'apply') {
        const res = await runSafeCommand(
            'terraform',
            ['apply', '-no-color', '-input=false', '-auto-approve', ...extraVars],
            { cwd, timeoutMs: 300000, execFileImpl }
        );
        return { action, workspacePath, applied: true, stdout: res.stdout };
    }

    const res = await runSafeCommand(
        'terraform',
        ['destroy', '-no-color', '-input=false', '-auto-approve', ...extraVars],
        { cwd, timeoutMs: 300000, execFileImpl }
    );
    return { action, workspacePath, destroyed: true, stdout: res.stdout };
}

module.exports = {
    listTerraformWorkspaces,
    runTerraformAction
};
