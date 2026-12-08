const SECRET_PATTERNS = [
    /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    /(Basic\s+)[A-Za-z0-9+/=]+/gi,
    /((?:password|passwd|pwd|secret|token|api[_-]?key|jwt[_-]?secret|refresh[_-]?token|authorization)\s*[:=]\s*["']?)([^\s"',;]+)/gi,
    /(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi,
    /(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g
];

function redactSecrets(input) {
    if (input === null || input === undefined) {
        return input;
    }

    if (typeof input === 'string') {
        let output = input;
        output = output.replace(SECRET_PATTERNS[0], '$1[REDACTED]');
        output = output.replace(SECRET_PATTERNS[1], '$1[REDACTED]');
        output = output.replace(SECRET_PATTERNS[2], '$1[REDACTED]');
        output = output.replace(SECRET_PATTERNS[3], '$1[REDACTED]$3');
        output = output.replace(SECRET_PATTERNS[4], '[REDACTED_JWT]');
        return output;
    }

    if (Array.isArray(input)) {
        return input.map(item => redactSecrets(item));
    }

    if (typeof input === 'object') {
        const result = {};
        for (const [key, value] of Object.entries(input)) {
            if (/password|secret|token|apikey|api_key|privatekey|private_key/i.test(key)) {
                result[key] = '[REDACTED]';
            } else {
                result[key] = redactSecrets(value);
            }
        }
        return result;
    }

    return input;
}

module.exports = {
    redactSecrets
};
