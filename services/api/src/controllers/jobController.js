const { z } = require('zod');
const pool = require('../config/db');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canAccessProject } = require('../utils/authorization');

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
        const result = await pool.query(
            `UPDATE jobs
             SET status = 'cancelled',
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND status IN ('queued', 'awaiting_approval')
             RETURNING *`,
            [id]
        );

        if (result.rows.length === 0) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'CANNOT_CANCEL',
                    message: 'Job not found or cannot be cancelled in its current state.'
                }
            });
        }

        await pool.query("UPDATE builds SET status = 'cancelled' WHERE job_id = $1 AND status = 'queued'", [id]);
        await pool.query("UPDATE deployments SET status = 'cancelled' WHERE job_id = $1 AND status IN ('queued', 'awaiting_approval')", [id]);
        await pool.query("UPDATE infrastructure_runs SET status = 'cancelled' WHERE job_id = $1 AND status IN ('queued', 'awaiting_approval')", [id]);

        await recordAuditEvent({
            userId: req.user.id,
            action: 'job.cancelled',
            resourceType: 'job',
            resourceId: id,
            ipAddress: req.ip
        });

        return res.status(200).json({
            success: true,
            job: result.rows[0]
        });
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
    getJobLogs,
    listLogs,
    listApprovals,
    approveRequest,
    rejectRequest
};
