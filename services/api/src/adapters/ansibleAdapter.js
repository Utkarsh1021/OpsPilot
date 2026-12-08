const fs = require('node:fs');
const path = require('node:path');
const { runSafeCommand } = require('./commandRunner');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

const ANSIBLE_ROOT = path.join(REPO_ROOT, 'infrastructure/ansible');

function listAnsibleAssets() {
    const playbooksDir = path.join(ANSIBLE_ROOT, 'playbooks');
    const rolesDir = path.join(ANSIBLE_ROOT, 'roles');
    const inventoryDir = path.join(ANSIBLE_ROOT, 'inventory');

    const playbooks = fs.existsSync(playbooksDir)
        ? fs.readdirSync(playbooksDir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))
        : [];
    const roles = fs.existsSync(rolesDir)
        ? fs.readdirSync(rolesDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
        : [];
    const inventories = fs.existsSync(inventoryDir)
        ? fs.readdirSync(inventoryDir).filter(f => !f.startsWith('.'))
        : [];

    return {
        playbooks: playbooks.map(p => `infrastructure/ansible/playbooks/${p}`),
        roles,
        inventories: inventories.map(i => `infrastructure/ansible/inventory/${i}`)
    };
}

async function runAnsiblePlaybook({
    playbookPath,
    checkOnly = true,
    execFileImpl
}) {
    const resolved = resolveInsideRepo(playbookPath, {
        mustExist: true,
        baseDir: REPO_ROOT,
        boundaryDir: ANSIBLE_ROOT
    });

    const args = [resolved];
    if (checkOnly) {
        args.push('--syntax-check');
    }

    const result = await runSafeCommand('ansible-playbook', args, {
        cwd: ANSIBLE_ROOT,
        timeoutMs: 180000,
        execFileImpl
    });

    return {
        playbook: playbookPath,
        mode: checkOnly ? 'syntax-check' : 'execute',
        stdout: result.stdout,
        stderr: result.stderr
    };
}

module.exports = {
    listAnsibleAssets,
    runAnsiblePlaybook
};
