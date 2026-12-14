const pool = require('../config/db');
const { getConfig } = require('../config/env');
const { parsePagination } = require('../utils/pagination');
const { getApiMetricsSummary } = require('../utils/metrics');
const { isGlobalOperator } = require('../utils/authorization');
const {
    getHostMetrics,
    checkPrometheus,
    queryPrometheus,
    checkGrafana,
    checkNagios,
    getMonitoringOverview
} = require('../adapters/monitoringAdapter');
const { getWorkerDockerStatus } = require('../services/workerStatus');
const { evaluatePlatformIntegrations } = require('../services/integrationStatus');
const { getJenkinsStatus } = require('../adapters/jenkinsAdapter');
const { evaluateProjectNagiosHealth, generateNagiosServiceDefinitions } = require('../adapters/nagiosAdapter');

async function loadProjectsForIntegrationScope(user) {
    const query = isGlobalOperator(user)
        ? 'SELECT id, name, slug, source_path, deployment_target, config_json FROM projects ORDER BY created_at DESC'
        : 'SELECT id, name, slug, source_path, deployment_target, config_json FROM projects WHERE created_by = $1 ORDER BY created_at DESC';
    const params = isGlobalOperator(user) ? [] : [user.id];
    const res = await pool.query(query, params);
    return res.rows;
}

async function overview(req, res, next) {
    try {
        const selectedProjectId = typeof req.query.projectId === 'string' && req.query.projectId.trim()
            ? req.query.projectId.trim()
            : null;
        const projects = await loadProjectsForIntegrationScope(req.user);

        const [
            projCount,
            buildStats,
            deployStats,
            recentJobs,
            monitoring
        ] = await Promise.all([
            pool.query('SELECT COUNT(*)::int AS total FROM projects'),
            pool.query(
                `SELECT
                    COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
                    COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
                    COUNT(*) FILTER (WHERE status IN ('queued', 'running'))::int AS active
                 FROM builds`
            ),
            pool.query(
                `SELECT
                    COUNT(*) FILTER (WHERE status = 'success')::int AS succeeded,
                    COUNT(*) FILTER (WHERE status IN ('failed', 'rollback_failed', 'rollback_unavailable'))::int AS failed,
                    COUNT(*) FILTER (WHERE status = 'rolled_back')::int AS rolled_back,
                    COUNT(*) FILTER (WHERE status IN ('queued', 'running'))::int AS active
                 FROM deployments`
            ),
            pool.query(
                `SELECT j.id, j.type, j.status, j.created_at, j.completed_at, p.name AS project_name, p.slug AS project_slug
                 FROM jobs j
                 LEFT JOIN projects p ON p.id = j.project_id
                 ORDER BY j.created_at DESC
                 LIMIT 10`
            ),
            getMonitoringOverview({ projects, selectedProjectId })
        ]);

        return res.status(200).json({
            success: true,
            summary: {
                totalProjects: projCount.rows[0].total,
                builds: buildStats.rows[0],
                deployments: deployStats.rows[0],
                recentActivity: recentJobs.rows
            },
            projects: projects.map((p) => ({
                id: p.id,
                name: p.name,
                slug: p.slug,
                deployment_target: p.deployment_target || 'compose'
            })),
            monitoring
        });
    } catch (error) {
        return next(error);
    }
}

async function metrics(req, res, next) {
    try {
        const [host, workerStatus, prometheus, grafana, nagios] = await Promise.all([
            Promise.resolve(getHostMetrics()),
            getWorkerDockerStatus(),
            checkPrometheus(),
            checkGrafana(),
            checkNagios()
        ]);

        return res.status(200).json({
            success: true,
            timestamp: new Date().toISOString(),
            api: getApiMetricsSummary(),
            host,
            worker: workerStatus.worker,
            containers: workerStatus.containers,
            prometheus,
            grafana,
            nagios
        });
    } catch (error) {
        return next(error);
    }
}

async function prometheusQuery(req, res, next) {
    try {
        const query = typeof req.query.query === 'string' ? req.query.query : '';
        const data = await queryPrometheus({ query });
        return res.status(200).json({
            success: true,
            ...data
        });
    } catch (error) {
        return res.status(400).json({
            success: false,
            error: { code: 'PROMETHEUS_QUERY_ERROR', message: error.message }
        });
    }
}

async function health(req, res, next) {
    try {
        let database = { available: false };
        try {
            const dbRes = await pool.query('SELECT current_database() AS database, NOW() AS server_time');
            database = {
                available: true,
                database: dbRes.rows[0].database,
                serverTime: dbRes.rows[0].server_time
            };
        } catch (dbErr) {
            database = { available: false, error: dbErr.message };
        }

        const [workerStatus, prometheus, grafana, nagios, jenkins] = await Promise.all([
            getWorkerDockerStatus(),
            checkPrometheus(),
            checkGrafana(),
            checkNagios(),
            getJenkinsStatus()
        ]);
        const { worker, docker, kubernetes } = workerStatus;

        return res.status(200).json({
            success: true,
            services: {
                api: { available: true, ...getApiMetricsSummary() },
                database,
                worker,
                docker: { available: docker.available, runningContainers: docker.runningContainers, error: docker.error || null },
                prometheus,
                grafana,
                nagios,
                kubernetes: { available: kubernetes.available, namespaces: kubernetes.namespaces.length, pods: kubernetes.pods.length, error: kubernetes.error || null },
                jenkins: { available: jenkins.available, authenticated: jenkins.authenticated, url: jenkins.url, error: jenkins.error || null }
            }
        });
    } catch (error) {
        return next(error);
    }
}

async function auditLogs(req, res, next) {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const conditions = [];
        const params = [];

        if (req.query.action) {
            params.push(`%${req.query.action}%`);
            conditions.push(`a.action ILIKE $${params.length}`);
        }
        if (req.query.resourceType) {
            params.push(req.query.resourceType);
            conditions.push(`a.resource_type = $${params.length}`);
        }
        if (!isGlobalOperator(req.user)) {
            params.push(req.user.id);
            conditions.push(`a.user_id = $${params.length}`);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM audit_logs a ${whereClause}`, params);

        const listParams = [...params, limit, offset];
        const rowsRes = await pool.query(
            `SELECT a.*, u.email AS user_email, u.role AS user_role
             FROM audit_logs a
             LEFT JOIN users u ON u.id = a.user_id
             ${whereClause}
             ORDER BY a.id DESC
             LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
            listParams
        );

        return res.status(200).json({
            success: true,
            pagination: { page, limit, total: countRes.rows[0].total },
            auditLogs: rowsRes.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function integrationSettings(req, res, next) {
    try {
        const { integrations } = getConfig();
        const selectedProjectId = typeof req.query.projectId === 'string' && req.query.projectId.trim()
            ? req.query.projectId.trim()
            : null;
        const [projects, workerStatus, jenkins, prometheus, grafana, nagios] = await Promise.all([
            loadProjectsForIntegrationScope(req.user),
            getWorkerDockerStatus(),
            getJenkinsStatus(),
            checkPrometheus(),
            checkGrafana(),
            checkNagios()
        ]);
        const evaluation = evaluatePlatformIntegrations({
            projects,
            selectedProjectId,
            workerStatus,
            jenkins,
            prometheus,
            grafana,
            nagios,
            integrationsConfig: integrations
        });

        return res.status(200).json({
            success: true,
            scope: evaluation.scope,
            integrations: evaluation.items.map((item) => ({
                ...item,
                details: item.detail
            })),
            toolchain: workerStatus.toolchain
        });
    } catch (error) {
        return next(error);
    }
}

async function nagiosStatus(req, res, next) {
    try {
        const projectId = typeof req.query.projectId === 'string' && req.query.projectId.trim()
            ? req.query.projectId.trim()
            : null;
        const nagios = await checkNagios();
        let projectHealth = null;
        let projectDefinitions = null;

        if (projectId) {
            const projects = await loadProjectsForIntegrationScope(req.user);
            const project = projects.find((p) => p.id === projectId);
            if (!project) {
                return res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Project not found.' }
                });
            }
            projectHealth = await evaluateProjectNagiosHealth({ project });
            projectDefinitions = generateNagiosServiceDefinitions({ project });
        }

        return res.status(200).json({
            success: true,
            nagios,
            ...(projectHealth ? { projectHealth, projectDefinitions } : {})
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    overview,
    metrics,
    prometheusQuery,
    health,
    auditLogs,
    integrationSettings,
    nagiosStatus
};
