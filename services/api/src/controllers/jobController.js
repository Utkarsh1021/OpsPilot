const crypto = require('node:crypto');
const { z } = require('zod');
const pool = require('../config/db');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canAccessProject, canMutateProject } = require('../utils/authorization');

const reviewSchema = z.object({
    note: z.string().max(500).optional()
});

async function listJobs(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.status) {
            params.push(req.query.status);
            conditions.push(`j.status = $${params.length}`);
        }
        if (req.query.type) {
            params.push(req.query.type);
            conditions.push(`j.type = $${params.length}`);
        }
        if (req.query.projectId) {
            params.push(req.query.projectId);
            conditions.push(`j.project_id = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`(p.created_by = $${params.length} OR j.requested_by = $${params.length})`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM jobs j LEFT JOIN projects p ON p.id = j.project_id ${whereClause}`, params);

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT j.*, p.name AS project_name, p.slug AS project_slug,
                    u.email AS requested_by_email
             FROM jobs j
             LEFT JOIN projects p ON p.id = j.project_id
             LEFT JOIN users u ON u.id = j.requested_by
             ${whereClause}
             ORDER BY j.created_at DESC
             LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
            listParams
        );

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            jobs: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function getJob(req, res, next) {
    try {
        const { id } = req.params;
        const jobRes = await pool.query(
            `SELECT j.*, p.name AS project_name, p.slug AS project_slug, p.created_by AS project_created_by
             FROM jobs j
             LEFT JOIN projects p ON p.id = j.project_id
             WHERE j.id = $1`,
            [id]
        );
        if (jobRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Job not found.' }
            });
        }
        const jobRow = jobRes.rows[0];
        if (!canAccessProject(req.user, jobRow) && jobRow.requested_by !== req.user.id) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to access this job.' }
            });
        }
        return res.status(200).json({
            success: true,
            job: jobRes.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function cancelJob(req, res, next) {
    try {
        const { id } = req.params;
        const jobMeta = await pool.query(
            `SELECT j.*, p.created_by AS project_created_by
             FROM jobs j
             LEFT JOIN projects p ON p.id = j.project_id
             WHERE j.id = $1`,
            [id]
        );

        if (jobMeta.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Job not found.' }
            });
        }

        const existingJob = jobMeta.rows[0];
        if (!isGlobalOperator(req.user) && !canMutateProject(req.user, existingJob) && existingJob.requested_by !== req.user.id) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to cancel this job.' }
            });
        }

        const result = await pool.query(
            `UPDATE jobs
             SET status = 'cancelled',
                 error_message = COALESCE(error_message, 'Cancelled by user.'),
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND status IN ('queued', 'awaiting_approval', 'running')
             RETURNING *`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'CANNOT_CANCEL',
                    message: 'Job cannot be cancelled in its current state.'
                }
            });
        }

        await pool.query("UPDATE builds SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'running')", [id]);
        await pool.query("UPDATE deployments SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'awaiting_approval', 'running')", [id]);
        await pool.query("UPDATE infrastructure_runs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE job_id = $1 AND status IN ('queued', 'awaiting_approval', 'running')", [id]);
        await pool.query(
            `INSERT INTO job_logs (job_id, level, source, message)
             VALUES ($1, 'warn', 'api', 'Job cancelled by user request.')`,
            [id]
        );

        await recordAuditEvent({
            userId: req.user.id,
            action: 'job.cancelled',
            resourceType: 'job',
            resourceId: id,
            ipAddress: req.ip,
            metadata: { previousStatus: existingJob.status, type: existingJob.type }
        });

        return res.status(200).json({
            success: true,
            job: result.rows[0]
        });
    } catch (error) {
        return next(error);
    }
}

async function cancelAllJobs(req, res, next) {
    try {
        const params = [];
        let ownershipFilter = '';
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            ownershipFilter = `AND (j.requested_by = $1 OR EXISTS (SELECT 1 FROM projects p WHERE p.id = j.project_id AND p.created_by = $1))`;
        }

        const cancelledRes = await pool.query(
            `UPDATE jobs j
             SET status = 'cancelled',
                 error_message = COALESCE(j.error_message, 'Cancelled by Cancel All request.'),
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE j.status IN ('queued', 'awaiting_approval', 'running')
             ${ownershipFilter}
             RETURNING j.id, j.type`,
            params
        );

        const cancelledIds = cancelledRes.rows.map((r) => r.id);
        if (cancelledIds.length > 0) {
            await pool.query("UPDATE builds SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = ANY($1::uuid[]) AND status IN ('queued', 'running')", [cancelledIds]);
            await pool.query("UPDATE deployments SET status = 'cancelled', completed_at = CURRENT_TIMESTAMP WHERE job_id = ANY($1::uuid[]) AND status IN ('queued', 'awaiting_approval', 'running')", [cancelledIds]);
            await pool.query("UPDATE infrastructure_runs SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE job_id = ANY($1::uuid[]) AND status IN ('queued', 'awaiting_approval', 'running')", [cancelledIds]);
            for (const jobId of cancelledIds) {
                await pool.query(
                    `INSERT INTO job_logs (job_id, level, source, message)
                     VALUES ($1, 'warn', 'api', 'Job cancelled via Cancel All.')`,
                    [jobId]
                );
            }
        }

        await recordAuditEvent({
            userId: req.user.id,
            action: 'jobs.cancelled_all',
            resourceType: 'job',
            ipAddress: req.ip,
            metadata: { cancelledCount: cancelledIds.length, cancelledIds }
        });

        return res.status(200).json({
            success: true,
            cancelledCount: cancelledIds.length,
            cancelledJobIds: cancelledIds
        });
    } catch (error) {
        return next(error);
    }
}

async function retryJob(req, res, next) {
    try {
        const { id } = req.params;
        const origRes = await pool.query(
            `SELECT j.*, p.created_by AS project_created_by, p.repository, p.runtime_language, p.slug AS project_slug
             FROM jobs j
             LEFT JOIN projects p ON p.id = j.project_id
             WHERE j.id = $1`,
            [id]
        );

        if (origRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Job not found.' }
            });
        }

        const original = origRes.rows[0];
        if (!isGlobalOperator(req.user) && !canMutateProject(req.user, original) && original.requested_by !== req.user.id) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to retry this job.' }
            });
        }

        if (!['failed', 'cancelled'].includes(original.status)) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'CANNOT_RETRY',
                    message: 'Only failed or cancelled jobs can be retried.'
                }
            });
        }

        // Prevent duplicate active execution for the same project + job type
        const activeDup = await pool.query(
            `SELECT id, status
             FROM jobs
             WHERE type = $1
               AND status IN ('queued', 'running', 'awaiting_approval')
               AND (($2::uuid IS NULL AND project_id IS NULL) OR project_id = $2::uuid)
             LIMIT 1`,
            [original.type, original.project_id || null]
        );

        if (activeDup.rows.length > 0) {
            return res.status(409).json({
                success: false,
                error: {
                    code: 'DUPLICATE_ACTIVE_JOB',
                    message: `An active '${original.type}' job (${activeDup.rows[0].id}) is already ${activeDup.rows[0].status}.`
                }
            });
        }

        const newJobId = crypto.randomUUID();
        const nextPayload = { ...(original.payload || {}), retriedFromJobId: original.id };
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            if (original.type === 'build' && original.project_id) {
                const newBuildId = crypto.randomUUID();
                nextPayload.buildId = newBuildId;
                const tag = nextPayload.tag || `retry-${Date.now()}`;
                const imageRef = nextPayload.imageReference || `${original.repository}:${tag}`;
                await client.query(
                    `INSERT INTO builds (id, project_id, job_id, tag, image_reference, runtime, status, created_by)
                     VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7)`,
                    [newBuildId, original.project_id, newJobId, tag, imageRef, original.runtime_language || 'unknown', req.user.id]
                );
            }

            const inserted = await client.query(
                `INSERT INTO jobs (id, project_id, type, status, payload, requested_by)
                 VALUES ($1, $2, $3, 'queued', $4::jsonb, $5)
                 RETURNING *`,
                [newJobId, original.project_id || null, original.type, JSON.stringify(nextPayload), req.user.id]
            );

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [newJobId, `Retried from job ${original.id} (previous status: ${original.status})`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: 'job.retried',
                resourceType: 'job',
                resourceId: newJobId,
                ipAddress: req.ip,
                metadata: { originalJobId: original.id, type: original.type }
            });

            return res.status(202).json({
                success: true,
                jobId: newJobId,
                job: inserted.rows[0]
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

async function getJobLogs(req, res, next) {
    try {
        const { id } = req.params;
        const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 100, maxLimit: 500 });

        const jobMeta = await pool.query(
            `SELECT j.requested_by, p.created_by AS project_created_by
             FROM jobs j
             LEFT JOIN projects p ON p.id = j.project_id
             WHERE j.id = $1`,
            [id]
        );
        if (jobMeta.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Job not found.' }
            });
        }
        if (!canAccessProject(req.user, jobMeta.rows[0]) && jobMeta.rows[0].requested_by !== req.user.id) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to view logs for this job.' }
            });
        }

        const countRes = await pool.query('SELECT COUNT(*)::int AS total FROM job_logs WHERE job_id = $1', [id]);
        const logsRes = await pool.query(
            `SELECT * FROM job_logs
             WHERE job_id = $1
             ORDER BY id ASC
             LIMIT $2 OFFSET $3`,
            [id, limit, offset]
        );

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            logs: logsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function listLogs(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
        const conditions = [];
        const params = [];

        if (req.query.level) {
            params.push(req.query.level);
            conditions.push(`l.level = $${params.length}`);
        }
        if (req.query.jobId) {
            params.push(req.query.jobId);
            conditions.push(`l.job_id = $${params.length}`);
        }
        if (req.query.source) {
            params.push(req.query.source);
            conditions.push(`l.source = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`(p.created_by = $${params.length} OR j.requested_by = $${params.length})`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(
            `SELECT COUNT(*)::int AS total
             FROM job_logs l
             JOIN jobs j ON j.id = l.job_id
             LEFT JOIN projects p ON p.id = j.project_id
             ${whereClause}`,
            params
        );

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT l.*, j.type AS job_type, j.status AS job_status
             FROM job_logs l
             JOIN jobs j ON j.id = l.job_id
             LEFT JOIN projects p ON p.id = j.project_id
             ${whereClause}
             ORDER BY l.id DESC
             LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
            listParams
        );

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            logs: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function listApprovals(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.status) {
            params.push(req.query.status);
            conditions.push(`a.status = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM approval_requests a ${whereClause}`, params);

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT a.*, j.type AS job_type, j.payload AS job_payload,
                    req_u.email AS requested_by_email, rev_u.email AS reviewed_by_email
             FROM approval_requests a
             JOIN jobs j ON j.id = a.job_id
             LEFT JOIN users req_u ON req_u.id = a.requested_by
             LEFT JOIN users rev_u ON rev_u.id = a.reviewed_by
             ${whereClause}
             ORDER BY a.created_at DESC
             LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
            listParams
        );

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            approvals: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function approveRequest(req, res, next) {
    try {
        const { id } = req.params;
        const { note } = req.validatedBody;

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const appRes = await client.query(
                `UPDATE approval_requests
                 SET status = 'approved',
                     reviewed_by = $1,
                     review_note = $2,
                     reviewed_at = CURRENT_TIMESTAMP
                 WHERE id = $3 AND status = 'pending'
                 RETURNING *`,
                [req.user.id, note || null, id]
            );

            if (appRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Pending approval request not found.' }
                });
            }

            const approval = appRes.rows[0];

            await client.query(
                `UPDATE jobs
                 SET status = 'queued',
                     approved_by = $1,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [req.user.id, approval.job_id]
            );

            await client.query(
                "UPDATE deployments SET status = 'queued', stage = 'queued' WHERE job_id = $1 AND status = 'awaiting_approval'",
                [approval.job_id]
            );
            await client.query(
                "UPDATE infrastructure_runs SET status = 'queued', approved_by = $1, updated_at = CURRENT_TIMESTAMP WHERE job_id = $2 AND status = 'awaiting_approval'",
                [req.user.id, approval.job_id]
            );

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'approval', $2)`,
                [approval.job_id, `Approved by ${req.user.email}; job queued for execution.`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: 'approval.approved',
                resourceType: 'approval_request',
                resourceId: id,
                ipAddress: req.ip,
                metadata: { jobId: approval.job_id }
            });

            return res.status(200).json({
                success: true,
                approval
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            if (dbErr.code === '23505' && String(dbErr.constraint || '').includes('idx_jobs_unique_active_deploy_rollback')) {
                return res.status(409).json({
                    success: false,
                    error: {
                        code: 'DEPLOYMENT_IN_PROGRESS',
                        message: 'Another deployment or rollback is already queued or running for this project environment.'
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

async function rejectRequest(req, res, next) {
    try {
        const { id } = req.params;
        const { note } = req.validatedBody;

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const appRes = await client.query(
                `UPDATE approval_requests
                 SET status = 'rejected',
                     reviewed_by = $1,
                     review_note = $2,
                     reviewed_at = CURRENT_TIMESTAMP
                 WHERE id = $3 AND status = 'pending'
                 RETURNING *`,
                [req.user.id, note || null, id]
            );

            if (appRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Pending approval request not found.' }
                });
            }

            const approval = appRes.rows[0];

            await client.query(
                `UPDATE jobs
                 SET status = 'rejected',
                     approved_by = $1,
                     completed_at = CURRENT_TIMESTAMP,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [req.user.id, approval.job_id]
            );
            await client.query(
                "UPDATE deployments SET status = 'rejected', stage = 'rejected' WHERE job_id = $1",
                [approval.job_id]
            );
            await client.query(
                "UPDATE infrastructure_runs SET status = 'rejected', approved_by = $1, updated_at = CURRENT_TIMESTAMP WHERE job_id = $2",
                [req.user.id, approval.job_id]
            );

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'warn', 'approval', $2)`,
                [approval.job_id, `Rejected by ${req.user.email}.`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: 'approval.rejected',
                resourceType: 'approval_request',
                resourceId: id,
                ipAddress: req.ip,
                metadata: { jobId: approval.job_id }
            });

            return res.status(200).json({
                success: true,
                approval
            });
        } catch (dbErr) {
            await client.query('ROLLBACK');
            if (dbErr.code === '23505' && String(dbErr.constraint || '').includes('idx_jobs_unique_active_deploy_rollback')) {
                return res.status(409).json({
                    success: false,
                    error: {
                        code: 'DEPLOYMENT_IN_PROGRESS',
                        message: 'Another deployment or rollback is already queued or running for this project environment.'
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

module.exports = {
    reviewSchema,
    listJobs,
    getJob,
    cancelJob,
    cancelAllJobs,
    retryJob,
    getJobLogs,
    listLogs,
    listApprovals,
    approveRequest,
    rejectRequest
};
