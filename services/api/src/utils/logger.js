const { redactSecrets } = require('./redact');

function formatLog(level, message, meta = {}) {
    const entry = {
        timestamp: new Date().toISOString(),
        level,
        message: redactSecrets(String(message)),
        ...redactSecrets(meta)
    };
    return JSON.stringify(entry);
}

const logger = {
    info(message, meta) {
        console.log(formatLog('info', message, meta));
    },
    warn(message, meta) {
        console.warn(formatLog('warn', message, meta));
    },
    error(message, meta) {
        console.error(formatLog('error', message, meta));
    },
    debug(message, meta) {
        if (process.env.LOG_LEVEL === 'debug') {
            console.debug(formatLog('debug', message, meta));
        }
    }
};

module.exports = {
    logger,
    formatLog
};
