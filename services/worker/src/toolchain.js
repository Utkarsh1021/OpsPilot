const { runSafeCommand } = require('../../api/src/adapters/commandRunner');

const TOOL_SPECS = [
    { name: 'docker', cmd: 'docker', args: ['--version'] },
    { name: 'terraform', cmd: 'terraform', args: ['version', '-json'] },
    { name: 'ansible', cmd: 'ansible-playbook', args: ['--version'] },
    { name: 'puppet', cmd: 'puppet', args: ['--version'] },
    { name: 'kubectl', cmd: 'kubectl', args: ['version', '--client', '--output=json'] },
    { name: 'helm', cmd: 'helm', args: ['version', '--short'] }
];

async function checkSingleTool(spec, { execFileImpl } = {}) {
    try {
        const out = await runSafeCommand(spec.cmd, spec.args, { timeoutMs: 3000, execFileImpl });
        const raw = (out.stdout || '').trim();
        let version = raw.split(/\r?\n/)[0] || 'available';

        if (spec.name === 'terraform') {
            try {
                const parsed = JSON.parse(raw);
                if (parsed.terraform_version) version = parsed.terraform_version;
            } catch {
                // Keep first line fallback
            }
        } else if (spec.name === 'kubectl') {
            try {
                const parsed = JSON.parse(raw);
                if (parsed.clientVersion?.gitVersion) version = parsed.clientVersion.gitVersion;
            } catch {
                // Keep first line fallback
            }
        }

        return { installed: true, version };
    } catch (error) {
        return {
            installed: false,
            version: null,
            error: error.code === 'ENOENT' ? `${spec.cmd} not installed` : error.message
        };
    }
}

async function checkWorkerToolchain({ execFileImpl } = {}) {
    const entries = await Promise.all(
        TOOL_SPECS.map(async (spec) => [spec.name, await checkSingleTool(spec, { execFileImpl })])
    );
    return Object.fromEntries(entries);
}

module.exports = {
    TOOL_SPECS,
    checkWorkerToolchain
};
