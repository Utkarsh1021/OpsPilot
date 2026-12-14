const crypto = require('node:crypto');
const { z } = require('zod');

const pool = require('../config/db');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canAccessProject, canMutateProject } = require('../utils/authorization');
const { getEnvironmentPolicy } = require('../services/environmentPolicies');
const { createReleaseId } = require('../../../../engine/deployment/rollback/src/releases');

const triggerDeploySchema = z.object({
    tag: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/, 'Invalid release tag')
        .refine(val => val.toLowerCase() !== 'latest', 'Explicit release tag is required; latest is disallowed'),
    environment: z.enum(['development', 'staging', 'production']).default('development'),
    deploymentTarget: z.enum(['compose', 'kubernetes']).optional(),
    reason: z.string().max(500).optional()
});

const triggerRollbackSchema = z.object({
    targetImage: z
        .string()
        .trim()
        .regex(/^(opspilot-[a-z0-9][a-z0-9._/-]*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/)
        .optional(),
    reason: z.string().max(500).optional()
});

async function triggerDeploy(req, res, next) {
    try {
        const { id } = req.params;
        const { tag, environment, deploymentTarget: requestedTarget, reason } = req.validatedBody;

        const projRes = await pool.query('SELECT * FROM projects WHERE id = $1', [id]);
        if (projRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Project not found.' }
            });
        }
        const project = projRes.rows[0];
        if (!canMutateProject(req.user, project)) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to deploy this project.' }
            });
        }

        const envRes = await pool.query(
            'SELECT * FROM environments WHERE project_id = $1 AND name = $2',
            [project.id, environment]
        );
        if (envRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'ENVIRONMENT_NOT_FOUND', message: `Environment '${environment}' is not configured.` }
            });
        }
        const envRow = envRes.rows[0];

        // Prevent concurrent deployments to the same project and environment
        const activeRes = await pool.query(
            `SELECT id FROM jobs
             WHERE project_id = $1
               AND environment_id = $2
               AND type IN ('deploy', 'rollback')
               AND status IN ('queued', 'running')`,
            [project.id, envRow.id]
        );
        if (activeRes.rows.length > 0) {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'DEPLOYMENT_IN_PROGRESS',
                    message: `A deployment is already queued or running for ${project.slug} (${environment}).`
                }
            });
        }

        const envPolicy = getEnvironmentPolicy(environment);
        const requiresApproval = Boolean(envRow.requires_approval || envPolicy.requiresApproval);
        const initialStatus = requiresApproval ? 'awaiting_approval' : 'queued';
        const jobId = crypto.randomUUID();
        const deploymentId = crypto.randomUUID();
        const releaseId = createReleaseId('rel');
        const imageReference = `${project.repository}:${tag}`;
        const deploymentTarget = requestedTarget || project.deployment_target || 'compose';

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            await client.query(
                `INSERT INTO jobs (id, project_id, environment_id, type, status, payload, requested_by)
                 VALUES ($1, $2, $3, 'deploy', $4, $5::jsonb, $6)`,
                [
                    jobId,
                    project.id,
                    envRow.id,
                    initialStatus,
                    JSON.stringify({
                        deploymentId,
                        releaseId,
                        projectSlug: project.slug,
                        deploymentTarget,
                        configPath: project.config_path,
                        configJson: project.config_json || null,
                        tag,
                        imageReference,
                        environment,
                        composeProjectName: envRow.compose_project_name,
                        baseUrl: envRow.base_url,
                        healthCheck: envPolicy.healthCheck || null,
                        configOverrides: envRow.config_overrides || {},
                        secretRefs: envRow.secret_refs || []
                    }),
                    req.user.id
                ]
            );

            const deployInsert = await client.query(
                `INSERT INTO deployments (
                    id, release_id, project_id, environment_id, job_id,
                    tag, image_reference, deployment_target, status, stage, deployed_by
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)
                 RETURNING *`,
                [
                    deploymentId,
                    releaseId,
                    project.id,
                    envRow.id,
                    jobId,
                    tag,
                    imageReference,
                    deploymentTarget,
                    initialStatus,
                    req.user.id
                ]
            );

            let approval = null;
            if (requiresApproval) {
                const approvalId = crypto.randomUUID();
                const appInsert = await client.query(
                    `INSERT INTO approval_requests (
                        id, job_id, resource_type, resource_id, environment, action, reason, requested_by
                     )
                     VALUES ($1, $2, 'deployment', $3, $4, 'deploy', $5, $6)
                     RETURNING *`,
                    [
                        approvalId,
                        jobId,
                        deploymentId,
                        environment,
                        reason || `Deploy ${imageReference} to ${environment}`,
                        req.user.id
                    ]
                );
                approval = appInsert.rows[0];
            }

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [
                    jobId,
                    requiresApproval
                        ? `Deployment ${releaseId} (${imageReference} -> ${environment}) awaiting approval.`
                        : `Queued deployment ${releaseId} (${imageReference} -> ${environment}).`
                ]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: requiresApproval ? 'deployment.approval_requested' : 'deployment.queued',
                resourceType: 'deployment',
                resourceId: deploymentId,
                ipAddress: req.ip,
                metadata: { projectId: project.id, environment, releaseId, imageReference, jobId }
            });

            return res.status(202).json({
                success: true,
                approvalRequired: requiresApproval,
                jobId,
                deployment: deployInsert.rows[0],
                approval
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            if (dbErr.code === '23505' && String(dbErr.constraint || '').includes('idx_jobs_unique_active_deploy_rollback')) {
                return res.status(409).json({
                    success: false,
                    error: {
                        code: 'DEPLOYMENT_IN_PROGRESS',
                        message: `A deployment is already queued or running for ${project.slug} (${environment}).`
                    }
                });
            }
            throw dbErr;
        } finally {
            client.release();
        }
    } catch (error) {
        return next(error);
    }
}

async function listDeployments(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.projectId) {
            params.push(req.query.projectId);
            conditions.push(`d.project_id = $${params.length}`);
        }
        if (req.query.environment) {
            params.push(req.query.environment);
            conditions.push(`e.name = $${params.length}`);
        }
        if (req.query.status) {
            params.push(req.query.status);
            conditions.push(`d.status = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`p.created_by = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(
            `SELECT COUNT(*)::int AS total
             FROM deployments d
             JOIN projects p ON p.id = d.project_id
             JOIN environments e ON e.id = d.environment_id
             ${whereClause}`,
            params
        );

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT d.*, p.name AS project_name, p.slug AS project_slug, e.name AS environment_name
             FROM deployments d
             JOIN projects p ON p.id = d.project_id
             JOIN environments e ON e.id = d.environment_id
             ${whereClause}
             ORDER BY d.created_at DESC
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
            deployments: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function getDeployment(req, res, next) {
    try {
        const { id } = req.params;
        const depRes = await pool.query(
            `SELECT d.*, p.name AS project_name, p.slug AS project_slug, p.created_by AS project_created_by, e.name AS environment_name
             FROM deployments d
             JOIN projects p ON p.id = d.project_id
             JOIN environments e ON e.id = d.environment_id
             WHERE d.id = $1`,
            [id]
        );

        if (depRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Deployment not found.' }
            });
        }
        if (!canAccessProject(req.user, depRes.rows[0])) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to view this deployment.' }
            });
        }

        const rollbacksRes = await pool.query(
            'SELECT * FROM rollbacks WHERE deployment_id = $1 ORDER BY created_at DESC',
            [id]
        );

        return res.status(200).json({
            success: true,
            deployment: depRes.rows[0],
            rollbacks: rollbacksRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function triggerRollback(req, res, next) {
    try {
        const { id } = req.params;
        const { targetImage, reason } = req.validatedBody;

        const depRes = await pool.query(
            `SELECT d.*, p.config_path, p.config_json, p.repository, p.slug, p.created_by AS project_created_by,
                    e.name AS environment_name, e.compose_project_name, e.requires_approval, e.base_url
             FROM deployments d
             JOIN projects p ON p.id = d.project_id
             JOIN environments e ON e.id = d.environment_id
             WHERE d.id = $1`,
            [id]
        );

        if (depRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Deployment not found.' }
            });
        }

        const deployment = depRes.rows[0];
        if (!canMutateProject(req.user, deployment)) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to roll back this deployment.' }
            });
        }
        const rollbackImage = targetImage || deployment.previous_image_reference;
        const rollbackImageId = targetImage ? null : deployment.previous_image_id;

        if (!rollbackImage) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'ROLLBACK_UNAVAILABLE',
                    message: 'No valid previous image reference exists for this deployment.'
                }
            });
        }

        if (!rollbackImage.startsWith(`${deployment.repository}:`) || rollbackImage.endsWith(':latest')) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_ROLLBACK_IMAGE',
                    message: 'Rollback target image must belong to the project repository and use an explicit non-latest tag.'
                }
            });
        }

        const activeRes = await pool.query(
            `SELECT id FROM jobs
             WHERE project_id = $1
               AND environment_id = $2
               AND type IN ('deploy', 'rollback')
               AND status IN ('queued', 'running')`,
            [deployment.project_id, deployment.environment_id]
        );
        if (activeRes.rows.length > 0) {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'DEPLOYMENT_IN_PROGRESS',
                    message: `A deployment or rollback is already queued or running for ${deployment.slug} (${deployment.environment_name}).`
                }
            });
        }

        const requiresApproval = Boolean(deployment.requires_approval);
        const initialStatus = requiresApproval ? 'awaiting_approval' : 'queued';
        const jobId = crypto.randomUUID();
        const rollbackRecordId = crypto.randomUUID();
        const rollbackId = createReleaseId('rbk');

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            await client.query(
                `INSERT INTO jobs (id, project_id, environment_id, type, status, payload, requested_by)
                 VALUES ($1, $2, $3, 'rollback', $4, $5::jsonb, $6)`,
                [
                    jobId,
                    deployment.project_id,
                    deployment.environment_id,
                    initialStatus,
                    JSON.stringify({
                        rollbackRecordId,
                        rollbackId,
                        deploymentId: deployment.id,
                        projectSlug: deployment.slug,
                        deploymentTarget: deployment.deployment_target || 'compose',
                        configPath: deployment.config_path,
                        configJson: deployment.config_json || null,
                        previousImage: rollbackImage,
                        previousImageId: rollbackImageId,
                        failedImage: deployment.image_reference,
                        environment: deployment.environment_name,
                        composeProjectName: deployment.compose_project_name,
                        baseUrl: deployment.base_url || null
                    }),
                    req.user.id
                ]
            );

            let approval = null;
            if (requiresApproval) {
                const approvalId = crypto.randomUUID();
                const appRes = await client.query(
                    `INSERT INTO approval_requests (
                        id, job_id, resource_type, resource_id, environment, action, reason, requested_by
                     )
                     VALUES ($1, $2, 'rollback', $3, $4, 'rollback', $5, $6)
                     RETURNING *`,
                    [
                        approvalId,
                        jobId,
                        deployment.id,
                        deployment.environment_name,
                        reason || `Manual rollback to ${rollbackImage} in ${deployment.environment_name}`,
                        req.user.id
                    ]
                );
                approval = appRes.rows[0];
            }

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [jobId, `Manual rollback ${rollbackId} targeting ${rollbackImage} (${initialStatus}).`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: requiresApproval ? 'rollback.approval_requested' : 'rollback.queued',
                resourceType: 'deployment',
                resourceId: deployment.id,
                ipAddress: req.ip,
                metadata: { rollbackId, targetImage: rollbackImage, jobId }
            });

            return res.status(202).json({
                success: true,
                approvalRequired: requiresApproval,
                jobId,
                rollbackId,
                targetImage: rollbackImage,
                approval
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            if (dbErr.code === '23505' && String(dbErr.constraint || '').includes('idx_jobs_unique_active_deploy_rollback')) {
                return res.status(409).json({
                    success: false,
                    error: {
                        code: 'DEPLOYMENT_IN_PROGRESS',
                        message: `A deployment or rollback is already queued or running for ${deployment.slug} (${deployment.environment_name}).`
                    }
                });
            }
            throw dbErr;
        } finally {
            client.release();
        }
    } catch (error) {
        return next(error);
    }
}

async function listRollbacks(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.projectId) {
            params.push(req.query.projectId);
            conditions.push(`r.project_id = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM rollbacks r ${whereClause}`, params);

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT r.*, p.name AS project_name, p.slug AS project_slug, e.name AS environment_name
             FROM rollbacks r
             JOIN projects p ON p.id = r.project_id
             JOIN environments e ON e.id = r.environment_id
             ${whereClause}
             ORDER BY r.created_at DESC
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
            rollbacks: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    triggerDeploySchema,
    triggerRollbackSchema,
    triggerDeploy,
    listDeployments,
    getDeployment,
    triggerRollback,
    listRollbacks
};
