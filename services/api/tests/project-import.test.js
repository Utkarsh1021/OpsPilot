const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-access-secret';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';

const pool = require('../src/config/db');
const { createApp } = require('../src/app');
const {
    validateGithubUrl,
    validateBranchName,
    sanitizeSlug,
    importFromFiles,
    removeDirectorySafe
} = require('../src/services/projectImport');
const { detectProjectFromSource } = require('../src/services/projectDiscovery');

function makeAuthHeader(role = 'developer', userId = '00000000-0000-0000-0000-000000000777') {
    const token = jwt.sign(
        { sub: userId, email: `${role}@opspilot.test`, role, name: `Test ${role}`, type: 'access' },
        process.env.JWT_SECRET,
        { expiresIn: '1h' }
    );
    return `Bearer ${token}`;
}

test('validateGithubUrl accepts HTTPS GitHub URLs and rejects unsafe schemes/hosts', () => {
    const ok = validateGithubUrl('https://github.com/octocat/hello-world');
    assert.equal(ok.owner, 'octocat');
    assert.equal(ok.repo, 'hello-world');
    assert.equal(ok.cloneUrl, 'https://github.com/octocat/hello-world.git');

    const withGit = validateGithubUrl('https://github.com/octocat/hello-world.git');
    assert.equal(withGit.repo, 'hello-world');

    assert.throws(() => validateGithubUrl('http://github.com/octocat/hello-world'), /HTTPS/);
    assert.throws(() => validateGithubUrl('https://gitlab.com/octocat/hello-world'), /github\.com/);
    assert.throws(() => validateGithubUrl('file:///etc/passwd'), /HTTPS/);
    assert.throws(() => validateGithubUrl('https://user:pass@github.com/octocat/hello-world'), /credentials/);
});

test('validateBranchName rejects path traversal and leading dashes', () => {
    assert.equal(validateBranchName('main'), 'main');
    assert.equal(validateBranchName('feature/import-ui'), 'feature/import-ui');
    assert.throws(() => validateBranchName('--upload-pack=evil'), /Invalid branch/);
    assert.throws(() => validateBranchName('../main'), /Invalid branch/);
});

test('sanitizeSlug normalizes repo and app names cleanly', () => {
    assert.equal(sanitizeSlug('My_Cool_App.git'), 'my-cool-app');
    assert.equal(sanitizeSlug('  '), 'imported-app');
});

test('importFromFiles writes valid files and rejects path traversal', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opspilot-import-test-'));
    try {
        importFromFiles({
            targetAbsDir: tempDir,
            files: [
                {
                    path: 'package.json',
                    contentBase64: Buffer.from(JSON.stringify({ name: 'demo-node', version: '1.0.0' })).toString('base64')
                },
                {
                    path: 'src/index.js',
                    contentBase64: Buffer.from('console.log("ok");\n').toString('base64')
                }
            ]
        });

        assert.equal(fs.existsSync(path.join(tempDir, 'package.json')), true);
        assert.equal(fs.existsSync(path.join(tempDir, 'src/index.js')), true);

        assert.throws(
            () =>
                importFromFiles({
                    targetAbsDir: tempDir,
                    files: [{ path: '../../escape.txt', contentBase64: Buffer.from('bad').toString('base64') }]
                }),
            /Invalid relative file path/
        );
    } finally {
        removeDirectorySafe(tempDir);
    }
});

test('detectProjectFromSource detects Kubernetes manifests directory when Compose is absent', () => {
    const tempRoot = path.resolve(__dirname, '../../../apps/imported/__test-k8s-detect');
    removeDirectorySafe(tempRoot);
    try {
        fs.mkdirSync(path.join(tempRoot, 'k8s'), { recursive: true });
        fs.writeFileSync(path.join(tempRoot, 'requirements.txt'), 'fastapi==0.115.0\n');
        fs.writeFileSync(path.join(tempRoot, 'Dockerfile'), 'FROM python:3.12-slim\nEXPOSE 8080\n');
        fs.writeFileSync(path.join(tempRoot, 'k8s/deployment.yaml'), 'apiVersion: apps/v1\nkind: Deployment\n');

        const discovery = detectProjectFromSource('apps/imported/__test-k8s-detect');
        assert.equal(discovery.runtime.language, 'python');
        assert.equal(discovery.runtime.packageManager, 'pip');
        assert.equal(discovery.detectedFiles.kubernetesDir, 'apps/imported/__test-k8s-detect/k8s');
        assert.deepEqual(discovery.suggestedConfig.spec.deployment.targets, ['kubernetes']);
    } finally {
        removeDirectorySafe(tempRoot);
    }
});

test('detectProjectFromSource supports pnpm TypeScript monorepo nested apps and Java Maven/Gradle', () => {
    const monoRoot = path.resolve(__dirname, '../../../apps/imported/__test-mono-pnpm');
    const javaRoot = path.resolve(__dirname, '../../../apps/imported/__test-java-maven');
    removeDirectorySafe(monoRoot);
    removeDirectorySafe(javaRoot);
    try {
        fs.mkdirSync(path.join(monoRoot, 'backend'), { recursive: true });
        fs.writeFileSync(path.join(monoRoot, 'docker-compose.yml'), 'services:\n  api:\n    build: ./backend\n');
        fs.writeFileSync(path.join(monoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - backend\n');
        fs.writeFileSync(path.join(monoRoot, 'backend/package.json'), JSON.stringify({ name: 'gridwatch-api', devDependencies: { typescript: '^5.0.0' } }));
        fs.writeFileSync(path.join(monoRoot, 'backend/pnpm-lock.yaml'), 'lockfileVersion: "9.0"\n');
        fs.writeFileSync(path.join(monoRoot, 'backend/tsconfig.json'), '{}');
        fs.writeFileSync(path.join(monoRoot, 'backend/Dockerfile'), 'FROM node:22-alpine\nEXPOSE 4000\n');

        const mono = detectProjectFromSource('apps/imported/__test-mono-pnpm');
        assert.equal(mono.sourcePath, 'apps/imported/__test-mono-pnpm/backend');
        assert.equal(mono.runtime.language, 'node');
        assert.equal(mono.runtime.packageManager, 'pnpm');
        assert.equal(mono.isTypeScript, true);
        assert.equal(mono.detectedFiles.monorepo, true);
        assert.equal(mono.detectedFiles.composeFile, 'apps/imported/__test-mono-pnpm/docker-compose.yml');

        fs.mkdirSync(javaRoot, { recursive: true });
        fs.writeFileSync(path.join(javaRoot, 'pom.xml'), '<project></project>');
        fs.writeFileSync(path.join(javaRoot, 'Dockerfile'), 'FROM eclipse-temurin:21-jre\nEXPOSE 8080\n');
        fs.writeFileSync(path.join(javaRoot, 'docker-compose.yml'), 'services:\n  app:\n    build: .\n');

        const java = detectProjectFromSource('apps/imported/__test-java-maven');
        assert.equal(java.runtime.language, 'java');
        assert.equal(java.runtime.packageManager, 'maven');
        assert.equal(java.detectedPort, 8080);
    } finally {
        removeDirectorySafe(monoRoot);
        removeDirectorySafe(javaRoot);
    }
});

test('POST /api/projects/import imports valid Node.js files and rejects incomplete apps', async () => {
    const originalQuery = pool.query.bind(pool);
    const originalConnect = pool.connect.bind(pool);

    const slug = 'test-imported-node';
    const importedDir = path.resolve(__dirname, `../../../apps/imported/${slug}`);
    const configFile = path.resolve(__dirname, `../../../configs/projects/${slug}.yaml`);
    removeDirectorySafe(importedDir);
    if (fs.existsSync(configFile)) fs.rmSync(configFile, { force: true });

    pool.query = async (sql, params) => {
        if (sql.includes('FROM users WHERE id')) {
            return {
                rows: [
                    {
                        id: params[0],
                        name: 'Test Developer',
                        email: 'developer@opspilot.test',
                        role: 'developer',
                        is_active: true
                    }
                ]
            };
        }
        if (sql.includes('SELECT id FROM projects WHERE slug')) {
            return { rows: [] };
        }
        return { rows: [] };
    };
    pool.connect = async () => ({
        query: async (sql, params) => {
            if (sql.includes('INSERT INTO projects')) {
                return {
                    rows: [
                        {
                            id: params[0],
                            name: params[1],
                            slug: params[2],
                            config_path: params[4],
                            source_path: params[5],
                            runtime_language: params[6],
                            runtime_version: params[7],
                            package_manager: params[8],
                            repository: params[9]
                        }
                    ]
                };
            }
            return { rows: [] };
        },
        release: () => {}
    });

    try {
        const app = createApp();

        // 1. Missing package-lock.json should fail validation cleanly
        const badRes = await request(app)
            .post('/api/projects/import')
            .set('Authorization', makeAuthHeader('developer'))
            .send({
                mode: 'files',
                slug: 'test-bad-node',
                files: [
                    { path: 'package.json', contentBase64: Buffer.from('{"name":"bad"}').toString('base64') },
                    { path: 'Dockerfile', contentBase64: Buffer.from('FROM node:22-alpine').toString('base64') },
                    { path: 'docker-compose.yml', contentBase64: Buffer.from('services:\n  web:\n    build: .').toString('base64') }
                ]
            });

        assert.equal(badRes.status, 400);
        assert.equal(badRes.body.error.code, 'INVALID_PROJECT_CONFIG');
        assert.equal(fs.existsSync(path.resolve(__dirname, '../../../apps/imported/test-bad-node')), false);

        // 2. Complete Node.js + Dockerfile + docker-compose.yml should succeed
        const okRes = await request(app)
            .post('/api/projects/import')
            .set('Authorization', makeAuthHeader('developer'))
            .send({
                mode: 'files',
                name: 'Test Imported Node',
                slug,
                files: [
                    { path: 'package.json', contentBase64: Buffer.from('{"name":"test-imported-node"}').toString('base64') },
                    { path: 'package-lock.json', contentBase64: Buffer.from('{"lockfileVersion":3}').toString('base64') },
                    { path: 'Dockerfile', contentBase64: Buffer.from('FROM node:22-alpine\nEXPOSE 3000').toString('base64') },
                    { path: 'docker-compose.yml', contentBase64: Buffer.from('services:\n  app:\n    build: .').toString('base64') }
                ]
            });

        assert.equal(okRes.status, 201);
        assert.equal(okRes.body.success, true);
        assert.equal(okRes.body.project.slug, slug);
        assert.equal(okRes.body.project.runtime_language, 'node');
        assert.equal(okRes.body.project.package_manager, 'npm');
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        removeDirectorySafe(importedDir);
        if (fs.existsSync(configFile)) fs.rmSync(configFile, { force: true });
        removeDirectorySafe(path.resolve(__dirname, '../../../apps/imported/test-bad-node'));
        const badCfg = path.resolve(__dirname, '../../../configs/projects/test-bad-node.yaml');
        if (fs.existsSync(badCfg)) fs.rmSync(badCfg, { force: true });
    }
});
