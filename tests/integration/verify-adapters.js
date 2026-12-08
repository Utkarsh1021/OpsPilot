const path = require('node:path');
const { getDockerStatus } = require('../../services/api/src/adapters/dockerAdapter');
const { getKubernetesOverview } = require('../../services/api/src/adapters/kubernetesAdapter');
const { runTerraformAction } = require('../../services/api/src/adapters/terraformAdapter');
const { runAnsiblePlaybook } = require('../../services/api/src/adapters/ansibleAdapter');
const { runPuppetAction } = require('../../services/api/src/adapters/puppetAdapter');
const { getJenkinsStatus } = require('../../services/api/src/adapters/jenkinsAdapter');
const { getHelmStatus } = require('../../services/api/src/adapters/helmAdapter');
const { getHostMetrics, checkPrometheus, checkGrafana, checkNagios } = require('../../services/api/src/adapters/monitoringAdapter');

async function main() {
    const report = {};

    report.host = getHostMetrics();
    report.docker = await getDockerStatus();
    report.kubernetes = await getKubernetesOverview({ namespace: 'opspilot' });

    try {
        report.terraformValidate = await runTerraformAction({
            workspacePath: 'infrastructure/terraform/docker-lab',
            action: 'validate'
        });
    } catch (err) {
        report.terraformValidate = { available: false, error: err.message };
    }

    try {
        report.ansibleSyntaxCheck = await runAnsiblePlaybook({
            playbookPath: 'infrastructure/ansible/playbooks/setup.yml',
            checkOnly: true
        });
    } catch (err) {
        report.ansibleSyntaxCheck = { available: false, error: err.message };
    }

    try {
        report.puppetValidate = await runPuppetAction({
            manifestPath: 'infrastructure/puppet/manifests/site.pp',
            action: 'validate'
        });
    } catch (err) {
        report.puppetValidate = { available: false, error: err.message };
    }

    report.jenkins = await getJenkinsStatus();
    report.helm = await getHelmStatus();
    report.prometheus = await checkPrometheus();
    report.grafana = await checkGrafana();
    report.nagios = await checkNagios();

    console.log(JSON.stringify({
        host: { hostname: report.host.hostname, cpuCores: report.host.cpu.cores, memUsedPct: report.host.memory.usedPercent },
        docker: { available: report.docker.available, serverVersion: report.docker.serverVersion, runningContainers: report.docker.runningContainers },
        kubernetes: { available: report.kubernetes.available, namespaces: report.kubernetes.namespaces.length, pods: report.kubernetes.pods.length },
        terraformValidate: { valid: Boolean(report.terraformValidate.valid), error: report.terraformValidate.error || null },
        ansibleSyntaxCheck: { mode: report.ansibleSyntaxCheck.mode || null, error: report.ansibleSyntaxCheck.error || null },
        puppetValidate: { valid: Boolean(report.puppetValidate.valid), error: report.puppetValidate.error || null },
        jenkins: { available: report.jenkins.available, authenticated: report.jenkins.authenticated, statusCode: report.jenkins.statusCode || null },
        helm: { installed: report.helm.installed, available: report.helm.available },
        prometheus: { available: report.prometheus.available, error: report.prometheus.error || null },
        grafana: { available: report.grafana.available, error: report.grafana.error || null },
        nagios: { available: report.nagios.available, authenticated: report.nagios.authenticated, statusCode: report.nagios.statusCode || null }
    }, null, 2));

    if (!report.docker.available || !report.kubernetes.available) {
        process.exitCode = 1;
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
