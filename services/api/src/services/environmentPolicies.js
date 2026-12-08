const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { REPO_ROOT } = require('../config/env');

const ENV_DIR = path.join(REPO_ROOT, 'configs/environments');

const DEFAULT_POLICIES = {
    development: {
        environment: 'development',
        requiresApproval: false,
        defaultComposeSuffix: 'dev',
        healthCheck: { attempts: 10, intervalMs: 2000, timeoutMs: 3000 }
    },
    staging: {
        environment: 'staging',
        requiresApproval: false,
        defaultComposeSuffix: 'staging',
        healthCheck: { attempts: 12, intervalMs: 2000, timeoutMs: 4000 }
    },
    production: {
        environment: 'production',
        requiresApproval: true,
        defaultComposeSuffix: 'prod',
        healthCheck: { attempts: 15, intervalMs: 2000, timeoutMs: 5000 }
    }
};

function getEnvironmentPolicy(envName) {
    const fallback = DEFAULT_POLICIES[envName] || DEFAULT_POLICIES.development;
    const filePath = path.join(ENV_DIR, `${envName}.yaml`);

    if (!fs.existsSync(filePath)) {
        return fallback;
    }

    try {
        const parsed = YAML.parse(fs.readFileSync(filePath, 'utf8')) || {};
        return {
            ...fallback,
            ...parsed,
            healthCheck: {
                ...fallback.healthCheck,
                ...(parsed.healthCheck || {})
            }
        };
    } catch {
        return fallback;
    }
}

module.exports = {
    getEnvironmentPolicy
};
