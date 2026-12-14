const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/db');
const { getConfig } = require('../config/env');
const { authenticate, requireRole } = require('../middleware/auth');
const { validateBody } = require('../middleware/validate');
const { renderPrometheusMetrics } = require('../utils/metrics');

const authCtrl = require('../controllers/authController');
const projectCtrl = require('../controllers/projectController');
const buildCtrl = require('../controllers/buildController');
const deployCtrl = require('../controllers/deploymentController');
const jobCtrl = require('../controllers/jobController');
const infraCtrl = require('../controllers/infrastructureController');
const monCtrl = require('../controllers/monitoringController');

function createRouter() {
    const router = express.Router();
    const { rateLimit: rlConfig, nodeEnv } = getConfig();

    const authLimiter = rateLimit({
        windowMs: rlConfig.windowMs,
        max: nodeEnv === 'test' ? 1000 : 40,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
            success: false,
            error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Please try again later.' }
        }
    });

    // Public health & metrics
    router.get('/api/health', (req, res) => {
        res.status(200).json({
            success: true,
            service: 'opspilot-platform-api',
            status: 'healthy',
            timestamp: new Date().toISOString()
        });
    });

    router.get('/api/health/db', async (req, res) => {
        try {
            const result = await pool.query('SELECT current_database() AS database, NOW() AS server_time');
            return res.status(200).json({
                success: true,
                database: result.rows[0].database,
                timestamp: result.rows[0].server_time
            });
        } catch (error) {
            return res.status(503).json({
                success: false,
                error: { code: 'DB_UNAVAILABLE', message: 'Database connection unavailable.' }
            });
        }
    });

    router.get('/metrics', (req, res) => {
        res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        res.status(200).send(renderPrometheusMetrics());
    });

    // Authentication
    router.post('/api/auth/register', authLimiter, validateBody(authCtrl.registerSchema), authCtrl.register);
    router.post('/api/auth/login', authLimiter, validateBody(authCtrl.loginSchema), authCtrl.login);
    router.post('/api/auth/refresh', authLimiter, validateBody(authCtrl.refreshSchema), authCtrl.refresh);
    router.post('/api/auth/logout', authenticate, authCtrl.logout);
    router.get('/api/auth/me', authenticate, authCtrl.me);

    // Users & RBAC
    router.get('/api/users', authenticate, requireRole('admin'), authCtrl.listUsers);
    router.patch('/api/users/:id/role', authenticate, requireRole('admin'), validateBody(authCtrl.updateRoleSchema), authCtrl.updateUserRole);

    // Projects
    router.post('/api/projects/discover', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(projectCtrl.discoverSchema), projectCtrl.discoverProject);
    router.post('/api/projects/import', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(projectCtrl.importProjectSchema), projectCtrl.importProject);
    router.post('/api/projects', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(projectCtrl.createProjectSchema), projectCtrl.registerProject);
    router.get('/api/projects', authenticate, projectCtrl.listProjects);
    router.get('/api/projects/:id', authenticate, projectCtrl.getProject);
    router.put('/api/projects/:id', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(projectCtrl.updateProjectSchema), projectCtrl.updateProject);
    router.post('/api/projects/:id/validate', authenticate, requireRole('developer', 'devops', 'admin'), projectCtrl.validateRegisteredProject);
    router.delete('/api/projects/:id', authenticate, requireRole('devops', 'admin'), projectCtrl.deleteProject);
    router.put('/api/projects/:id/environments/:envName', authenticate, requireRole('devops', 'admin'), validateBody(projectCtrl.updateEnvironmentSchema), projectCtrl.updateEnvironment);

    // Builds & Images
    router.post('/api/projects/:id/build', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(buildCtrl.triggerBuildSchema), buildCtrl.triggerBuild);
    router.get('/api/builds', authenticate, buildCtrl.listBuilds);
    router.get('/api/builds/:id', authenticate, buildCtrl.getBuild);
    router.get('/api/images', authenticate, buildCtrl.listImages);
    router.post('/api/images/cleanup', authenticate, requireRole('devops', 'admin'), validateBody(buildCtrl.cleanupImagesSchema), buildCtrl.cleanupImages);

    // Deployments & Rollbacks
    router.post('/api/projects/:id/deploy', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(deployCtrl.triggerDeploySchema), deployCtrl.triggerDeploy);
    router.get('/api/deployments', authenticate, deployCtrl.listDeployments);
    router.get('/api/deployments/:id', authenticate, deployCtrl.getDeployment);
    router.post('/api/deployments/:id/rollback', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(deployCtrl.triggerRollbackSchema), deployCtrl.triggerRollback);
    router.get('/api/rollbacks', authenticate, deployCtrl.listRollbacks);

    // Jobs, Logs & Approvals
    router.get('/api/jobs', authenticate, jobCtrl.listJobs);
    router.post('/api/jobs/cancel-all', authenticate, requireRole('developer', 'devops', 'admin'), jobCtrl.cancelAllJobs);
    router.get('/api/jobs/:id', authenticate, jobCtrl.getJob);
    router.post('/api/jobs/:id/cancel', authenticate, requireRole('developer', 'devops', 'admin'), jobCtrl.cancelJob);
    router.post('/api/jobs/:id/retry', authenticate, requireRole('developer', 'devops', 'admin'), jobCtrl.retryJob);
    router.get('/api/jobs/:id/logs', authenticate, jobCtrl.getJobLogs);
    router.get('/api/logs', authenticate, jobCtrl.listLogs);
    router.get('/api/approvals', authenticate, jobCtrl.listApprovals);
    router.post('/api/approvals/:id/approve', authenticate, requireRole('devops', 'admin'), validateBody(jobCtrl.reviewSchema), jobCtrl.approveRequest);
    router.post('/api/approvals/:id/reject', authenticate, requireRole('devops', 'admin'), validateBody(jobCtrl.reviewSchema), jobCtrl.rejectRequest);

    // Infrastructure, Kubernetes & Jenkins
    router.get('/api/infrastructure', authenticate, infraCtrl.getInfrastructureOverview);
    router.post('/api/infrastructure/provision', authenticate, requireRole('developer', 'devops', 'admin'), validateBody(infraCtrl.provisionSchema), infraCtrl.provisionInfrastructure);
    router.get('/api/infrastructure/:id', authenticate, infraCtrl.getInfrastructureRun);
    router.get('/api/kubernetes/overview', authenticate, infraCtrl.getKubernetes);
    router.get('/api/jenkins/jobs', authenticate, infraCtrl.getJenkins);
    router.get('/api/jenkins/jobs/:name/logs', authenticate, infraCtrl.getJenkinsLogs);
    router.get('/api/jenkins/jobs/:name/stages', authenticate, infraCtrl.getJenkinsStages);
    router.get('/api/jenkins/jobs/:name/status', authenticate, infraCtrl.getJenkinsBuild);
    router.get('/api/jenkins/jobs/:name/builds/:buildNumber', authenticate, infraCtrl.getJenkinsBuild);
    router.get('/api/jenkins/queue/:id', authenticate, infraCtrl.getJenkinsQueue);

    // Monitoring, Audit & Settings
    router.get('/api/monitoring/overview', authenticate, monCtrl.overview);
    router.get('/api/monitoring/metrics', authenticate, monCtrl.metrics);
    router.get('/api/monitoring/prometheus/query', authenticate, monCtrl.prometheusQuery);
    router.get('/api/monitoring/health', authenticate, monCtrl.health);
    router.get('/api/monitoring/nagios', authenticate, monCtrl.nagiosStatus);
    router.get('/api/audit', authenticate, monCtrl.auditLogs);
    router.get('/api/settings/integrations', authenticate, monCtrl.integrationSettings);

    return router;
}

module.exports = {
    createRouter
};
