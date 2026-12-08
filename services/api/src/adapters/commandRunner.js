const { execFile } = require('node:child_process');
const { REPO_ROOT } = require('../config/env');
const { redactSecrets } = require('../utils/redact');

function runSafeCommand(
    command,
    args = [],
    {
        cwd = REPO_ROOT,
        timeoutMs = 120000,
        env = {},
        execFileImpl = execFile
    } = {}
) {
    return new Promise((resolve, reject) => {
        execFileImpl(
            command,
            args,
            {
                cwd,
                timeout: timeoutMs,
                maxBuffer: 10 * 1024 * 1024,
                encoding: 'utf8',
                shell: false,
                env: {
                    ...process.env,
                    ...env
                }
            },
            (error, stdout, stderr) => {
                const safeStdout = redactSecrets(stdout || '');
                const safeStderr = redactSecrets(stderr || '');

                if (error) {
                    const wrapped = new Error(redactSecrets(error.message));
                    wrapped.code = error.code;
                    wrapped.killed = error.killed;
                    wrapped.stdout = safeStdout;
                    wrapped.stderr = safeStderr;
                    reject(wrapped);
                    return;
                }

                resolve({
                    stdout: safeStdout,
                    stderr: safeStderr
                });
            }
        );
    });
}

module.exports = {
    runSafeCommand
};
