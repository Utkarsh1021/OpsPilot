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
        signal = undefined,
        execFileImpl = execFile
    } = {}
) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            const abortedErr = new Error('Command aborted due to job cancellation.');
            abortedErr.name = 'AbortError';
            reject(abortedErr);
            return;
        }

        execFileImpl(
            command,
            args,
            {
                cwd,
                timeout: timeoutMs,
                maxBuffer: 10 * 1024 * 1024,
                encoding: 'utf8',
                shell: false,
                ...(signal ? { signal } : {}),
                env: {
                    ...process.env,
                    ...env
                }
            },
            (error, stdout, stderr) => {
                const safeStdout = redactSecrets(stdout || '');
                const safeStderr = redactSecrets(stderr || '');

                if (error) {
                    const wrapped = new Error(
                        error.name === 'AbortError' || signal?.aborted
                            ? 'Command aborted due to job cancellation.'
                            : redactSecrets(error.message)
                    );
                    wrapped.name = error.name === 'AbortError' || signal?.aborted ? 'AbortError' : error.name;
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
