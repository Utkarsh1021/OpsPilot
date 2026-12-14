const fs = require('node:fs');
const path = require('node:path');
const { getConfig, REPO_ROOT } = require('../config/env');

const STATUS_LABELS = {
    connected: 'Connected',
    not_required: 'Not Required',
    not_configured: 'Not Configured',
    unavailable: 'Unavailable',
    online: 'Online',
    offline: 'Offline'
};

function hasJenkinsfileInSource(sourcePath) {
    if (!sourcePath || typeof sourcePath !== 'string') return false;
    try {
        const absDir = path.resolve(REPO_ROOT, sourcePath);
        if (!absDir.startsWith(REPO_ROOT) || !fs.existsSync(absDir)) {
            return false;
        }
        return ['Jenkinsfile', 'Jenkinsfile.validation'].some((name) =>
            fs.existsSync(path.join(absDir, name))
        );
    } catch {
        return false;
    }
}

function projectRequiresKubernetes(project) {
    if (!project) return false;
    if (project.deployment_target === 'kubernetes') return true;
    if (project.deployment_target === 'compose') return false;
    const targets = project.config_json?.spec?.deployment?.targets;
    return Array.isArray(targets) && targets.includes('kubernetes');
}

function projectRequiresDocker(project) {
    if (!project) return true;
    if (project.deployment_target === 'compose') return true;
    if (project.config_json?.spec?.build?.dockerfile) return true;
    const targets = project.config_json?.spec?.deployment?.targets;
    return Array.isArray(targets) && targets.includes('compose');
}

function projectRequiresJenkins(project, { checkFs = true } = {}) {
    if (!project) return false;
    const ci = project.config_json?.spec?.ci;
    if (ci?.provider === 'jenkins' || Boolean(ci?.jenkinsfile)) {
        return true;
    }
    if (checkFs && hasJenkinsfileInSource(project.source_path)) {
        return true;
    }
    return false;
}

function projectRequiresHelm(project) {
    if (!project) return false;
    return Boolean(project.config_json?.spec?.deployment?.helm);
}

function projectRequiresNagios(project) {
    if (!project) return false;
    const nagiosCfg = project.config_json?.spec?.monitoring?.nagios;
    return Boolean(nagiosCfg?.enabled || nagiosCfg?.postDeployCheck);
}

function evaluatePlatformIntegrations({
    projects = [],
    selectedProjectId = null,
    workerStatus = {},
    jenkins = {},
    prometheus = {},
    grafana = {},
    nagios = {},
    integrationsConfig = getConfig().integrations,
    checkFs = true
} = {}) {
    const selectedProject = selectedProjectId
        ? projects.find((p) => p.id === selectedProjectId) || null
        : null;
    const scopedProjects = selectedProject ? [selectedProject] : projects;

    const requiresDocker = scopedProjects.length === 0
        ? true
        : scopedProjects.some(projectRequiresDocker);
    const requiresK8s = scopedProjects.some(projectRequiresKubernetes);
    const requiresJenkins = scopedProjects.some((p) => projectRequiresJenkins(p, { checkFs }));
    const requiresHelm = scopedProjects.some(projectRequiresHelm);

    const worker = workerStatus.worker || { available: false, status: 'offline' };
    const docker = workerStatus.docker || { available: false };
    const kubernetes = workerStatus.kubernetes || { configured: false, available: false };
    const helm = workerStatus.helm || { installed: false, available: false };
    const workerJenkins = workerStatus.jenkins || null;

    const nsCount = Array.isArray(kubernetes.namespaces) ? kubernetes.namespaces.length : (kubernetes.namespaces ?? 0);
    const podCount = Array.isArray(kubernetes.pods) ? kubernetes.pods.length : (kubernetes.pods ?? 0);
    const jenkinsJobCount = Array.isArray(jenkins.jobs) ? jenkins.jobs.length : (jenkins.jobCount ?? 0);

    // 1. Background Worker
    const workerItem = {
        key: 'worker',
        name: 'Background Worker',
        status: worker.available ? 'online' : 'offline',
        label: worker.available ? STATUS_LABELS.online : STATUS_LABELS.offline,
        required: true,
        configured: true,
        verified: Boolean(worker.available),
        detail: worker.available
            ? `${worker.workerId || 'worker'}${worker.lastHeartbeatAt ? ` • ${new Date(worker.lastHeartbeatAt).toLocaleTimeString()}` : ''}`
            : (worker.error || 'No heartbeat recorded')
    };

    // 2. Docker Engine
    let dockerItem;
    if (!requiresDocker) {
        dockerItem = {
            key: 'docker',
            name: 'Docker Engine',
            status: 'not_required',
            label: STATUS_LABELS.not_required,
            required: false,
            configured: true,
            verified: Boolean(docker.available),
            detail: 'Selected project(s) do not require Docker'
        };
    } else if (docker.available) {
        dockerItem = {
            key: 'docker',
            name: 'Docker Engine',
            status: 'connected',
            label: STATUS_LABELS.connected,
            required: true,
            configured: true,
            verified: true,
            detail: docker.serverVersion || `${docker.runningContainers ?? 0} running containers`
        };
    } else {
        dockerItem = {
            key: 'docker',
            name: 'Docker Engine',
            status: 'unavailable',
            label: STATUS_LABELS.unavailable,
            required: true,
            configured: true,
            verified: false,
            detail: docker.error || 'Docker daemon unavailable'
        };
    }

    // 3. Kubernetes
    let k8sItem;
    if (!requiresK8s) {
        k8sItem = {
            key: 'kubernetes',
            name: 'Kubernetes',
            status: 'not_required',
            label: STATUS_LABELS.not_required,
            required: false,
            configured: kubernetes.configured !== false,
            verified: Boolean(kubernetes.available),
            detail: selectedProject
                ? `Project deployment target is '${selectedProject.deployment_target || 'compose'}'`
                : 'No registered project targets Kubernetes'
        };
    } else if (kubernetes.configured === false) {
        k8sItem = {
            key: 'kubernetes',
            name: 'Kubernetes',
            status: 'not_configured',
            label: STATUS_LABELS.not_configured,
            required: true,
            configured: false,
            verified: false,
            detail: kubernetes.error || 'Worker kubeconfig is not configured'
        };
    } else if (kubernetes.available) {
        k8sItem = {
            key: 'kubernetes',
            name: 'Kubernetes',
            status: 'connected',
            label: STATUS_LABELS.connected,
            required: true,
            configured: true,
            verified: true,
            detail: `${nsCount} namespaces, ${podCount} pods`
        };
    } else {
        k8sItem = {
            key: 'kubernetes',
            name: 'Kubernetes',
            status: 'unavailable',
            label: STATUS_LABELS.unavailable,
            required: true,
            configured: true,
            verified: false,
            detail: kubernetes.error || 'Kubernetes cluster unreachable'
        };
    }

    // 4. Jenkins CI/CD
    const hasJenkinsCreds = Boolean(integrationsConfig?.jenkinsUser && integrationsConfig?.jenkinsToken);
    const hasJenkinsUrl = Boolean(integrationsConfig?.jenkinsUrl || jenkins.url);
    let jenkinsItem;
    if (!requiresJenkins) {
        jenkinsItem = {
            key: 'jenkins',
            name: 'Jenkins CI/CD',
            url: integrationsConfig?.jenkinsUrl || jenkins.url || null,
            status: 'not_required',
            label: STATUS_LABELS.not_required,
            required: false,
            configured: hasJenkinsUrl && hasJenkinsCreds,
            verified: Boolean(jenkins.available && jenkins.authenticated),
            detail: selectedProject
                ? 'Project does not require Jenkins CI/CD'
                : 'No registered project requires Jenkins CI/CD'
        };
    } else if (!hasJenkinsUrl || !hasJenkinsCreds || jenkins.configured === false) {
        jenkinsItem = {
            key: 'jenkins',
            name: 'Jenkins CI/CD',
            url: integrationsConfig?.jenkinsUrl || jenkins.url || null,
            status: 'not_configured',
            label: STATUS_LABELS.not_configured,
            required: true,
            configured: false,
            verified: false,
            detail: 'Configure JENKINS_URL, JENKINS_USER, and JENKINS_API_TOKEN'
        };
    } else if (jenkins.available && jenkins.authenticated) {
        if (worker.available && workerJenkins && workerJenkins.url && !workerJenkins.available) {
            jenkinsItem = {
                key: 'jenkins',
                name: 'Jenkins CI/CD',
                url: integrationsConfig?.jenkinsUrl || jenkins.url || null,
                status: 'unavailable',
                label: STATUS_LABELS.unavailable,
                required: true,
                configured: true,
                verified: false,
                detail: `Worker cannot reach Jenkins: ${workerJenkins.error || workerJenkins.url}`
            };
        } else {
            jenkinsItem = {
                key: 'jenkins',
                name: 'Jenkins CI/CD',
                url: integrationsConfig?.jenkinsUrl || jenkins.url || null,
                status: 'connected',
                label: STATUS_LABELS.connected,
                required: true,
                configured: true,
                verified: true,
                detail: `${jenkinsJobCount} jobs`
            };
        }
    } else {
        jenkinsItem = {
            key: 'jenkins',
            name: 'Jenkins CI/CD',
            url: integrationsConfig?.jenkinsUrl || jenkins.url || null,
            status: 'unavailable',
            label: STATUS_LABELS.unavailable,
            required: true,
            configured: true,
            verified: false,
            detail: jenkins.error || 'Jenkins unreachable'
        };
    }

    // 5. Prometheus
    const promConfigured = Boolean(integrationsConfig?.prometheusUrl || prometheus.url);
    const prometheusItem = {
        key: 'prometheus',
        name: 'Prometheus',
        url: integrationsConfig?.prometheusUrl || prometheus.url || null,
        status: !promConfigured ? 'not_configured' : (prometheus.available ? 'connected' : 'unavailable'),
        label: !promConfigured
            ? STATUS_LABELS.not_configured
            : (prometheus.available ? STATUS_LABELS.connected : STATUS_LABELS.unavailable),
        required: false,
        configured: promConfigured,
        verified: Boolean(prometheus.available),
        detail: prometheus.available
            ? `${prometheus.healthyTargets ?? 0}/${prometheus.activeTargetCount ?? 0} targets up`
            : (prometheus.error || 'Prometheus unreachable')
    };

    // 6. Grafana
    const grafanaConfigured = Boolean(integrationsConfig?.grafanaUrl || grafana.url);
    const grafanaItem = {
        key: 'grafana',
        name: 'Grafana',
        url: integrationsConfig?.grafanaUrl || grafana.url || null,
        status: !grafanaConfigured ? 'not_configured' : (grafana.available ? 'connected' : 'unavailable'),
        label: !grafanaConfigured
            ? STATUS_LABELS.not_configured
            : (grafana.available ? STATUS_LABELS.connected : STATUS_LABELS.unavailable),
        required: false,
        configured: grafanaConfigured,
        verified: Boolean(grafana.available),
        detail: grafana.available ? (grafana.version || 'healthy') : (grafana.error || 'Grafana unreachable')
    };

    // 7. Nagios Core
    const requiresNagios = scopedProjects.some(projectRequiresNagios);
    const hasNagiosCreds = Boolean(integrationsConfig?.nagiosUser && integrationsConfig?.nagiosPassword);
    const nagiosConfigured = Boolean(integrationsConfig?.nagiosUrl) && hasNagiosCreds;
    let nagiosStatus = 'unavailable';
    if (!nagiosConfigured && (!nagios.available || !nagios.authenticated)) {
        nagiosStatus = 'not_configured';
    } else if (nagios.available && nagios.authenticated) {
        nagiosStatus = 'connected';
    }
    const nagiosSummaryText = nagios.summary
        ? `${nagios.summary.ok}/${nagios.summary.totalServices} OK (${nagios.summary.warning} warn, ${nagios.summary.critical} crit)`
        : (nagios.message || nagios.error || 'ok');
    const nagiosItem = {
        key: 'nagios',
        name: 'Nagios Core',
        url: integrationsConfig?.nagiosUrl || nagios.url || null,
        status: nagiosStatus,
        label: STATUS_LABELS[nagiosStatus],
        required: requiresNagios,
        configured: nagiosConfigured,
        verified: Boolean(nagios.available && nagios.authenticated),
        detail: nagiosStatus === 'not_configured'
            ? 'NAGIOS_USER / NAGIOS_PASSWORD not configured'
            : nagiosSummaryText
    };

    // 8. Helm
    let helmStatus = 'not_required';
    let helmDetail = 'No registered project requires Helm';
    if (requiresHelm) {
        if (!helm.installed) {
            helmStatus = 'not_configured';
            helmDetail = helm.error || 'Helm CLI not installed on worker';
        } else if (helm.available) {
            helmStatus = 'connected';
            helmDetail = helm.version || 'ready';
        } else {
            helmStatus = 'unavailable';
            helmDetail = helm.error || 'Helm cluster connection unavailable';
        }
    }
    const helmItem = {
        key: 'helm',
        name: 'Helm',
        status: helmStatus,
        label: STATUS_LABELS[helmStatus],
        required: requiresHelm,
        configured: Boolean(helm.installed),
        verified: Boolean(helm.available),
        detail: helmDetail
    };

    return {
        scope: selectedProject
            ? { type: 'project', projectId: selectedProject.id, projectName: selectedProject.name, deploymentTarget: selectedProject.deployment_target || 'compose' }
            : { type: 'platform', projectCount: projects.length },
        items: [
            workerItem,
            dockerItem,
            k8sItem,
            jenkinsItem,
            prometheusItem,
            grafanaItem,
            nagiosItem,
            helmItem
        ]
    };
}

module.exports = {
    STATUS_LABELS,
    hasJenkinsfileInSource,
    projectRequiresKubernetes,
    projectRequiresDocker,
    projectRequiresJenkins,
    projectRequiresHelm,
    projectRequiresNagios,
    evaluatePlatformIntegrations
};
