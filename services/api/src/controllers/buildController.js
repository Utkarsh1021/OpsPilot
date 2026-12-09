const crypto = require('node:crypto');
const { z } = require('zod');

const pool = require('../config/db');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canAccessProject, canMutateProject } = require('../utils/authorization');

const triggerBuildSchema = z.object({
    tag: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/, 'Invalid Docker tag')
        .refine(val => val.toLowerCase() !== 'latest', 'Explicit release tag is required; latest is disallowed')
});

async function triggerBuild(req, res, next) {
    try {
        const { id } = req.params;
        const { tag } = req.validatedBody;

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
                error: { code: 'FORBIDDEN', message: 'You are not authorized to build this project.' }
            });
        }
        const imageReference = `${project.repository}:${tag}`;
        const jobId = crypto.randomUUID();
        const buildId = crypto.randomUUID();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            await client.query(
                `INSERT INTO jobs (id, project_id, type, status, payload, requested_by)
                 VALUES ($1, $2, 'build', 'queued', $3::jsonb, $4)`,
                [
                    jobId,
                    project.id,
                    JSON.stringify({
                        buildId,
                        configPath: project.config_path,
                        configJson: project.config_json || null,
                        tag,
                        imageReference
                    }),
                    req.user.id
                ]
            );

            const buildInsert = await client.query(
                `INSERT INTO builds (id, project_id, job_id, tag, image_reference, runtime, status, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7)
                 RETURNING *`,
                [
                    buildId,
                    project.id,
                    jobId,
                    tag,
                    imageReference,
                    project.runtime_language,
                    req.user.id
                ]
            );

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [jobId, `Queued Docker build for ${project.slug} (${imageReference})`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: 'build.queued',
                resourceType: 'build',
                resourceId: buildId,
                ipAddress: req.ip,
                metadata: { projectId: project.id, imageReference, jobId }
            });

            return res.status(202).json({
                success: true,
                jobId,
                build: buildInsert.rows[0]
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            throw dbErr;
        } finally {
            client.release();
        }
    } catch (error) {
        return next(error);
    }
}

async function listBuilds(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.projectId) {
            params.push(req.query.projectId);
            conditions.push(`b.project_id = $${params.length}`);
        }
        if (req.query.status) {
            params.push(req.query.status);
            conditions.push(`b.status = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`p.created_by = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM builds b JOIN projects p ON p.id = b.project_id ${whereClause}`, params);

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT b.*, p.name AS project_name, p.slug AS project_slug
             FROM builds b
             JOIN projects p ON p.id = b.project_id
             ${whereClause}
             ORDER BY b.created_at DESC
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
            builds: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function getBuild(req, res, next) {
    try {
        const { id } = req.params;
        const result = await pool.query(
            `SELECT b.*, p.name AS project_name, p.slug AS project_slug, p.created_by AS project_created_by
             FROM builds b
             JOIN projects p ON p.id = b.project_id
             WHERE b.id = $1`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Build not found.' }
            });
        }
        if (!canAccessProject(req.user, result.rows[0])) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to view this build.' }
            });
        }

        return res.status(200).json({
            success: true,
            build: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function listImages(req, res, next) {
    try {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');
            const activeRes = await client.query(
                `SELECT id, status
                 FROM jobs
                 WHERE type = 'image_list' AND status IN ('queued', 'running')
                 ORDER BY created_at DESC
                 LIMIT 1`
            );

            if (activeRes.rows.length > 0) {
                const existing = activeRes.rows[0];
                await client.query('COMMIT');
                return res.status(202).json({
                    success: true,
                    jobId: existing.id,
                    status: existing.status,
                    deduplicated: true
                });
            }

            const jobId = crypto.randomUUID();
            await client.query(
                `INSERT INTO jobs (id, type, status, payload, requested_by)
                 VALUES ($1, 'image_list', 'queued', '{}'::jsonb, $2)`,
                [jobId, req.user.id]
            );
            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', 'Queued Docker image list job')`,
                [jobId]
            );
            await client.query('COMMIT');

            return res.status(202).json({
                success: true,
                jobId,
                status: 'queued',
                deduplicated: false
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            throw dbErr;
        } finally {
            client.release();
        }
    } catch (error) {
        return next(error);
    }
}

const cleanupImagesSchema = z.object({
    dryRun: z.boolean().optional().default(true),
    keepReferences: z.array(z.string().trim().min(1).max(200)).optional().default([])
});

async function cleanupImages(req, res, next) {
    try {
        const { dryRun, keepReferences } = req.validatedBody;
        const effectiveDryRun = dryRun === false ? false : true;
        const jobId = crypto.randomUUID();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `INSERT INTO jobs (id, type, status, payload, requested_by)
                 VALUES ($1, 'image_cleanup', 'queued', $2::jsonb, $3)`,
                [
                    jobId,
                    JSON.stringify({
                        dryRun: effectiveDryRun,
                        keepReferences
                    }),
                    req.user.id
                ]
            );
            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [jobId, `Queued Docker image cleanup job (dryRun=${effectiveDryRun})`]
            );
            await client.query('COMMIT');
        } catch (dbErr) {
            await client.query('ROLLBACK');
            throw dbErr;
        } finally {
            client.release();
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'images.cleanup.queued',
            resourceType: 'docker_images',
            resourceId: jobId,
            ipAddress: req.ip,
            metadata: { dryRun: effectiveDryRun, keepReferencesCount: keepReferences.length, jobId }
        });

        return res.status(202).json({
            success: true,
            jobId,
            status: 'queued',
            dryRun: effectiveDryRun
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    triggerBuildSchema,
    cleanupImagesSchema,
    triggerBuild,
    listBuilds,
    getBuild,
    listImages,
    cleanupImages
};
