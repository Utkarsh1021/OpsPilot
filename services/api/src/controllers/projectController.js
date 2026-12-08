const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { z } = require('zod');

const pool = require('../config/db');
const { REPO_ROOT } = require('../config/env');
const { resolveInsideRepo } = require('../utils/paths');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canAccessProject, canMutateProject } = require('../utils/authorization');
const { detectProjectFromSource } = require('../services/projectDiscovery');
const { getEnvironmentPolicy } = require('../services/environmentPolicies');
const { validateProjectConfig } = require('../../../../engine/project-config/src/validate');

const discoverSchema = z.object({
    sourcePath: z.string().trim().min(1).max(300)
});

const createProjectSchema = z.object({
    configPath: z.string().trim().min(1).max(300).optional(),
    sourcePath: z.string().trim().min(1).max(300).optional(),
    name: z.string().trim().min(1).max(150).optional(),
    slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
    description: z.string().max(1000).optional(),
    baseUrl: z.string().url().optional(),
    composeService: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/).optional(),
    healthEndpoints: z.array(z.string().startsWith('/')).min(1).optional()
});

const updateProjectSchema = z.object({
    name: z.string().trim().min(1).max(150).optional(),
    description: z.string().max(1000).optional()
});

const updateEnvironmentSchema = z.object({
    baseUrl: z.string().url().nullable().optional(),
    composeProjectName: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
    requiresApproval: z.boolean().optional(),
    configOverrides: z.record(z.string(), z.unknown()).optional(),
    secretRefs: z.array(z.string().trim().min(1).max(120)).optional()
});

async function discoverProject(req, res, next) {
    try {
        const { sourcePath } = req.validatedBody;
        const discovery = detectProjectFromSource(sourcePath);

        return res.status(200).json({
            success: true,
            discovery
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: {
                code: 'DISCOVERY_FAILED',
                message: error.message
            }
        });
    }
}

async function registerProject(req, res, next) {
    try {
        const input = req.validatedBody;
        let resolvedConfigPath = input.configPath || null;

        if (!resolvedConfigPath && !input.sourcePath) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Provide either configPath or sourcePath.'
                }
            });
        }

        if (!resolvedConfigPath && input.sourcePath) {
            const discovered = detectProjectFromSource(input.sourcePath);
            const configObj = discovered.suggestedConfig;
            if (input.name) configObj.metadata.name = input.name;
            if (input.slug) configObj.metadata.slug = input.slug;
            if (input.baseUrl) configObj.spec.health.baseUrl = input.baseUrl;
            if (input.healthEndpoints) configObj.spec.health.endpoints = input.healthEndpoints;
            if (input.composeService && configObj.spec.deployment.compose) {
                configObj.spec.deployment.compose.service = input.composeService;
            }

            const targetRelPath = `configs/projects/${configObj.metadata.slug}.yaml`;
            const targetAbsPath = resolveInsideRepo(targetRelPath, {
                mustExist: false,
                baseDir: REPO_ROOT,
                boundaryDir: path.join(REPO_ROOT, 'configs/projects')
            });

            if (!fs.existsSync(targetAbsPath)) {
                fs.mkdirSync(path.dirname(targetAbsPath), { recursive: true });
                fs.writeFileSync(targetAbsPath, YAML.stringify(configObj), 'utf8');
            }
            resolvedConfigPath = targetRelPath;
        }

        const safeConfigAbs = resolveInsideRepo(resolvedConfigPath, { mustExist: true });
        const relativeConfigPath = path.relative(REPO_ROOT, safeConfigAbs).replace(/\\/g, '/');
        const validation = validateProjectConfig(relativeConfigPath);

        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_PROJECT_CONFIG',
                    message: 'Project configuration validation failed.',
                    details: validation.errors
                }
            });
        }

        const cfg = validation.config;
        const slug = cfg.metadata.slug;
        const name = input.name || cfg.metadata.name;
        const projectId = crypto.randomUUID();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const insertProject = await client.query(
                `INSERT INTO projects (
                    id, name, slug, description, config_path, source_path,
                    runtime_language, runtime_version, package_manager, repository,
                    config_json, created_by
                )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
                 RETURNING *`,
                [
                    projectId,
                    name,
                    slug,
                    input.description || null,
                    relativeConfigPath,
                    cfg.spec.source.path,
                    cfg.spec.runtime.language,
                    cfg.spec.runtime.version,
                    cfg.spec.runtime.packageManager,
                    cfg.spec.build.image.repository,
                    JSON.stringify(cfg),
                    req.user.id
                ]
            );

            const defaultEnvs = ['development', 'staging', 'production'].map((envName) => {
                const policy = getEnvironmentPolicy(envName);
                const suffix = policy.defaultComposeSuffix || envName;
                return {
                    name: envName,
                    baseUrl: cfg.spec.health.baseUrl || null,
                    composeProjectName: `opspilot-${slug}-${suffix}`,
                    requiresApproval: Boolean(policy.requiresApproval)
                };
            });

            for (const envItem of defaultEnvs) {
                await client.query(
                    `INSERT INTO environments (id, project_id, name, base_url, compose_project_name, requires_approval)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [
                        crypto.randomUUID(),
                        projectId,
                        envItem.name,
                        envItem.baseUrl,
                        envItem.composeProjectName,
                        envItem.requiresApproval
                    ]
                );
            }

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: 'project.registered',
                resourceType: 'project',
                resourceId: projectId,
                ipAddress: req.ip,
                metadata: { slug, configPath: relativeConfigPath }
            });

            return res.status(201).json({
                success: true,
                project: insertProject.rows[0]
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            throw dbErr;
        } finally {
            client.release();
        }
    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'PROJECT_EXISTS',
                    message: 'A project with this slug is already registered.'
                }
            });
        }
        return next(error);
    }
}

async function listProjects(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
        const runtime = typeof req.query.runtime === 'string' ? req.query.runtime.trim() : '';

        const conditions = [];
        const params = [];

        if (search) {
            params.push(`%${search}%`);
            conditions.push(`(p.name ILIKE $${params.length} OR p.slug ILIKE $${params.length})`);
        }
        if (runtime) {
            params.push(runtime);
            conditions.push(`p.runtime_language = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`p.created_by = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const countRes = await pool.query(
            `SELECT COUNT(*)::int AS total FROM projects p ${whereClause}`,
            params
        );

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT p.*,
                (SELECT COUNT(*)::int FROM builds b WHERE b.project_id = p.id) AS build_count,
                (SELECT COUNT(*)::int FROM deployments d WHERE d.project_id = p.id) AS deployment_count
             FROM projects p
             ${whereClause}
             ORDER BY p.created_at DESC
             LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
            listParams
        );

        return res.status(200).json({
            success: true,
            pagination: {
                page,
                limit,
                total: countRes.rows[0].total
            },
            projects: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function getProject(req, res, next) {
    try {
        const { id } = req.params;
        const projRes = await pool.query('SELECT * FROM projects WHERE id = $1', [id]);

        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }

        if (!canAccessProject(req.user, projRes.rows[0])) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to access this project.' }
            });
        }

        const [envsRes, buildsRes, deploymentsRes] = await Promise.all([
            pool.query('SELECT * FROM environments WHERE project_id = $1 ORDER BY name ASC', [id]),
            pool.query('SELECT * FROM builds WHERE project_id = $1 ORDER BY created_at DESC LIMIT 10', [id]),
            pool.query(
                `SELECT d.*, e.name AS environment_name
                 FROM deployments d
                 JOIN environments e ON e.id = d.environment_id
                 WHERE d.project_id = $1
                 ORDER BY d.created_at DESC
                 LIMIT 10`,
                [id]
            )
        ]);

        return res.status(200).json({
            success: true,
            project: projRes.rows[0],
            environments: envsRes.rows,
            recentBuilds: buildsRes.rows,
            recentDeployments: deploymentsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function updateProject(req, res, next) {
    try {
        const { id } = req.params;
        const { name, description } = req.validatedBody;

        const existingRes = await pool.query('SELECT * FROM projects WHERE id = $1', [id]);
        if (existingRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }
        if (!canMutateProject(req.user, existingRes.rows[0])) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to modify this project.' }
            });
        }

        const result = await pool.query(
            `UPDATE projects
             SET name = COALESCE($1, name),
                 description = COALESCE($2, description),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3
             RETURNING *`,
            [name ?? null, description ?? null, id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'project.updated',
            resourceType: 'project',
            resourceId: id,
            ipAddress: req.ip
        });

        return res.status(200).json({
            success: true,
            project: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function deleteProject(req, res, next) {
    try {
        const { id } = req.params;
        const result = await pool.query(
            'DELETE FROM projects WHERE id = $1 RETURNING id, slug',
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'project.deleted',
            resourceType: 'project',
            resourceId: id,
            ipAddress: req.ip,
            metadata: { slug: result.rows[0].slug }
        });

        return res.status(200).json({
            success: true,
            deleted: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function updateEnvironment(req, res, next) {
    try {
        const { id, envName } = req.params;
        if (!['development', 'staging', 'production'].includes(envName)) {
            return res.status(400).json({
                success: false,
                error: { code: 'INVALID_ENVIRONMENT', message: 'Environment must be development, staging, or production.' }
            });
        }

        const {
            baseUrl,
            composeProjectName,
            requiresApproval,
            configOverrides,
            secretRefs
        } = req.validatedBody;

        const result = await pool.query(
            `UPDATE environments
             SET base_url = CASE WHEN $1 THEN $2 ELSE base_url END,
                 compose_project_name = COALESCE($3, compose_project_name),
                 requires_approval = COALESCE($4, requires_approval),
                 config_overrides = COALESCE($5::jsonb, config_overrides),
                 secret_refs = COALESCE($6::jsonb, secret_refs),
                 updated_at = CURRENT_TIMESTAMP
             WHERE project_id = $7 AND name = $8
             RETURNING *`,
            [
                baseUrl !== undefined,
                baseUrl ?? null,
                composeProjectName ?? null,
                requiresApproval ?? null,
                configOverrides ? JSON.stringify(configOverrides) : null,
                secretRefs ? JSON.stringify(secretRefs) : null,
                id,
                envName
            ]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project environment not found.' }
            });
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'environment.updated',
            resourceType: 'environment',
            resourceId: result.rows[0].id,
            ipAddress: req.ip,
            metadata: { projectId: id, envName }
        });

        return res.status(200).json({
            success: true,
            environment: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function validateRegisteredProject(req, res, next) {
    try {
        const { id } = req.params;
        const projRes = await pool.query('SELECT * FROM projects WHERE id = $1', [id]);
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }

        if (!canAccessProject(req.user, projRes.rows[0])) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to access this project.' }
            });
        }

        const project = projRes.rows[0];
        if (!canAccessProject(req.user, project)) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to validate this project.' }
            });
        }
        const safePath = resolveInsideRepo(project.config_path, {
            mustExist: false,
            boundaryDir: path.join(REPO_ROOT, 'configs/projects')
        });
        if (!fs.existsSync(safePath) && project.config_json) {
            fs.mkdirSync(path.dirname(safePath), { recursive: true });
            fs.writeFileSync(safePath, YAML.stringify(project.config_json), 'utf8');
        }
        const validation = validateProjectConfig(project.config_path);

        await recordAuditEvent({
            userId: req.user.id,
            action: 'project.validated',
            resourceType: 'project',
            resourceId: id,
            status: validation.valid ? 'success' : 'failure',
            ipAddress: req.ip,
            metadata: { slug: project.slug, valid: validation.valid }
        });

        return res.status(200).json({
            success: true,
            validation
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    discoverSchema,
    createProjectSchema,
    updateProjectSchema,
    updateEnvironmentSchema,
    discoverProject,
    registerProject,
    listProjects,
    getProject,
    updateProject,
    deleteProject,
    updateEnvironment,
    validateRegisteredProject
};
