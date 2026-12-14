const crypto = require('node:crypto');
const { z } = require('zod');

const pool = require('../config/db');
const { parsePagination } = require('../utils/pagination');
const { recordAuditEvent } = require('../utils/audit');
const { isGlobalOperator, canMutateProject } = require('../utils/authorization');
const { getWorkerDockerStatus } = require('../services/workerStatus');
const { listTerraformWorkspaces } = require('../adapters/terraformAdapter');
const { listAnsibleAssets } = require('../adapters/ansibleAdapter');
const { listPuppetManifests } = require('../adapters/puppetAdapter');
const {
    getJenkinsStatus,
    getJenkinsJobLogs,
    getJenkinsPipelineStages,
    getJenkinsBuildStatus,
    getJenkinsQueueItem
} = require('../adapters/jenkinsAdapter');

const provisionSchema = z.object({
    provider: z.enum(['terraform', 'ansible', 'kubernetes', 'puppet', 'helm', 'jenkins']),
    action: z.string().trim().min(1).max(64),
    environment: z.enum(['development', 'staging', 'production']).default('development'),
    projectId: z.string().uuid().optional(),
    target: z.string().trim().min(1).max(200).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    reason: z.string().max(500).optional()
});

const ALLOWLISTED_ACTIONS = {
    terraform: ['validate', 'plan', 'output', 'apply', 'destroy'],
    ansible: ['syntax-check', 'execute'],
    kubernetes: ['status', 'rollout_status', 'rollback', 'apply_workload'],
    puppet: ['validate', 'noop', 'apply'],
    helm: ['status', 'install', 'upgrade', 'rollback'],
    jenkins: ['trigger']
};

const APPROVAL_REQUIRED_ACTIONS = new Set([
    'terraform:apply',
    'terraform:destroy',
    'ansible:execute',
    'puppet:apply',
    'kubernetes:rollback',
    'kubernetes:apply_workload',
    'helm:install',
    'helm:upgrade',
    'helm:rollback'
]);

async function getInfrastructureOverview(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`r.created_by = $${params.length}`);
        }
        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const listParams = [...params, limit, offset];

        const [countRes, runsRes, workerStatus] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total FROM infrastructure_runs r ${whereClause}`, params),
            pool.query(
                `SELECT r.*, u.email AS created_by_email
                 FROM infrastructure_runs r
                 LEFT JOIN users u ON u.id = r.created_by
                 ${whereClause}
                 ORDER BY r.created_at DESC
                 LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
                listParams
            ),
            getWorkerDockerStatus()
        ]);

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            runs: runsRes.rows,
            inventory: {
                worker: workerStatus.worker,
                docker: workerStatus.docker,
                terraformWorkspaces: listTerraformWorkspaces(),
                ansible: listAnsibleAssets(),
                puppet: listPuppetManifests(),
                helm: workerStatus.helm,
                toolchain: workerStatus.toolchain
            }
        });
    } catch (error) {
        return next(error);
    }
}

async function provisionInfrastructure(req, res, next) {
    try {
        const { provider, action, environment, projectId, target, options = {}, reason } = req.validatedBody;

        if (projectId) {
            const projRes = await pool.query('SELECT * FROM projects WHERE id = $1', [projectId]);
            if (projRes.rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Project not found.' }
                });
            }
            if (!canMutateProject(req.user, projRes.rows[0])) {
                return res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'You are not authorized to provision infrastructure for this project.' }
                });
            }
        }

        const allowed = ALLOWLISTED_ACTIONS[provider] || [];
        if (!allowed.includes(action)) {
            return res.status(400).json({
                success: false,
                error: {
                    code: 'UNSUPPORTED_ACTION',
                    message: `Action '${action}' is not allowlisted for provider '${provider}'. Allowed: ${allowed.join(', ')}`
                }
            });
        }

        const key = `${provider}:${action}`;
        const requiresApproval = APPROVAL_REQUIRED_ACTIONS.has(key) || environment === 'production';
        const initialStatus = requiresApproval ? 'awaiting_approval' : 'queued';

        const jobId = crypto.randomUUID();
        const runId = crypto.randomUUID();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            await client.query(
                `INSERT INTO jobs (id, project_id, type, status, payload, requested_by)
                 VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
                [
                    jobId,
                    projectId || null,
                    `infra_${provider}`,
                    initialStatus,
                    JSON.stringify({
                        runId,
                        provider,
                        action,
                        environment,
                        target: target || null,
                        options
                    }),
                    req.user.id
                ]
            );

            const runInsert = await client.query(
                `INSERT INTO infrastructure_runs (
                    id, project_id, environment, provider, action, target,
                    job_id, status, requires_approval, created_by
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 RETURNING *`,
                [
                    runId,
                    projectId || null,
                    environment,
                    provider,
                    action,
                    target || null,
                    jobId,
                    initialStatus,
                    requiresApproval,
                    req.user.id
                ]
            );

            let approval = null;
            if (requiresApproval) {
                const appRes = await client.query(
                    `INSERT INTO approval_requests (
                        id, job_id, resource_type, resource_id, environment, action, reason, requested_by
                     )
                     VALUES ($1, $2, 'infrastructure', $3, $4, $5, $6, $7)
                     RETURNING *`,
                    [
                        crypto.randomUUID(),
                        jobId,
                        runId,
                        environment,
                        key,
                        reason || `Execute ${key} on ${target || 'default'} (${environment})`,
                        req.user.id
                    ]
                );
                approval = appRes.rows[0];
            }

            await client.query(
                `INSERT INTO job_logs (job_id, level, source, message)
                 VALUES ($1, 'info', 'api', $2)`,
                [jobId, `Infrastructure operation ${key} (${initialStatus}).`]
            );

            await client.query('COMMIT');

            await recordAuditEvent({
                userId: req.user.id,
                action: `infra.${provider}.${action}`,
                resourceType: 'infrastructure_run',
                resourceId: runId,
                ipAddress: req.ip,
                metadata: { provider, action, environment, target, requiresApproval, jobId }
            });

            return res.status(202).json({
                success: true,
                approvalRequired: requiresApproval,
                jobId,
                run: runInsert.rows[0],
                approval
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

async function getInfrastructureRun(req, res, next) {
    try {
        const { id } = req.params;
        const result = await pool.query('SELECT * FROM infrastructure_runs WHERE id = $1', [id]);
        if (result.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: { code: 'NOT_FOUND', message: 'Infrastructure run not found.' }
            });
        }
        const run = result.rows[0];
        if (!isGlobalOperator(req.user) && run.created_by !== req.user.id) {
            return res.status(403).json({
                success: false,
                error: { code: 'FORBIDDEN', message: 'You are not authorized to access this infrastructure run.' }
            });
        }
        return res.status(200).json({
            success: true,
            run
        });
    } catch (error) {
        return next(error);
    }
}

async function getKubernetes(req, res, next) {
    try {
        const namespace = typeof req.query.namespace === 'string' && req.query.namespace.trim()
            ? req.query.namespace.trim()
            : null;
        const { kubernetes } = await getWorkerDockerStatus();

        if (!namespace) {
            return res.status(200).json({
                success: true,
                kubernetes
            });
        }

        const byNs = (items) => (Array.isArray(items) ? items.filter((item) => item.namespace === namespace) : []);
        return res.status(200).json({
            success: true,
            kubernetes: {
                ...kubernetes,
                deployments: byNs(kubernetes.deployments),
                pods: byNs(kubernetes.pods),
                services: byNs(kubernetes.services),
                configMaps: byNs(kubernetes.configMaps),
                secrets: byNs(kubernetes.secrets)
            }
        });
    } catch (error) {
        return next(error);
    }
}

async function getJenkins(req, res, next) {
    try {
        const status = await getJenkinsStatus();
        return res.status(200).json({
            success: true,
            jenkins: status
        });
    } catch (error) {
        return next(error);
    }
}

async function getJenkinsLogs(req, res, next) {
    try {
        const { name } = req.params;
        const buildNumber = req.query.build || 'lastBuild';
        const data = await getJenkinsJobLogs(name, buildNumber);
        return res.status(200).json({
            success: true,
            ...data
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: { code: 'JENKINS_ERROR', message: error.message }
        });
    }
}

async function getJenkinsStages(req, res, next) {
    try {
        const { name } = req.params;
        const buildNumber = req.query.build || 'lastBuild';
        const data = await getJenkinsPipelineStages(name, buildNumber);
        return res.status(200).json({
            success: true,
            ...data
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: { code: 'JENKINS_ERROR', message: error.message }
        });
    }
}

async function getJenkinsBuild(req, res, next) {
    try {
        const { name } = req.params;
        const buildNumber = req.params.buildNumber || req.query.build || 'lastBuild';
        const data = await getJenkinsBuildStatus(name, buildNumber);
        return res.status(200).json({
            success: true,
            build: data
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: { code: 'JENKINS_ERROR', message: error.message }
        });
    }
}

async function getJenkinsQueue(req, res, next) {
    try {
        const { id } = req.params;
        const item = await getJenkinsQueueItem(id);
        return res.status(200).json({
            success: true,
            queueItem: item
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: { code: 'JENKINS_ERROR', message: error.message }
        });
    }
}

module.exports = {
    provisionSchema,
    ALLOWLISTED_ACTIONS,
    getInfrastructureOverview,
    provisionInfrastructure,
    getInfrastructureRun,
    getKubernetes,
    getJenkins,
    getJenkinsLogs,
    getJenkinsStages,
    getJenkinsBuild,
    getJenkinsQueue
};
