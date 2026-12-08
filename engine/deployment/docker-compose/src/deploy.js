
const path = require('node:path');
const { execFile } = require('node:child_process');

const {
    validateProjectConfig
} = require('../../../project-config/src/validate');

const {
    createComposeCommand
} = require('./compose');

const {
    verifyHealth
} = require('../../health/src/health');

const REPO_ROOT = path.resolve(__dirname, '../../../../');

function executeCommand(
    command,
    args,
    execFileImpl = execFile,
    env = {}
) {
    return new Promise((resolve, reject) => {
        execFileImpl(
            command,
            args,
            {
                cwd: REPO_ROOT,
                encoding: 'utf8',
                maxBuffer: 10 * 1024 * 1024,
                shell: false,
                env: {
                    ...process.env,
                    ...env
                }
            },
            (error, stdout, stderr) => {
                if (error) {
                    error.stdout = stdout;
                    error.stderr = stderr;
                    reject(error);
                    return;
                }

                resolve({ stdout, stderr });
            }
        );
    });
}

function resolveComposeContext({
    configPath,
    imageReference,
    projectName: customProjectName,
    baseUrl: overrideBaseUrl
}) {
    if (
        typeof configPath !== 'string' ||
        !configPath.trim()
    ) {
        throw new Error('Project configuration path is required.');
    }

    const absoluteConfigPath = path.resolve(
        REPO_ROOT,
        configPath
    );

    const relativeConfigPath = path.relative(
        REPO_ROOT,
        absoluteConfigPath
    );

    if (
        relativeConfigPath.startsWith('..') ||
        path.isAbsolute(relativeConfigPath)
    ) {
        throw new Error(
            'Project configuration must be inside the OpsPilot repository.'
        );
    }

    const validation = validateProjectConfig(absoluteConfigPath);

    if (!validation.valid) {
        throw new Error(
            `Invalid project configuration: ${JSON.stringify(validation.errors)}`
        );
    }

    const config = validation.config;
    const deployment = config.spec.deployment;
    const healthConfig = config.spec.health;
    const expectedRepository = config.spec.build.image.repository;

    if (
        typeof imageReference !== 'string' ||
        !imageReference.startsWith(`${expectedRepository}:`)
    ) {
        throw new Error(
            `Image reference must belong to project repository: ${expectedRepository}`
        );
    }

    if (
        !deployment.targets.includes('compose') ||
        !deployment.compose
    ) {
        throw new Error(
            'Docker Compose is not configured as a deployment target.'
        );
    }

    const effectiveBaseUrl = (typeof overrideBaseUrl === 'string' && overrideBaseUrl.trim())
        ? overrideBaseUrl.trim()
        : healthConfig.baseUrl;

    if (!effectiveBaseUrl) {
        throw new Error(
            'Health baseUrl is required for Docker Compose deployment.'
        );
    }

    let parsedHealthUrl;
    try {
        parsedHealthUrl = new URL(effectiveBaseUrl);
    } catch {
        throw new Error(`Invalid health baseUrl: ${effectiveBaseUrl}`);
    }
    if (!['http:', 'https:'].includes(parsedHealthUrl.protocol) || parsedHealthUrl.username || parsedHealthUrl.password) {
        throw new Error(`Unsafe health baseUrl: ${effectiveBaseUrl}`);
    }

    const effectiveHealthConfig = {
        ...healthConfig,
        baseUrl: effectiveBaseUrl
    };

    const composeFile = path.resolve(
        REPO_ROOT,
        deployment.compose.file
    );
    const composeService = deployment.compose.service;

    if (!composeService) {
        throw new Error(
            'A Compose service must be configured for deployment.'
        );
    }

    const projectName = customProjectName || `opspilot-${validation.slug}`;

    return {
        validation,
        config,
        healthConfig: effectiveHealthConfig,
        expectedRepository,
        composeFile,
        composeService,
        projectName
    };
}

async function validateComposeConfig({
    configPath,
    imageReference,
    projectName: customProjectName,
    baseUrl,
    execFileImpl = execFile
}) {
    const context = resolveComposeContext({
        configPath,
        imageReference,
        projectName: customProjectName,
        baseUrl
    });

    const validationCommand = createComposeCommand({
        projectName: context.projectName,
        composeFile: context.composeFile,
        action: 'config',
        imageReference
    });

    await executeCommand(
        validationCommand.command,
        validationCommand.args,
        execFileImpl,
        validationCommand.env
    );

    return {
        valid: true,
        project: context.validation.project,
        slug: context.validation.slug,
        projectName: context.projectName,
        composeFile: context.composeFile,
        service: context.composeService,
        expectedRepository: context.expectedRepository,
        healthConfig: context.healthConfig
    };
}

async function deployCompose({
    configPath,
    imageReference,
    projectName: customProjectName,
    baseUrl,
    skipValidation = false,
    healthAttempts = 10,
    healthIntervalMs = 2000,
    healthTimeoutMs = 3000,
    execFileImpl = execFile,
    healthVerifier = verifyHealth
}) {
    const {
        validation,
        healthConfig,
        composeFile,
        composeService,
        projectName
    } = resolveComposeContext({
        configPath,
        imageReference,
        projectName: customProjectName,
        baseUrl
    });

    const metadata = {
        project: validation.project,
        slug: validation.slug,
        projectName,
        composeFile,
        service: composeService,
        imageReference
    };

    const startedAt = new Date();
    const startTime = Date.now();

    const createResult = (
        status,
        stage,
        error = null,
        health = null
    ) => ({
        ...metadata,
        status,
        stage,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        error,
        health
    });

    // Stage 1: Validate Compose configuration.
    if (!skipValidation) {
        const validationCommand = createComposeCommand({
            projectName,
            composeFile,
            action: 'config',
            imageReference
        });

        try {
            await executeCommand(
                validationCommand.command,
                validationCommand.args,
                execFileImpl,
                validationCommand.env
            );
        } catch (error) {
            return createResult(
                'failed',
                'validation',
                error.message
            );
        }
    }

    // Stage 2: Deploy without triggering an image build.
    const deploymentCommand = createComposeCommand({
        projectName,
        composeFile,
        service: composeService,
        action: 'up',
        imageReference
    });

    try {
        await executeCommand(
            deploymentCommand.command,
            deploymentCommand.args,
            execFileImpl,
            deploymentCommand.env
        );
    } catch (error) {
        return createResult(
            'failed',
            'deploy',
            error.message
        );
    }

    // Stage 3: Verify the actual application health.
    try {
        const health = await healthVerifier({
            baseUrl: healthConfig.baseUrl,
            endpoints: healthConfig.endpoints,
            attempts: healthAttempts,
            intervalMs: healthIntervalMs,
            timeoutMs: healthTimeoutMs
        });

        if (health.status !== 'healthy') {
            return createResult(
                'failed',
                'health',
                'Application health verification failed.',
                health
            );
        }

        return createResult(
            'success',
            'health',
            null,
            health
        );
    } catch (error) {
        return createResult(
            'failed',
            'health',
            error.message
        );
    }
}

module.exports = {
    deployCompose,
    validateComposeConfig,
    resolveComposeContext,
    executeCommand
};