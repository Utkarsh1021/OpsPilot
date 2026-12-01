const path = require('node:path');
const { spawn } = require('node:child_process');

const {
    validateProjectConfig
} = require('../../project-config/src/validate');

const {
    createDockerBuildCommand
} = require('./docker');

const REPO_ROOT = path.resolve(__dirname, '../../..');

function runDockerBuild({
    configPath,
    tag = 'latest',
    spawnImpl = spawn
}) {
    if (!configPath || typeof configPath !== 'string') {
        throw new Error('Project configuration path is required.');
    }

    const absoluteConfigPath = path.resolve(REPO_ROOT, configPath);
    const validation = validateProjectConfig(absoluteConfigPath);

    if (!validation.valid) {
        throw new Error(
            `Project configuration is invalid: ${JSON.stringify(validation.errors)}`
        );
    }

    const config = validation.config;
    const spec = config.spec;

    const sourceDirectory = path.resolve(REPO_ROOT, spec.source.path);

    const dockerfile = path.resolve(
        sourceDirectory,
        spec.build.dockerfile
    );

    const context = path.resolve(
        sourceDirectory,
        spec.build.context
    );

    const repository = spec.build.image.repository;
    const image = `${repository}:${tag}`;

    const buildCommand = createDockerBuildCommand({
        repository,
        tag,
        dockerfile,
        context
    });

    const startedAt = new Date();
    const startTime = Date.now();

    console.log(`Building project: ${validation.project}`);
    console.log(`Runtime: ${validation.runtime}`);
    console.log(`Image: ${image}`);

    return new Promise((resolve, reject) => {
        let child;

        const createResult = (status, exitCode) => {
            const completedAt = new Date();

            return {
                project: validation.project,
                slug: validation.slug,
                runtime: validation.runtime,
                image,
                status,
                startedAt: startedAt.toISOString(),
                completedAt: completedAt.toISOString(),
                durationMs: Date.now() - startTime,
                exitCode
            };
        };

        try {
            child = spawnImpl(
                buildCommand.command,
                buildCommand.args,
                {
                    cwd: REPO_ROOT,
                    stdio: 'inherit',
                    shell: false
                }
            );
        } catch (error) {
            error.buildResult = createResult('failed', null);
            reject(error);
            return;
        }

        child.once('error', (error) => {
            error.buildResult = createResult('failed', null);
            reject(error);
        });

        child.once('close', (code, signal) => {
            if (code === 0) {
                const result = createResult('success', 0);

                console.log('Docker image build completed successfully.');
                console.log(JSON.stringify(result, null, 2));

                resolve(result);
                return;
            }

            const exitCode = Number.isInteger(code) ? code : 1;
            const result = createResult('failed', exitCode);

            const error = new Error(
                `Docker build failed with exit code ${exitCode}` +
                (signal ? ` (signal: ${signal})` : '')
            );

            error.buildResult = result;
            reject(error);
        });
    });
}

if (require.main === module) {
    const configPath = process.argv[2];
    const tag = process.argv[3] || 'latest';

    if (!configPath) {
        console.error(
            'Usage: node src/build.js <project-config.yaml> [image-tag]'
        );
        process.exit(2);
    }

    runDockerBuild({ configPath, tag })
        .then(() => {
            process.exitCode = 0;
        })
        .catch((error) => {
            console.error(`Build error: ${error.message}`);

            if (error.buildResult) {
                console.error(
                    JSON.stringify(error.buildResult, null, 2)
                );
            }

            process.exitCode = 1;
        });
}

module.exports = {
    runDockerBuild
};
