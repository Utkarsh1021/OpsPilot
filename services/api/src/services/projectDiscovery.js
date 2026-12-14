const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { resolveInsideRepo } = require('../utils/paths');
const { REPO_ROOT } = require('../config/env');

const IGNORE_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', '.next', 'target', 'build']);
const COMPOSE_NAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const DOCKERFILE_NAMES = ['Dockerfile', 'Dockerfile.prod', 'Dockerfile.production', 'docker/Dockerfile'];
const K8S_DIR_NAMES = ['k8s', 'kubernetes', 'manifests', 'deploy/k8s'];
const PREFERRED_APP_DIRS = ['backend', 'api', 'server', 'app', 'frontend', 'web', 'client'];

function findNestedFiles(rootDir, maxDepth = 3) {
    const results = [];
    function walk(currentDir, relPrefix, depth) {
        if (depth > maxDepth) return;
        let entries;
        try {
            entries = fs.readdirSync(currentDir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (IGNORE_DIRS.has(entry.name)) continue;
            const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
            const full = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                results.push({ type: 'dir', rel, full });
                walk(full, rel, depth + 1);
            } else if (entry.isFile()) {
                results.push({ type: 'file', rel, full });
            }
        }
    }
    walk(rootDir, '', 0);
    return results;
}

function hasManifestInDir(dirAbs) {
    const names = ['package.json', 'requirements.txt', 'pyproject.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts'];
    return names.some((n) => fs.existsSync(path.join(dirAbs, n)));
}

function findDockerfileInDir(dirAbs) {
    for (const candidate of DOCKERFILE_NAMES) {
        const full = path.join(dirAbs, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return candidate;
        }
    }
    return null;
}

function detectProjectFromSource(sourcePath) {
    const absoluteSource = resolveInsideRepo(sourcePath, { mustExist: true });
    const stats = fs.statSync(absoluteSource);
    if (!stats.isDirectory()) {
        throw new Error(`Source path is not a directory: ${sourcePath}`);
    }

    const normalizedRootSource = sourcePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const tree = findNestedFiles(absoluteSource, 3);
    const filesInTree = tree.filter((item) => item.type === 'file');
    const dirsInTree = tree.filter((item) => item.type === 'dir');

    // Determine effective application directory (supports monorepos & nested apps)
    let effectiveRelSubdir = '';
    if (!hasManifestInDir(absoluteSource)) {
        const candidateDirs = dirsInTree
            .filter((d) => hasManifestInDir(d.full))
            .sort((a, b) => {
                const aScore = (findDockerfileInDir(a.full) ? 10 : 0) + (PREFERRED_APP_DIRS.includes(path.basename(a.rel)) ? 5 : 0);
                const bScore = (findDockerfileInDir(b.full) ? 10 : 0) + (PREFERRED_APP_DIRS.includes(path.basename(b.rel)) ? 5 : 0);
                return bScore - aScore || a.rel.split('/').length - b.rel.split('/').length;
            });
        if (candidateDirs.length > 0) {
            effectiveRelSubdir = candidateDirs[0].rel;
        }
    }

    const effectiveSourceAbs = effectiveRelSubdir ? path.join(absoluteSource, effectiveRelSubdir) : absoluteSource;
    const effectiveSourcePath = effectiveRelSubdir ? `${normalizedRootSource}/${effectiveRelSubdir}` : normalizedRootSource;

    const appFiles = fs.readdirSync(effectiveSourceAbs);
    const hasAppFile = (name) => appFiles.includes(name);
    const hasRootFile = (name) => fs.existsSync(path.join(absoluteSource, name));

    // Locate Compose file (prefer root, fallback to nested)
    let composeFile = null;
    for (const cname of COMPOSE_NAMES) {
        if (hasRootFile(cname)) {
            composeFile = path.posix.join(normalizedRootSource, cname);
            break;
        }
    }
    if (!composeFile) {
        const nestedCompose = filesInTree.find((f) => COMPOSE_NAMES.includes(path.basename(f.rel)));
        if (nestedCompose) {
            composeFile = path.posix.join(normalizedRootSource, nestedCompose.rel);
        }
    }

    // Locate Kubernetes manifests directory
    let kubernetesDir = null;
    for (const candidate of K8S_DIR_NAMES) {
        const full = path.join(absoluteSource, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
            kubernetesDir = path.posix.join(normalizedRootSource, candidate);
            break;
        }
    }
    if (!kubernetesDir) {
        const nestedK8s = dirsInTree.find((d) => ['k8s', 'kubernetes', 'manifests'].includes(path.basename(d.rel)));
        if (nestedK8s) {
            kubernetesDir = path.posix.join(normalizedRootSource, nestedK8s.rel);
        }
    }

    // Locate Ansible playbook & role
    let ansiblePlaybook = null;
    let ansibleRole = null;
    for (const pb of ['ansible/playbook.yml', 'ansible/deploy.yml', 'playbook.yml', 'deploy.yml']) {
        if (hasRootFile(pb)) {
            ansiblePlaybook = path.posix.join(normalizedRootSource, pb);
            break;
        }
    }
    for (const rolesRoot of ['ansible/roles', 'roles']) {
        const fullRoles = path.join(absoluteSource, rolesRoot);
        if (fs.existsSync(fullRoles) && fs.statSync(fullRoles).isDirectory()) {
            const subDirs = fs.readdirSync(fullRoles, { withFileTypes: true }).filter((d) => d.isDirectory());
            if (subDirs.length > 0) {
                ansibleRole = path.posix.join(normalizedRootSource, rolesRoot, subDirs[0].name);
                break;
            }
        }
    }

    // Locate Dockerfile inside effective source directory (or nested fallback)
    let dockerfileRel = findDockerfileInDir(effectiveSourceAbs);
    if (!dockerfileRel) {
        const nestedDf = filesInTree.find((f) => path.basename(f.rel).startsWith('Dockerfile'));
        if (nestedDf && (!effectiveRelSubdir || nestedDf.rel.startsWith(`${effectiveRelSubdir}/`))) {
            dockerfileRel = effectiveRelSubdir
                ? nestedDf.rel.slice(effectiveRelSubdir.length + 1)
                : nestedDf.rel;
        }
    }

    // Locate Jenkinsfile(s) in root or nested tree
    const jenkinsfiles = filesInTree
        .filter((f) => /^Jenkinsfile(?:\.[A-Za-z0-9_.-]+)?$/.test(path.basename(f.rel)))
        .map((f) => path.posix.join(normalizedRootSource, f.rel));
    const jenkinsfile = jenkinsfiles[0] || null;

    const detectedFiles = {
        dockerfile: dockerfileRel,
        composeFile,
        kubernetesDir,
        ansiblePlaybook,
        ansibleRole,
        jenkinsfile,
        jenkinsfiles,
        packageJson: hasAppFile('package.json'),
        packageLock: hasAppFile('package-lock.json') || hasRootFile('package-lock.json'),
        pnpmLock: hasAppFile('pnpm-lock.yaml') || hasRootFile('pnpm-lock.yaml'),
        yarnLock: hasAppFile('yarn.lock') || hasRootFile('yarn.lock'),
        tsconfig: hasAppFile('tsconfig.json'),
        requirementsTxt: hasAppFile('requirements.txt'),
        pyprojectToml: hasAppFile('pyproject.toml'),
        poetryLock: hasAppFile('poetry.lock'),
        uvLock: hasAppFile('uv.lock'),
        pomXml: hasAppFile('pom.xml'),
        buildGradle: hasAppFile('build.gradle') || hasAppFile('build.gradle.kts'),
        monorepo: Boolean(effectiveRelSubdir) || hasRootFile('pnpm-workspace.yaml') || hasRootFile('turbo.json')
    };

    let runtime = {
        language: 'unknown',
        version: 'unknown',
        packageManager: 'unknown'
    };

    let suggestedName = path.basename(absoluteSource);
    let suggestedSlug = suggestedName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
    let detectedPort = null;
    let isTypeScript = detectedFiles.tsconfig;

    if (detectedFiles.packageJson) {
        const pkgMgr = detectedFiles.pnpmLock ? 'pnpm' : detectedFiles.yarnLock ? 'yarn' : 'npm';
        runtime = {
            language: 'node',
            version: '22',
            packageManager: pkgMgr
        };
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(effectiveSourceAbs, 'package.json'), 'utf8'));
            if (pkg.engines?.node) {
                runtime.version = String(pkg.engines.node).replace(/[^0-9.]/g, '') || '22';
            }
            if (pkg.name) {
                suggestedSlug = String(pkg.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || suggestedSlug;
            }
            if (pkg.dependencies?.typescript || pkg.devDependencies?.typescript) {
                isTypeScript = true;
            }
            if (pkg.workspaces) {
                detectedFiles.monorepo = true;
            }
        } catch {
            // Keep defaults if package.json cannot be parsed
        }
    } else if (detectedFiles.requirementsTxt || detectedFiles.pyprojectToml) {
        runtime = {
            language: 'python',
            version: '3.12',
            packageManager: detectedFiles.uvLock ? 'uv' : detectedFiles.poetryLock ? 'poetry' : 'pip'
        };
    } else if (detectedFiles.pomXml || detectedFiles.buildGradle) {
        runtime = {
            language: 'java',
            version: '21',
            packageManager: detectedFiles.pomXml ? 'maven' : 'gradle'
        };
    }

    if (dockerfileRel) {
        const dockerfileText = fs.readFileSync(path.join(effectiveSourceAbs, dockerfileRel), 'utf8');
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
    if (detectedFiles.composeFile) targets.push('compose');
    if (detectedFiles.kubernetesDir) targets.push('kubernetes');
    if (detectedFiles.ansiblePlaybook && detectedFiles.ansibleRole) targets.push('ansible');

    const suggestedConfig = {
        apiVersion: 'opspilot.io/v1alpha1',
        kind: 'Application',
        metadata: {
            name: suggestedName,
            slug: suggestedSlug
        },
        spec: {
            source: {
                path: effectiveSourcePath
            },
            runtime,
            build: {
                dockerfile: dockerfileRel || 'Dockerfile',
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
            },
            ...(detectedFiles.jenkinsfile
                ? {
                    ci: {
                        provider: 'jenkins',
                        jenkinsfile: detectedFiles.jenkinsfile
                    }
                }
                : {})
        }
    };

    return {
        sourcePath: effectiveSourcePath,
        rootSourcePath: normalizedRootSource,
        runtime,
        isTypeScript,
        detectedFiles,
        detectedPort,
        composeService,
        suggestedConfig
    };
}

module.exports = {
    detectProjectFromSource
};
