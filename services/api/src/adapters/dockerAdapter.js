const { runSafeCommand } = require('./commandRunner');
const {
    listOpsPilotImages,
    inspectOpsPilotImage,
    cleanupUnusedOpsPilotImages
} = require('../../../../engine/image-management/src/images');
const {
    runImageLifecycle
} = require('../../../../engine/image-lifecycle/src/lifecycle');
const {
    runDeploymentTransaction
} = require('../../../../engine/deployment/orchestrator/src/transaction');
const {
    executeRollback
} = require('../../../../engine/deployment/rollback/src/rollback');

async function getDockerStatus({ execFileImpl } = {}) {
    try {
        const versionOut = await runSafeCommand(
            'docker',
            ['version', '--format', '{{json .Server}}'],
            { timeoutMs: 8000, execFileImpl }
        );
        const psOut = await runSafeCommand(
            'docker',
            ['ps', '--format', '{{json .}}'],
            { timeoutMs: 8000, execFileImpl }
        );

        const containers = psOut.stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => JSON.parse(line))
            .map(c => ({
                id: c.ID,
                name: c.Names,
                image: c.Image,
                state: c.State,
                status: c.Status,
                ports: c.Ports
            }));

        const server = JSON.parse(versionOut.stdout || '{}');

        return {
            available: true,
            serverVersion: server.Version || null,
            os: server.Os || null,
            arch: server.Arch || null,
            runningContainers: containers.length,
            containers
        };
    } catch (error) {
        return {
            available: false,
            error: error.message,
            runningContainers: 0,
            containers: []
        };
    }
}

async function getContainerStats({ execFileImpl } = {}) {
    try {
        const out = await runSafeCommand(
            'docker',
            ['stats', '--no-stream', '--format', '{{json .}}'],
            { timeoutMs: 12000, execFileImpl }
        );

        const stats = out.stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => JSON.parse(line))
            .map(item => ({
                container: item.Name,
                id: item.ID,
                cpuPercent: item.CPUPerc,
                memoryUsage: item.MemUsage,
                memoryPercent: item.MemPerc,
                netIO: item.NetIO,
                blockIO: item.BlockIO,
                pids: item.PIDs
            }));

        return { available: true, stats };
    } catch (error) {
        return { available: false, error: error.message, stats: [] };
    }
}

module.exports = {
    getDockerStatus,
    getContainerStats,
    listOpsPilotImages,
    inspectOpsPilotImage,
    cleanupUnusedOpsPilotImages,
    runImageLifecycle,
    runDeploymentTransaction,
    executeRollback
};
