const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

function detectProjectFromSource(sourcePath) {
    const absoluteSource = resolveInsideRepo(sourcePath, { mustExist: true });
    const stats = fs.statSync(absoluteSource);
    if (!stats.isDirectory()) {
        throw new Error(`Source path is not a directory: ${sourcePath}`);
    }

    const files = fs.readdirSync(absoluteSource);
    const hasFile = (name) => files.includes(name);

    let runtime = {
        language: 'unknown',
        version: 'unknown',
        packageManager: 'unknown'
    };

    const normalizedSource = sourcePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const composeFile = hasFile('docker-compose.yml')
        ? path.posix.join(normalizedSource, 'docker-compose.yml')
        : hasFile('compose.yaml')
            ? path.posix.join(normalizedSource, 'compose.yaml')
            : null;

    const k8sCandidates = ['k8s', 'kubernetes', 'manifests', 'deploy/k8s'];
    let kubernetesDir = null;
    for (const candidate of k8sCandidates) {
        const full = path.join(absoluteSource, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
            kubernetesDir = path.posix.join(normalizedSource, candidate);
            break;
        }
    }

    let ansiblePlaybook = null;
    let ansibleRole = null;
    const playbookCandidates = ['ansible/playbook.yml', 'ansible/deploy.yml', 'playbook.yml', 'deploy.yml'];
    for (const pb of playbookCandidates) {
        const fullPb = path.join(absoluteSource, pb);
        if (fs.existsSync(fullPb) && fs.statSync(fullPb).isFile()) {
            ansiblePlaybook = path.posix.join(normalizedSource, pb);
            break;
        }
    }
    const rolesRootCandidates = ['ansible/roles', 'roles'];
    for (const rolesRoot of rolesRootCandidates) {
        const fullRoles = path.join(absoluteSource, rolesRoot);
        if (fs.existsSync(fullRoles) && fs.statSync(fullRoles).isDirectory()) {
            const subDirs = fs.readdirSync(fullRoles, { withFileTypes: true }).filter((d) => d.isDirectory());
            if (subDirs.length > 0) {
                ansibleRole = path.posix.join(normalizedSource, rolesRoot, subDirs[0].name);
                break;
            }
        }
    }

    const detectedFiles = {
        dockerfile: hasFile('Dockerfile') ? 'Dockerfile' : null,
        composeFile,
        kubernetesDir,
        ansiblePlaybook,
        ansibleRole,
        packageJson: hasFile('package.json'),
        packageLock: hasFile('package-lock.json'),
        requirementsTxt: hasFile('requirements.txt'),
        pomXml: hasFile('pom.xml'),
        buildGradle: hasFile('build.gradle') || hasFile('build.gradle.kts')
    };

    let suggestedName = path.basename(absoluteSource);
    let suggestedSlug = suggestedName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
    let detectedPort = null;

    if (detectedFiles.packageJson) {
        runtime = {
            language: 'node',
            version: '22',
            packageManager: hasFile('yarn.lock') ? 'yarn' : hasFile('pnpm-lock.yaml') ? 'pnpm' : 'npm'
        };
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(absoluteSource, 'package.json'), 'utf8'));
            if (pkg.engines?.node) {
                runtime.version = String(pkg.engines.node).replace(/[^0-9.]/g, '') || '22';
            }
            if (pkg.name) {
                suggestedSlug = String(pkg.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || suggestedSlug;
            }
        } catch {
            // Keep defaults if package.json cannot be parsed
        }
    } else if (detectedFiles.requirementsTxt || hasFile('pyproject.toml')) {
        runtime = {
            language: 'python',
            version: '3.12',
            packageManager: hasFile('poetry.lock') ? 'poetry' : 'pip'
        };
    } else if (detectedFiles.pomXml || detectedFiles.buildGradle) {
        runtime = {
            language: 'java',
            version: '21',
            packageManager: detectedFiles.pomXml ? 'maven' : 'gradle'
        };
    }

    if (detectedFiles.dockerfile) {
        const dockerfileText = fs.readFileSync(path.join(absoluteSource, detectedFiles.dockerfile), 'utf8');
        const exposeMatch = /^EXPOSE\s+(\d+)/m.exec(dockerfileText);
        if (exposeMatch) {
            detectedPort = Number(exposeMatch[1]);
        }
    }

    let composeService = null;
    if (detectedFiles.composeFile) {
        try {
            const composeAbs = path.join(REPO_ROOT, detectedFiles.composeFile);
            const composeDoc = YAML.parse(fs.readFileSync(composeAbs, 'utf8'));
            if (composeDoc?.services && typeof composeDoc.services === 'object') {
                const serviceNames = Object.keys(composeDoc.services);
                composeService = serviceNames[0] || null;
            }
        } catch {
            // Ignore malformed compose during discovery
        }
    }

    const targets = [];
    if (detectedFiles.composeFile) {
        targets.push('compose');
    }
    if (detectedFiles.kubernetesDir) {
        targets.push('kubernetes');
    }
    if (detectedFiles.ansiblePlaybook && detectedFiles.ansibleRole) {
        targets.push('ansible');
    }

    const suggestedConfig = {
        apiVersion: 'opspilot.io/v1alpha1',
        kind: 'Application',
        metadata: {
            name: suggestedName,
            slug: suggestedSlug
        },
        spec: {
            source: {
                path: sourcePath.replace(/\\/g, '/')
            },
            runtime,
            build: {
                dockerfile: detectedFiles.dockerfile || 'Dockerfile',
                context: '.',
                image: {
                    repository: `opspilot-${suggestedSlug}`
                }
            },
            health: {
                baseUrl: detectedPort ? `http://127.0.0.1:${detectedPort}` : 'http://127.0.0.1:8000',
                endpoints: ['/health']
            },
            deployment: {
                targets: targets.length > 0 ? targets : ['compose'],
                ...(detectedFiles.composeFile
                    ? {
                        compose: {
                            file: detectedFiles.composeFile,
                            ...(composeService ? { service: composeService } : {})
                        }
                    }
                    : {}),
                ...(detectedFiles.kubernetesDir
                    ? {
                        kubernetes: {
                            manifests: detectedFiles.kubernetesDir
                        }
                    }
                    : {}),
                ...(detectedFiles.ansiblePlaybook && detectedFiles.ansibleRole
                    ? {
                        ansible: {
                            playbook: detectedFiles.ansiblePlaybook,
                            role: detectedFiles.ansibleRole
                        }
                    }
                    : {})
            }
        }
    };

    return {
        sourcePath: sourcePath.replace(/\\/g, '/'),
        runtime,
        detectedFiles,
        detectedPort,
        composeService,
        suggestedConfig
    };
}

module.exports = {
    detectProjectFromSource
};
